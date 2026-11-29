import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleInit } from '@nestjs/common'
import type { ConfigType } from '@nestjs/config'
import type { Counter } from '@prometheus-io/client'
import { sql } from 'drizzle-orm'
import { fromDrizzle, type JobWithMetadata, PgBoss } from 'pg-boss'
import { z } from 'zod'
import { CatalogClient } from '../clients/catalog.client.js'
import { UpstreamError } from '../clients/internal-client.js'
import { ProfileClient } from '../clients/profile.client.js'
import { DB } from '../common/database/database.js'
import { PG_BOSS } from '../common/jobs/jobs.module.js'
import { enqueueEvent } from '../common/messaging/outbox.js'
import { OutboxRelay } from '../common/messaging/outbox-relay.js'
import { Metrics } from '../common/metrics/metrics.js'
import { cvConfig } from '../config/config.js'
import { CvsRepository } from '../cv/cvs.repository.js'
import type { Db, PackRow, Tx } from '../db/types.js'
import { LlmGatewayClient, type StructuredCall } from '../llm/llm-gateway.client.js'
import { type Completion, classifyJobError, LlmCallError, readCompletion } from '../llm/llm-gateway.js'
import { MatchesRepository } from '../match/matches.repository.js'
import { formAnswers, planForm } from './form.js'
import { packFailedV1, packReadyV1 } from './pack.events.js'
import {
    PACK_CHECK_SYSTEM_PROMPT,
    packCheckUserMessage,
    packSystemPrompt,
    packUserMessage,
    withoutNames,
} from './pack.prompt.js'
import {
    type PackCheck,
    type PackContent,
    type PackLanguage,
    packAnswerSchema,
    packCheckSchema,
} from './pack-format.js'
import {
    applyCheck,
    checkItems,
    finishAnswers,
    finishTexts,
    firstNameOf,
    recheckItems,
    signatureOf,
} from './pack-texts.js'
import { PacksRepository } from './packs.repository.js'

export const PACK_QUEUE = 'generator.pack'
export const PACK_CONCURRENCY = 4

const POLL_MS = 2_000
const WAIT_MS = 9 * 60_000
const EXPIRE_SECONDS = 20 * 60
const RETRY_LIMIT = 5

const payloadSchema = z.object({
    packId: z.uuid(),
})

type Outcome = 'ready' | 'failed' | 'retry' | 'skipped'

class PackStepError extends Error {
    constructor(
        readonly code: string,
        readonly retryable: boolean,
    ) {
        super(code)
        this.name = 'PackStepError'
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

/** Russian when the posting is; everything else English (the messages go in the posting's language). */
export const packLanguage = (language: string | null): PackLanguage =>
    language?.trim().toLowerCase().startsWith('ru') ? 'ru' : 'en'

/**
 * `generator.pack { packId }`: the pack of an application. The vacancy with
 * its apply form (tailor-api-catalog), the person's current profile, the
 * newest finished match and the newest ready CV (this service); the form by
 * code (`form.ts`: contacts, facts, the answers bank), one model call for
 * every text and the questions left, the claim check (as D-153), then code
 * writes in the name, signature and CV link and keeps the limits. The version
 * and `generator.pack.ready.v1` (or `failed`) commit together.
 */
@Injectable()
export class PackJob implements OnModuleInit, OnApplicationBootstrap {
    private readonly logger = new Logger(PackJob.name)
    private readonly outcomes: Counter<'outcome'>

    constructor(
        @Inject(PG_BOSS) private readonly boss: PgBoss,
        @Inject(DB) private readonly db: Db,
        @Inject(cvConfig.KEY) private readonly cv: ConfigType<typeof cvConfig>,
        private readonly repository: PacksRepository,
        private readonly matches: MatchesRepository,
        private readonly cvs: CvsRepository,
        private readonly catalog: CatalogClient,
        private readonly profiles: ProfileClient,
        private readonly llm: LlmGatewayClient,
        private readonly relay: OutboxRelay,
        metrics: Metrics,
    ) {
        this.outcomes = metrics.counter({
            name: 'generator_packs_total',
            help: 'Packs by outcome: ready, failed, retry (back to the queue), skipped.',
            labelNames: [
                'outcome',
            ],
        })
    }

    async onModuleInit() {
        await this.boss.createQueue(PACK_QUEUE, {
            retryLimit: RETRY_LIMIT,
            retryDelay: 10,
            retryBackoff: true,
            retryDelayMax: 120,
            expireInSeconds: EXPIRE_SECONDS,
        })
    }

    async onApplicationBootstrap() {
        await this.boss.work(
            PACK_QUEUE,
            {
                pollingIntervalSeconds: 1,
                localConcurrency: PACK_CONCURRENCY,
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

    async request(tx: Tx, packId: string) {
        await this.boss.send(
            PACK_QUEUE,
            {
                packId,
            },
            {
                singletonKey: packId,
                db: fromDrizzle(tx, sql),
            },
        )
    }

    private async run(job: JobWithMetadata<unknown>): Promise<Outcome> {
        const payload = payloadSchema.safeParse(job.data)
        if (!payload.success) return 'skipped'
        const row = await this.repository.start(payload.data.packId)
        if (!row) return 'skipped'
        const lastTry = job.retryCount >= job.retryLimit
        try {
            await this.make(row, job.signal)
            return 'ready'
        } catch (error) {
            const known =
                error instanceof PackStepError || error instanceof LlmCallError || error instanceof UpstreamError
            const code = known ? error.code : 'internal'
            const retryable = known ? error.retryable : true
            if (retryable && !lastTry) {
                this.logger.warn(
                    {
                        jobId: job.id,
                        packId: row.id,
                        code,
                        retryCount: job.retryCount,
                    },
                    'Pack goes back to the queue',
                )
                throw error
            }
            const failure =
                code === 'still_running' ? 'llm_timeout' : code === 'catalog_not_found' ? 'vacancy_not_found' : code
            await this.fail(row, failure)
            return 'failed'
        }
    }

    private async make(row: PackRow, signal: AbortSignal) {
        const card = await this.catalog.card(row.vacancyId, signal)
        const profile = await this.profiles.cvInput(row.userId, signal)
        const [match] = await this.matches.list(
            row.userId,
            {
                vacancyId: row.vacancyId,
                status: 'succeeded',
            },
            1,
        )
        const cvRow = await this.cvs.latestReady(row.applicationId)
        const cv = cvRow?.userId === row.userId && cvRow.document ? cvRow : undefined
        const cvUrl = cv?.fileName
            ? `${this.cv.publicUrl}/${row.applicationId}/${encodeURIComponent(cv.fileName)}`
            : null
        const language = packLanguage(card.document.language)
        const form = card.applyForm ?? null
        const plan = planForm(form, profile.document, language)
        await this.repository.setInputs(row.id, {
            vacancyVersion: card.vacancy.version,
            vacancyPromptVersion: card.document.promptVersion,
            vacancyFormatVersion: card.document.formatVersion,
            profileVersion: profile.version,
            matchId: match?.id ?? null,
            cvId: cv?.id ?? null,
            language,
        })

        let answer = row.answer
        if (!answer) {
            const completion = await this.call(
                row,
                'llmJobId',
                {
                    system: packSystemPrompt(
                        language,
                        withoutNames(profile.document.settings.promptAdditions.letters, profile.document),
                        profile.document.voice.rules.map(rule => withoutNames(rule, profile.document)),
                    ),
                    user: packUserMessage({
                        vacancy: card.document,
                        cv: cv?.document ?? null,
                        profile: profile.document,
                        language,
                        questions: plan.questions,
                    }),
                    schema: packAnswerSchema,
                    schemaName: 'pack',
                    purpose: 'pack-write',
                },
                signal,
            )
            answer = completion.output
            await this.repository.written(row.id, {
                answer,
                promptTokens: completion.promptTokens ?? null,
                completionTokens: completion.completionTokens ?? null,
            })
        }

        // The claim check, as D-153 for the CV: round 1 on everything the model wrote, round 2 on its rewrites.
        const generated = new Set(plan.questions.map(question => question.key))
        const items = checkItems(answer, generated)
        const checks = [
            ...((row.check?.answers ?? []) as PackCheck[]),
        ]
        const ask = async (list: typeof items) =>
            (
                await this.call(
                    row,
                    'checkJobId',
                    {
                        system: PACK_CHECK_SYSTEM_PROMPT,
                        user: packCheckUserMessage(list, cv?.document ?? null, profile.document),
                        schema: packCheckSchema,
                        schemaName: 'pack_check',
                        purpose: 'pack-check',
                    },
                    signal,
                )
            ).output
        if (!checks[0] && items.length) {
            checks.push(await ask(items))
            await this.repository.checked(row.id, applyCheck(answer, checks, items.length).record)
        }
        const recheck = checks[0] ? recheckItems(checks[0]) : []
        if (checks.length === 1 && recheck.length) {
            checks.push(await ask(recheck))
            await this.repository.checked(row.id, applyCheck(answer, checks, items.length).record)
        }
        const checked = applyCheck(answer, checks, items.length)
        const name = firstNameOf(profile.document, language)
        const content: PackContent = {
            language,
            cvUrl,
            texts: finishTexts(checked.answer, {
                cvUrl,
                name,
                signature: signatureOf(profile.document, language),
            }),
            answers: finishAnswers(formAnswers(form, profile.document, plan, checked.answer.answers), name),
            warnings: checked.warnings,
        }
        const missing = content.answers.filter(item => item.source === 'missing' && item.required).length
        const saved = await this.db.transaction(async tx => {
            const ready = await this.repository.ready(tx, row.id, content)
            if (!ready?.finishedAt) return false
            await enqueueEvent(
                tx,
                packReadyV1.create({
                    aggregateId: row.applicationId,
                    payload: {
                        packId: row.id,
                        userId: row.userId,
                        applicationId: row.applicationId,
                        vacancyId: row.vacancyId,
                        version: row.version,
                        cvId: cv?.id ?? null,
                        language,
                        missingAnswers: missing,
                        finishedAt: ready.finishedAt.toISOString(),
                    },
                }),
            )
            return true
        })
        if (saved) this.relay.kick()
        this.logger.log(
            {
                packId: row.id,
                applicationId: row.applicationId,
                fields: content.answers.length,
                missing,
                flagged: checked.record.flagged.length,
            },
            'Pack ready',
        )
    }

    /** One model call through the gateway's jobs: a new job, or the one the pack already has in `field`. */
    private async call<T>(
        row: PackRow,
        field: 'llmJobId' | 'checkJobId',
        call: Omit<StructuredCall, 'model' | 'reasoningEffort' | 'schema'> & {
            schema: z.ZodType<T>
        },
        signal: AbortSignal,
    ): Promise<Completion<T>> {
        let jobId = row[field]
        if (!jobId) {
            jobId = await this.llm.submit(
                {
                    ...call,
                    model: row.model,
                    reasoningEffort: row.effort,
                },
                signal,
            )
            await this.repository.setJob(row.id, field, jobId)
        }
        row[field] = null
        const deadline = Date.now() + WAIT_MS
        for (;;) {
            let job: Awaited<ReturnType<LlmGatewayClient['job']>>
            try {
                job = await this.llm.job(jobId, signal)
            } catch (error) {
                if (error instanceof LlmCallError && error.code === 'llm_job_lost') {
                    await this.repository.setJob(row.id, field, null)
                    throw new PackStepError('llm_job_lost', true)
                }
                throw error
            }
            if (job.status === 'succeeded') return readCompletion(job.result, call.schema)
            if (job.status === 'failed') {
                await this.repository.setJob(row.id, field, null)
                throw classifyJobError(job.error)
            }
            if (signal.aborted || Date.now() > deadline) throw new PackStepError('still_running', true)
            await sleep(POLL_MS, signal)
        }
    }

    private async fail(row: PackRow, code: string) {
        const saved = await this.db.transaction(async tx => {
            const failed = await this.repository.fail(tx, row.id, code)
            if (!failed?.finishedAt) return false
            await enqueueEvent(
                tx,
                packFailedV1.create({
                    aggregateId: row.applicationId,
                    payload: {
                        packId: row.id,
                        userId: row.userId,
                        applicationId: row.applicationId,
                        vacancyId: row.vacancyId,
                        version: row.version,
                        failureCode: code,
                        finishedAt: failed.finishedAt.toISOString(),
                    },
                }),
            )
            return true
        })
        if (saved) this.relay.kick()
        this.logger.warn(
            {
                packId: row.id,
                code,
            },
            'Pack failed',
        )
    }
}
