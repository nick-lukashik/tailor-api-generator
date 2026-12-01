import { Inject, Injectable } from '@nestjs/common'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { DB } from '../common/database/database.js'
import { cvs } from '../db/schema.js'
import type { CvRow, Db, NewCv, Tx } from '../db/types.js'
import type { CvDocument } from '../tex/cv-document.js'
import type { CompositionAnswer } from './cv-generation.schemas.js'
import type { CvInputs, CvReport } from './cv-inputs.js'

type Executor = Db | Tx

/** Statuses of a version the job still works on. */
export const liveStatuses = [
    'queued',
    'composing',
    'checking',
    'rendering',
] as const

@Injectable()
export class CvsRepository {
    constructor(@Inject(DB) private readonly db: Db) {}

    /** One request at a time per application. */
    async lockKey(tx: Tx, key: string) {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`)
    }

    async active(tx: Executor, applicationId: string): Promise<CvRow | undefined> {
        const [row] = await tx
            .select()
            .from(cvs)
            .where(and(eq(cvs.applicationId, applicationId), inArray(cvs.status, liveStatuses)))
            .orderBy(desc(cvs.id))
            .limit(1)
        return row
    }

    /** Whether the application has any version, whatever its status. */
    async exists(tx: Executor, applicationId: string): Promise<boolean> {
        const [row] = await tx
            .select({
                id: cvs.id,
            })
            .from(cvs)
            .where(eq(cvs.applicationId, applicationId))
            .limit(1)
        return row !== undefined
    }

    async nextVersion(tx: Tx, applicationId: string): Promise<number> {
        const [row] = await tx
            .select({
                version: sql<number>`coalesce(max(${cvs.version}), 0)::int`,
            })
            .from(cvs)
            .where(eq(cvs.applicationId, applicationId))
        return (row?.version ?? 0) + 1
    }

    async insert(tx: Tx, values: NewCv): Promise<CvRow> {
        const [row] = await tx.insert(cvs).values(values).returning()
        if (!row) throw new Error('CV was not created')
        return row
    }

    /** Marks the version as composing; undefined when it is finished already (a repeated job). */
    async start(id: string): Promise<CvRow | undefined> {
        const [row] = await this.db
            .update(cvs)
            .set({
                status: sql`case when ${cvs.status} = 'queued' then 'composing' else ${cvs.status} end`,
                startedAt: sql`coalesce(${cvs.startedAt}, now())`,
            })
            .where(and(eq(cvs.id, id), inArray(cvs.status, liveStatuses)))
            .returning()
        return row
    }

    async setInputs(
        id: string,
        values: {
            vacancyVersion: number
            vacancyPromptVersion: number
            vacancyFormatVersion: number
            profileVersion: number
            inputs: CvInputs
            title: string
        },
    ) {
        await this.db.update(cvs).set(values).where(eq(cvs.id, id))
    }

    async setLlmJob(id: string, llmJobId: string | null) {
        await this.db
            .update(cvs)
            .set({
                llmJobId,
            })
            .where(eq(cvs.id, id))
    }

    async setCheckJob(id: string, checkJobId: string | null) {
        await this.db
            .update(cvs)
            .set({
                checkJobId,
            })
            .where(eq(cvs.id, id))
    }

    /** A round of the bullet check is in (or every round: `done`, then the rest is code and tailor-api-tex). */
    async checked(id: string, report: CvReport, done: boolean) {
        await this.db
            .update(cvs)
            .set({
                report,
                checkJobId: null,
                ...(done
                    ? {
                          status: 'rendering',
                      }
                    : {}),
            })
            .where(and(eq(cvs.id, id), inArray(cvs.status, liveStatuses)))
    }

    /** The composition is in: the bullet check comes next. */
    async composed(
        id: string,
        values: {
            answer: CompositionAnswer | null
            promptTokens: number | null
            completionTokens: number | null
        },
    ) {
        await this.db
            .update(cvs)
            .set({
                ...values,
                status: 'checking',
            })
            .where(and(eq(cvs.id, id), inArray(cvs.status, liveStatuses)))
    }

    async ready(
        tx: Tx,
        id: string,
        values: {
            document: CvDocument
            fileKey: string
            fileName: string
            fileSize: number
            pages: number
            builds: number
            report: CvReport
            /** The title the CV came out with (the model's by the person's rule, D-163). */
            title: string
        },
    ): Promise<CvRow | undefined> {
        const [row] = await tx
            .update(cvs)
            .set({
                ...values,
                status: 'ready',
                finishedAt: sql`now()`,
            })
            .where(and(eq(cvs.id, id), inArray(cvs.status, liveStatuses)))
            .returning()
        return row
    }

    async fail(tx: Tx, id: string, code: string): Promise<CvRow | undefined> {
        const [row] = await tx
            .update(cvs)
            .set({
                status: 'failed',
                failureCode: code,
                finishedAt: sql`now()`,
            })
            .where(and(eq(cvs.id, id), inArray(cvs.status, liveStatuses)))
            .returning()
        return row
    }

    async get(userId: string, id: string): Promise<CvRow | undefined> {
        const [row] = await this.db
            .select()
            .from(cvs)
            .where(and(eq(cvs.userId, userId), eq(cvs.id, id)))
        return row
    }

    async list(
        userId: string,
        filter: {
            applicationId?: string
            vacancyId?: string
            status?: string
        },
        limit: number,
    ): Promise<CvRow[]> {
        const where = [
            eq(cvs.userId, userId),
        ]
        if (filter.applicationId) where.push(eq(cvs.applicationId, filter.applicationId))
        if (filter.vacancyId) where.push(eq(cvs.vacancyId, filter.vacancyId))
        if (filter.status) where.push(eq(cvs.status, filter.status))
        return this.db
            .select()
            .from(cvs)
            .where(and(...where))
            .orderBy(desc(cvs.id))
            .limit(limit)
    }

    /** The newest version (any status) of each of the person's applications named. */
    async newestOf(userId: string, applicationIds: string[]): Promise<CvRow[]> {
        if (!applicationIds.length) return []
        return this.db
            .selectDistinctOn([
                cvs.applicationId,
            ])
            .from(cvs)
            .where(and(eq(cvs.userId, userId), inArray(cvs.applicationId, applicationIds)))
            .orderBy(cvs.applicationId, desc(cvs.id))
    }

    /** The newest ready version of an application, whoever asks: the public link. */
    async latestReady(applicationId: string): Promise<CvRow | undefined> {
        const [row] = await this.db
            .select()
            .from(cvs)
            .where(and(eq(cvs.applicationId, applicationId), eq(cvs.status, 'ready')))
            .orderBy(desc(cvs.id))
            .limit(1)
        return row
    }
}
