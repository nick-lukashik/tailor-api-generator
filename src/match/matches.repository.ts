import { Inject, Injectable } from '@nestjs/common'
import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import { DB } from '../common/database/database.js'
import { matchRuns } from '../db/schema.js'
import type { Db, MatchRunRow, NewMatchRun, Tx } from '../db/types.js'
import type { MatchResult, ModelMatch } from './match-format.js'

type Executor = Db | Tx

@Injectable()
export class MatchesRepository {
    constructor(@Inject(DB) private readonly db: Db) {}

    async insert(tx: Tx, values: NewMatchRun): Promise<MatchRunRow> {
        const [row] = await tx.insert(matchRuns).values(values).returning()
        if (!row) throw new Error('match was not created')
        return row
    }

    /** One request at a time per person and vacancy. */
    async lockKey(tx: Tx, key: string) {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`)
    }

    /** A match of this person and vacancy that is queued or running. */
    async active(tx: Executor, userId: string, vacancyId: string): Promise<MatchRunRow | undefined> {
        const [row] = await tx
            .select()
            .from(matchRuns)
            .where(
                and(
                    eq(matchRuns.userId, userId),
                    eq(matchRuns.vacancyId, vacancyId),
                    inArray(matchRuns.status, [
                        'queued',
                        'running',
                    ]),
                ),
            )
            .orderBy(desc(matchRuns.id))
            .limit(1)
        return row
    }

    /** Marks the run as running; undefined when it is finished already (a repeated job). */
    async start(id: string): Promise<MatchRunRow | undefined> {
        const [row] = await this.db
            .update(matchRuns)
            .set({
                status: 'running',
                startedAt: sql`coalesce(${matchRuns.startedAt}, now())`,
            })
            .where(
                and(
                    eq(matchRuns.id, id),
                    inArray(matchRuns.status, [
                        'queued',
                        'running',
                    ]),
                ),
            )
            .returning()
        return row
    }

    async setVersions(
        id: string,
        vacancy: {
            version: number
            promptVersion: number
            formatVersion: number
        },
        profileVersion: number,
    ) {
        await this.db
            .update(matchRuns)
            .set({
                vacancyVersion: vacancy.version,
                vacancyPromptVersion: vacancy.promptVersion,
                vacancyFormatVersion: vacancy.formatVersion,
                profileVersion,
            })
            .where(eq(matchRuns.id, id))
    }

    async setLlmJob(id: string, llmJobId: string | null) {
        await this.db
            .update(matchRuns)
            .set({
                llmJobId,
            })
            .where(eq(matchRuns.id, id))
    }

    /** A finished match of exactly these versions, whose answer can be taken again. */
    async findReusable(run: MatchRunRow, vacancyVersion: number, profileVersion: number) {
        const [row] = await this.db
            .select()
            .from(matchRuns)
            .where(
                and(
                    eq(matchRuns.userId, run.userId),
                    eq(matchRuns.vacancyId, run.vacancyId),
                    eq(matchRuns.vacancyVersion, vacancyVersion),
                    eq(matchRuns.profileVersion, profileVersion),
                    eq(matchRuns.promptVersion, run.promptVersion),
                    eq(matchRuns.model, run.model),
                    eq(matchRuns.status, 'succeeded'),
                    isNotNull(matchRuns.answer),
                ),
            )
            .orderBy(desc(matchRuns.id))
            .limit(1)
        return row
    }

    async succeed(
        tx: Tx,
        id: string,
        values: {
            answer: ModelMatch
            result: MatchResult
            reusedFrom: string | null
            promptTokens: number | null
            completionTokens: number | null
        },
    ): Promise<MatchRunRow | undefined> {
        const [row] = await tx
            .update(matchRuns)
            .set({
                status: 'succeeded',
                answer: values.answer,
                result: values.result,
                group: values.result.group,
                fit: values.result.fit,
                score: values.result.score,
                baseCvCoversMusts: values.result.baseCv.coversMusts,
                reusedFrom: values.reusedFrom,
                promptTokens: values.promptTokens,
                completionTokens: values.completionTokens,
                finishedAt: sql`now()`,
            })
            .where(and(eq(matchRuns.id, id), eq(matchRuns.status, 'running')))
            .returning()
        return row
    }

    async fail(id: string, code: string) {
        await this.db
            .update(matchRuns)
            .set({
                status: 'failed',
                failureCode: code,
                finishedAt: sql`now()`,
            })
            .where(
                and(
                    eq(matchRuns.id, id),
                    inArray(matchRuns.status, [
                        'queued',
                        'running',
                    ]),
                ),
            )
    }

    async get(userId: string, id: string): Promise<MatchRunRow | undefined> {
        const [row] = await this.db
            .select()
            .from(matchRuns)
            .where(and(eq(matchRuns.userId, userId), eq(matchRuns.id, id)))
        return row
    }

    async list(
        userId: string,
        filter: {
            vacancyId?: string
            applicationId?: string
            status?: string
        },
        limit: number,
    ): Promise<MatchRunRow[]> {
        const where = [
            eq(matchRuns.userId, userId),
        ]
        if (filter.vacancyId) where.push(eq(matchRuns.vacancyId, filter.vacancyId))
        if (filter.applicationId) where.push(eq(matchRuns.applicationId, filter.applicationId))
        if (filter.status) where.push(eq(matchRuns.status, filter.status))
        return this.db
            .select()
            .from(matchRuns)
            .where(and(...where))
            .orderBy(desc(matchRuns.id))
            .limit(limit)
    }

    /** The newest run of each application, and runs by id (the match a CV or pack followed). */
    async newestOf(userId: string, applicationIds: string[]): Promise<MatchRunRow[]> {
        if (!applicationIds.length) return []
        return this.db
            .selectDistinctOn([
                matchRuns.applicationId,
            ])
            .from(matchRuns)
            .where(and(eq(matchRuns.userId, userId), inArray(matchRuns.applicationId, applicationIds)))
            .orderBy(matchRuns.applicationId, desc(matchRuns.id))
    }

    async byIds(userId: string, ids: string[]): Promise<MatchRunRow[]> {
        if (!ids.length) return []
        return this.db
            .select()
            .from(matchRuns)
            .where(and(eq(matchRuns.userId, userId), inArray(matchRuns.id, ids)))
    }
}
