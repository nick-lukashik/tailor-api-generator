import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleInit } from '@nestjs/common'
import type { ConfigType } from '@nestjs/config'
import type { Counter } from '@prometheus-io/client'
import { sql } from 'drizzle-orm'
import { fromDrizzle, type JobWithMetadata, PgBoss } from 'pg-boss'
import { z } from 'zod'
import { CatalogClient } from '../clients/catalog.client.js'
import { UpstreamError } from '../clients/internal-client.js'
import { ParserClient } from '../clients/parser.client.js'
import { baseCvOf, ProfileClient } from '../clients/profile.client.js'
import { DB } from '../common/database/database.js'
import { PG_BOSS } from '../common/jobs/jobs.module.js'
import { enqueueEvent } from '../common/messaging/outbox.js'
import { OutboxRelay } from '../common/messaging/outbox-relay.js'
import { Metrics } from '../common/metrics/metrics.js'
import { matchConfig } from '../config/config.js'
import { CV_FOR_APPLICATION_QUEUE, type CvForApplicationPayload } from '../cv/cv-for-application.queue.js'
import type { Db, MatchRunRow, Tx } from '../db/types.js'
import { LlmGatewayClient } from '../llm/llm-gateway.client.js'
import { classifyJobError, LlmCallError, readCompletion } from '../llm/llm-gateway.js'
import { FamilyIndex } from '../vacancy/families.js'
import { evaluate, MatchIncomplete, techKey } from './evaluate.js'
import { matchReadyV1 } from './match.events.js'
import { MATCH_SYSTEM_PROMPT, matchUserMessage } from './match.prompt.js'
import { type ModelMatch, modelMatchSchema } from './match-format.js'
import { MatchesRepository } from './matches.repository.js'

export const MATCH_QUEUE = 'generator.match'

/** Matches a pod runs at once; each mostly waits for the gateway. */
export const MATCH_CONCURRENCY = 4

const POLL_MS = 2_000
/** One run of the job waits this long for the model, then hands the job back (it picks up the same gateway job). */
const WAIT_MS = 9 * 60_000
const EXPIRE_SECONDS = 10 * 60
const RETRY_LIMIT = 5

const payloadSchema = z.object({
    matchId: z.uuid(),
})

type Outcome = 'matched' | 'reused' | 'failed' | 'retry' | 'skipped'

class Retry extends Error {
    constructor(readonly code: string) {
        super(code)
        this.name = 'Retry'
    }
}

const sleep = (ms: number, signal: AbortSignal) =>
    new Promise<void>(resolve => {
        const timer = setTimeout(resolve, ms)
        signal.addEventListener(
            'abort',
            () => {
                clearTimeout(timer)
                resolve()
            },
            {
                once: true,
            },
        )
    })

/**
 * `generator.match { matchId }`: the vacancy (tailor-api-catalog), the
 * person's current profile and the base CV that vacancy gets (tailor-api-
 * profile), one model call through the gateway's jobs (or none, when a match
 * of the same versions exists), then the code checks (`evaluate`). The result
 * and `generator.match.ready.v1` are stored in one transaction, with
 * `generator.cv-for-application` for a match of an application when
 * `CV_ON_APPLICATION_MATCH` is on.
 */
@Injectable()
export class MatchJob implements OnModuleInit, OnApplicationBootstrap {
    private readonly logger = new Logger(MatchJob.name)
    private readonly outcomes: Counter<'outcome'>

    constructor(
        @Inject(PG_BOSS) private readonly boss: PgBoss,
        @Inject(DB) private readonly db: Db,
        @Inject(matchConfig.KEY) private readonly config: ConfigType<typeof matchConfig>,
        private readonly repository: MatchesRepository,
        private readonly catalog: CatalogClient,
        private readonly profiles: ProfileClient,
        private readonly parser: ParserClient,
        private readonly llm: LlmGatewayClient,
        private readonly relay: OutboxRelay,
        metrics: Metrics,
    ) {
        this.outcomes = metrics.counter({
            name: 'generator_matches_total',
            help: 'Matches by outcome: matched (a model call), reused (an earlier answer), failed, retry, skipped.',
            labelNames: [
                'outcome',
            ],
        })
    }

    async onModuleInit() {
        await this.boss.createQueue(MATCH_QUEUE, {
            retryLimit: RETRY_LIMIT,
            retryDelay: 5,
            retryBackoff: true,
            retryDelayMax: 60,
            expireInSeconds: EXPIRE_SECONDS,
        })
    }

    async onApplicationBootstrap() {
        await this.boss.work(
            MATCH_QUEUE,
            {
                pollingIntervalSeconds: 1,
                localConcurrency: MATCH_CONCURRENCY,
                includeMetadata: true,
            },
            async ([job]) => {
                if (!job) return
                try {
                    this.outcomes.inc({
                        outcome: await this.run(job),
                    })
                } catch (error) {
                    this.outcomes.inc({
                        outcome: 'retry',
                    })
                    throw error
                }
            },
        )
    }

    /** Queues a match, committed or rolled back with `tx`. */
    async request(tx: Tx, matchId: string) {
        await this.boss.send(
            MATCH_QUEUE,
            {
                matchId,
            },
            {
                db: fromDrizzle(tx, sql),
            },
        )
    }

    private async run(job: JobWithMetadata<unknown>): Promise<Outcome> {
        const payload = payloadSchema.safeParse(job.data)
        if (!payload.success) return 'skipped'
        const run = await this.repository.start(payload.data.matchId)
        if (!run) return 'skipped'
        const lastTry = job.retryCount >= job.retryLimit
        try {
            return await this.match(run, job.signal)
        } catch (error) {
            const known = error instanceof Retry || error instanceof LlmCallError || error instanceof UpstreamError
            const code = known ? error.code : error instanceof MatchIncomplete ? error.code : 'internal'
            const retryable =
                error instanceof Retry
                || ((error instanceof LlmCallError || error instanceof UpstreamError) && error.retryable)
                || code === 'internal'
            if (retryable && !lastTry) {
                this.logger.warn(
                    {
                        matchId: run.id,
                        code,
                        retryCount: job.retryCount,
                    },
                    'Match goes back to the queue',
                )
                throw error
            }
            const failure =
                code === 'still_running' ? 'llm_timeout' : code === 'catalog_not_found' ? 'vacancy_not_found' : code
            await this.repository.fail(run.id, failure)
            this.logger.warn(
                {
                    matchId: run.id,
                    code: failure,
                },
                'Match failed',
            )
            return 'failed'
        }
    }

    private async match(run: MatchRunRow, signal: AbortSignal): Promise<Outcome> {
        const card = await this.catalog.card(run.vacancyId, signal)
        const profile = await this.profiles.cvInput(run.userId, signal)
        const baseCv = baseCvOf(profile.document)
        const families = await this.parser.families(signal)
        await this.repository.setVersions(
            run.id,
            {
                version: card.vacancy.version,
                promptVersion: card.document.promptVersion,
                formatVersion: card.document.formatVersion,
            },
            profile.version,
        )

        const reusable = run.allowReuse
            ? await this.repository.findReusable(run, card.vacancy.version, profile.version)
            : undefined
        const completion = reusable?.answer
            ? {
                  output: reusable.answer,
              }
            : await this.answer(run, card.document, profile.document, families, signal)
        const result = evaluate({
            answer: completion.output,
            vacancy: card.document,
            profile: profile.document,
            baseCv,
            families: new FamilyIndex(families, techKey),
        })
        const saved = await this.db.transaction(async tx => {
            const row = await this.repository.succeed(tx, run.id, {
                answer: completion.output,
                result,
                reusedFrom: reusable?.id ?? null,
                promptTokens: 'promptTokens' in completion ? (completion.promptTokens ?? null) : null,
                completionTokens: 'completionTokens' in completion ? (completion.completionTokens ?? null) : null,
            })
            if (!row?.finishedAt) return false
            await enqueueEvent(
                tx,
                matchReadyV1.create({
                    aggregateId: run.id,
                    payload: {
                        matchId: run.id,
                        userId: run.userId,
                        vacancyId: run.vacancyId,
                        vacancyVersion: card.vacancy.version,
                        applicationId: run.applicationId,
                        profileVersion: profile.version,
                        group: result.group,
                        fit: result.fit,
                        score: result.score,
                        baseCvCoversMusts: result.baseCv.coversMusts,
                        missingSkills: result.missingSkills,
                        redFlags: result.redFlags.map(flag => flag.kind),
                        finishedAt: row.finishedAt.toISOString(),
                    },
                }),
            )
            if (this.config.cvOnApplicationMatch && run.applicationId) {
                const cv: CvForApplicationPayload = {
                    userId: run.userId,
                    applicationId: run.applicationId,
                    vacancyId: run.vacancyId,
                    matchId: run.id,
                }
                await this.boss.send(CV_FOR_APPLICATION_QUEUE, cv, {
                    db: fromDrizzle(tx, sql),
                })
            }
            return true
        })
        if (saved) this.relay.kick()
        this.logger.log(
            {
                matchId: run.id,
                vacancyId: run.vacancyId,
                reused: reusable !== undefined,
                group: result.group,
                fit: result.fit,
                corrections: result.corrections.length,
            },
            'Match ready',
        )
        return reusable ? 'reused' : 'matched'
    }

    /** The model's answer: a new gateway job, or the one this match already has. */
    private async answer(
        run: MatchRunRow,
        vacancy: Parameters<typeof matchUserMessage>[0],
        profile: Parameters<typeof matchUserMessage>[1],
        families: Parameters<typeof matchUserMessage>[2],
        signal: AbortSignal,
    ) {
        let llmJobId = run.llmJobId
        if (!llmJobId) {
            llmJobId = await this.llm.submit(
                {
                    model: run.model,
                    reasoningEffort: run.effort,
                    system: MATCH_SYSTEM_PROMPT,
                    user: matchUserMessage(vacancy, profile, families),
                    schema: modelMatchSchema,
                    schemaName: 'match',
                    purpose: 'vacancy-match',
                },
                signal,
            )
            await this.repository.setLlmJob(run.id, llmJobId)
        }
        const deadline = Date.now() + WAIT_MS
        for (;;) {
            let job: Awaited<ReturnType<LlmGatewayClient['job']>>
            try {
                job = await this.llm.job(llmJobId, signal)
            } catch (error) {
                if (error instanceof LlmCallError && error.code === 'llm_job_lost') {
                    await this.repository.setLlmJob(run.id, null)
                    throw new Retry('llm_job_lost')
                }
                throw error
            }
            if (job.status === 'succeeded') return readCompletion<ModelMatch>(job.result, modelMatchSchema)
            if (job.status === 'failed') {
                await this.repository.setLlmJob(run.id, null)
                throw classifyJobError(job.error)
            }
            if (signal.aborted || Date.now() > deadline) throw new Retry('still_running')
            await sleep(POLL_MS, signal)
        }
    }
}
