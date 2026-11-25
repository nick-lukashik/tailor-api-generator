import { Readable } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleInit } from '@nestjs/common'
import type { Counter } from '@prometheus-io/client'
import { sql } from 'drizzle-orm'
import { fromDrizzle, type JobWithMetadata, PgBoss } from 'pg-boss'
import { z } from 'zod'
import { CatalogClient } from '../clients/catalog.client.js'
import { UpstreamError } from '../clients/internal-client.js'
import { ProfileClient } from '../clients/profile.client.js'
import { DB } from '../common/database/database.js'
import { AppError } from '../common/http/app-error.js'
import { PG_BOSS } from '../common/jobs/jobs.module.js'
import { enqueueEvent } from '../common/messaging/outbox.js'
import { OutboxRelay } from '../common/messaging/outbox-relay.js'
import { Metrics } from '../common/metrics/metrics.js'
import type { CvRow, Db, Tx } from '../db/types.js'
import { LlmGatewayClient } from '../llm/llm-gateway.client.js'
import { type Completion, classifyJobError, LlmCallError, readCompletion } from '../llm/llm-gateway.js'
import { MatchesRepository } from '../match/matches.repository.js'
import type { ProfileDocument } from '../profile/profile.schemas.js'
import { FileStorage, StorageError } from '../storage/file-storage.js'
import type { CvDocument, CvMeasurement } from '../tex/cv-document.js'
import { TailorTexClient } from '../tex/tailor-tex.client.js'
import { cvFailedV1, cvReadyV1 } from './cv.events.js'
import { compositionSystemPrompt } from './cv.prompts.js'
import { cvFileName } from './cv-file-name.js'
import { type CompositionAnswer, compositionAnswerSchema } from './cv-generation.schemas.js'
import { type CvPlan, contentOf, inputsOf, planCv } from './cv-plan.js'
import { CvsRepository } from './cvs.repository.js'
import { fitCv } from './fitting.js'
import { cvName, masterCvIssues } from './master-cv.js'
import { bulletId, initialFitState } from './tailored-cv.js'

export const CV_QUEUE = 'generator.cv'

/** CVs a pod makes at once: each mostly waits for the gateway; tailor-tex builds queue in the client (D-133). */
export const CV_CONCURRENCY = 4

const TEMPLATE = 'minimal-violet'
const POLL_MS = 2_000
/** One run waits this long for the model, then hands the job back (it picks up the same gateway job). */
const WAIT_MS = 9 * 60_000
/** The wait for the model, the fit's builds (each waiting for a slot of tailor-tex) and the upload. */
const EXPIRE_SECONDS = 25 * 60
const RETRY_LIMIT = 5

const payloadSchema = z.object({
    cvId: z.uuid(),
})

type Outcome = 'ready' | 'failed' | 'retry' | 'skipped'

/** A step that cannot go on, with a short code stored on the CV; `retryable` goes back to the queue. */
export class CvStepError extends Error {
    constructor(
        readonly code: string,
        readonly retryable: boolean,
    ) {
        super(code)
        this.name = 'CvStepError'
    }
}

/** A failure of tailor-tex as a short code: busy, down or slow is retried, a document it cannot build is not. */
function texFailure(error: unknown): never {
    if (error instanceof AppError) {
        if (error.code === 'TIMEOUT') throw new CvStepError('tex_timeout', true)
        if (error.code === 'UNPROCESSABLE') throw new CvStepError('tex_unprocessable', false)
        throw new CvStepError('tex_unavailable', true)
    }
    throw error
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
 * `generator.cv { cvId }`: one version of a tailored CV. The match it
 * follows (this service), the vacancy (tailor-api-catalog), the person's
 * current profile (tailor-api-profile); the plan by code (`cv-plan.ts`); one
 * model call through the gateway's jobs for the bullets and the summary (none
 * for a general vacancy); the fit to the pages and the PDF in tailor-tex; the
 * file in storage. The version and `generator.cv.ready.v1` (or `failed`)
 * commit together. A repeated run continues where the last one stopped: the
 * gateway job and the model's answer are on the row.
 */
@Injectable()
export class CvJob implements OnModuleInit, OnApplicationBootstrap {
    private readonly logger = new Logger(CvJob.name)
    private readonly outcomes: Counter<'outcome'>

    constructor(
        @Inject(PG_BOSS) private readonly boss: PgBoss,
        @Inject(DB) private readonly db: Db,
        private readonly repository: CvsRepository,
        private readonly matches: MatchesRepository,
        private readonly catalog: CatalogClient,
        private readonly profiles: ProfileClient,
        private readonly llm: LlmGatewayClient,
        private readonly tex: TailorTexClient,
        private readonly storage: FileStorage,
        private readonly relay: OutboxRelay,
        metrics: Metrics,
    ) {
        this.outcomes = metrics.counter({
            name: 'generator_cvs_total',
            help: 'CV versions by outcome: ready, failed, retry (back to the queue), skipped.',
            labelNames: [
                'outcome',
            ],
        })
    }

    async onModuleInit() {
        await this.boss.createQueue(CV_QUEUE, {
            retryLimit: RETRY_LIMIT,
            retryDelay: 10,
            retryBackoff: true,
            retryDelayMax: 120,
            expireInSeconds: EXPIRE_SECONDS,
        })
    }

    async onApplicationBootstrap() {
        await this.boss.work(
            CV_QUEUE,
            {
                pollingIntervalSeconds: 1,
                localConcurrency: CV_CONCURRENCY,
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

    /** Queues a version, committed or rolled back with `tx`. */
    async request(tx: Tx, cvId: string) {
        await this.boss.send(
            CV_QUEUE,
            {
                cvId,
            },
            {
                singletonKey: cvId,
                db: fromDrizzle(tx, sql),
            },
        )
    }

    private async run(job: JobWithMetadata<unknown>): Promise<Outcome> {
        const payload = payloadSchema.safeParse(job.data)
        if (!payload.success) return 'skipped'
        const row = await this.repository.start(payload.data.cvId)
        if (!row) return 'skipped'
        const lastTry = job.retryCount >= job.retryLimit
        const startedAt = performance.now()
        try {
            await this.make(row, job.signal)
            this.logger.log(
                {
                    jobId: job.id,
                    cvId: row.id,
                    applicationId: row.applicationId,
                    ms: Math.round(performance.now() - startedAt),
                },
                'CV ready',
            )
            return 'ready'
        } catch (error) {
            const known =
                error instanceof CvStepError
                || error instanceof LlmCallError
                || error instanceof UpstreamError
                || error instanceof StorageError
            const code = known ? error.code : 'internal'
            const retryable = known ? error.retryable : true
            if (retryable && !lastTry) {
                this.logger.warn(
                    {
                        jobId: job.id,
                        cvId: row.id,
                        code,
                        retryCount: job.retryCount,
                    },
                    'CV goes back to the queue',
                )
                throw error
            }
            const failure =
                code === 'still_running' ? 'llm_timeout' : code === 'catalog_not_found' ? 'vacancy_not_found' : code
            await this.fail(row, failure)
            return 'failed'
        }
    }

    private async make(row: CvRow, signal: AbortSignal) {
        const match = await this.matches.get(row.userId, row.matchId)
        if (!match?.result || match.status !== 'succeeded') throw new CvStepError('match_not_ready', false)
        const card = await this.catalog.card(row.vacancyId, signal)
        const profile = await this.profiles.document(row.userId, signal)
        const plan = planCv({
            profile: profile.document,
            vacancy: card.document,
            match: match.result,
        })
        await this.repository.setInputs(row.id, {
            vacancyVersion: card.vacancy.version,
            profileVersion: profile.version,
            inputs: inputsOf(plan, match),
            title: plan.title,
            withAiOnly: plan.analysis.withAiOnly,
        })

        let answer = row.answer ?? null
        if (!plan.general && !answer) {
            const completion = await this.compose(row, plan, profile.document, signal)
            answer = completion.output
            await this.repository.composed(row.id, {
                answer,
                promptTokens: completion.promptTokens ?? null,
                completionTokens: completion.completionTokens ?? null,
            })
        } else if (row.status === 'composing')
            await this.repository.composed(row.id, {
                answer,
                promptTokens: row.promptTokens,
                completionTokens: row.completionTokens,
            })

        const made = contentOf(plan, profile.document, card.document, answer)
        if (made.changes && !made.changes.tailored)
            this.logger.warn(
                {
                    cvId: row.id,
                    bullets: made.changes.bullets,
                    unchanged: made.changes.unchanged,
                },
                'Most bullets not tailored to the vacancy',
            )
        if (made.missingSkills.length)
            this.logger.warn(
                {
                    cvId: row.id,
                    missing: made.missingSkills.length,
                },
                'Vacancy skills missing from the CV',
            )
        const file = await this.render(row, profile.document, made, signal)
        const saved = await this.db.transaction(async tx => {
            const ready = await this.repository.ready(tx, row.id, file)
            if (!ready?.finishedAt) return false
            await enqueueEvent(
                tx,
                cvReadyV1.create({
                    aggregateId: row.applicationId,
                    payload: {
                        cvId: row.id,
                        userId: row.userId,
                        applicationId: row.applicationId,
                        vacancyId: row.vacancyId,
                        version: row.version,
                        matchId: row.matchId,
                        profileVersion: profile.version,
                        vacancyVersion: card.vacancy.version,
                        title: plan.title,
                        fileName: file.fileName,
                        pages: file.pages,
                        withAiOnly: plan.analysis.withAiOnly,
                        finishedAt: ready.finishedAt.toISOString(),
                    },
                }),
            )
            return true
        })
        if (saved) this.relay.kick()
    }

    /** The model's answer: a new gateway job, or the one this version already has. */
    private async compose(
        row: CvRow,
        plan: CvPlan,
        profile: ProfileDocument,
        signal: AbortSignal,
    ): Promise<Completion<CompositionAnswer>> {
        let llmJobId = row.llmJobId
        if (!llmJobId) {
            llmJobId = await this.llm.submit(
                {
                    model: row.model,
                    reasoningEffort: row.effort,
                    system: compositionSystemPrompt(profile.settings.promptAdditions.cv),
                    user: plan.message ?? '',
                    schema: compositionAnswerSchema,
                    schemaName: 'cv_composition',
                    purpose: 'cv-compose',
                },
                signal,
            )
            await this.repository.setLlmJob(row.id, llmJobId)
        }
        const deadline = Date.now() + WAIT_MS
        for (;;) {
            let job: Awaited<ReturnType<LlmGatewayClient['job']>>
            try {
                job = await this.llm.job(llmJobId, signal)
            } catch (error) {
                if (error instanceof LlmCallError && error.code === 'llm_job_lost') {
                    await this.repository.setLlmJob(row.id, null)
                    throw new CvStepError('llm_job_lost', true)
                }
                throw error
            }
            if (job.status === 'succeeded') return readCompletion(job.result, compositionAnswerSchema)
            if (job.status === 'failed') {
                await this.repository.setLlmJob(row.id, null)
                throw classifyJobError(job.error)
            }
            if (signal.aborted || Date.now() > deadline) throw new CvStepError('still_running', true)
            await sleep(POLL_MS, signal)
        }
    }

    /** The document checked, fitted to the pages, built and stored. */
    private async render(
        row: CvRow,
        profile: ProfileDocument,
        made: ReturnType<typeof contentOf>,
        signal: AbortSignal,
    ) {
        const caseIndex = new Map(
            profile.cases.map((item, index) => [
                item.id,
                index,
            ]),
        )
        const issues = masterCvIssues(made.build(initialFitState()))
        if (issues.length) {
            this.logger.warn(
                {
                    cvId: row.id,
                    paths: issues.map(issue => issue.path),
                },
                'Tailored CV document invalid',
            )
            throw new CvStepError('cv_invalid_document', false)
        }
        const maxPages = profile.settings.maxPages
        const fit = await fitCv(
            {
                content: made.content,
                maxPages,
                build: made.build,
                bulletIds: new Map(
                    made.content.jobs.flatMap(job =>
                        job.bullets.map(bullet => [
                            bullet.caseId,
                            bulletId(bullet.caseId, caseIndex.get(bullet.caseId) ?? 0),
                        ]),
                    ),
                ),
            },
            (document: CvDocument): Promise<CvMeasurement> =>
                this.tex
                    .measure(
                        {
                            document,
                            template: TEMPLATE,
                            maxPages,
                        },
                        signal,
                    )
                    .catch(texFailure),
            initialFitState(),
        )
        if (!fit.fitted) throw new CvStepError(fit.code, false)
        const rendered = await this.tex
            .render(
                {
                    document: fit.document,
                    template: TEMPLATE,
                    maxPages,
                },
                signal,
            )
            .catch(texFailure)
        const pdf = await buffer(Readable.fromWeb(rendered.body as NodeReadableStream<Uint8Array>))
        const fileKey = this.storage.key(`cv/${row.applicationId}/${row.id}.pdf`)
        await this.storage.put(fileKey, pdf, 'application/pdf')
        if (fit.nearMiss)
            this.logger.warn(
                {
                    cvId: row.id,
                    overfullPt: fit.measurement.overfullPt,
                },
                'CV taken with a line slightly over the margin',
            )
        return {
            document: fit.document,
            fileKey,
            fileName: cvFileName(cvName(profile), made.headline),
            fileSize: pdf.length,
            pages: rendered.pages ?? fit.measurement.pages,
            builds: fit.builds + 1,
        }
    }

    private async fail(row: CvRow, code: string) {
        const saved = await this.db.transaction(async tx => {
            const failed = await this.repository.fail(tx, row.id, code)
            if (!failed?.finishedAt) return false
            await enqueueEvent(
                tx,
                cvFailedV1.create({
                    aggregateId: row.applicationId,
                    payload: {
                        cvId: row.id,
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
                cvId: row.id,
                applicationId: row.applicationId,
                code,
            },
            'CV failed',
        )
    }
}
