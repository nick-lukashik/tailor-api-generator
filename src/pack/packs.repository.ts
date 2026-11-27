import { Inject, Injectable } from '@nestjs/common'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { DB } from '../common/database/database.js'
import { type PackEdits, packs } from '../db/schema.js'
import type { Db, NewPack, PackRow, Tx } from '../db/types.js'
import type { PackAnswer, PackContent } from './pack-format.js'
import type { PackCheckRecord } from './pack-texts.js'

type Executor = Db | Tx

export const livePackStatuses = [
    'queued',
    'writing',
    'checking',
] as const

@Injectable()
export class PacksRepository {
    constructor(@Inject(DB) private readonly db: Db) {}

    async lockKey(tx: Tx, key: string) {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`)
    }

    async active(tx: Executor, applicationId: string): Promise<PackRow | undefined> {
        const [row] = await tx
            .select()
            .from(packs)
            .where(and(eq(packs.applicationId, applicationId), inArray(packs.status, livePackStatuses)))
            .orderBy(desc(packs.id))
            .limit(1)
        return row
    }

    async nextVersion(tx: Tx, applicationId: string): Promise<number> {
        const [row] = await tx
            .select({
                version: sql<number>`coalesce(max(${packs.version}), 0)::int`,
            })
            .from(packs)
            .where(eq(packs.applicationId, applicationId))
        return (row?.version ?? 0) + 1
    }

    async insert(tx: Tx, values: NewPack): Promise<PackRow> {
        const [row] = await tx.insert(packs).values(values).returning()
        if (!row) throw new Error('pack was not created')
        return row
    }

    async start(id: string): Promise<PackRow | undefined> {
        const [row] = await this.db
            .update(packs)
            .set({
                status: sql`case when ${packs.status} = 'queued' then 'writing' else ${packs.status} end`,
                startedAt: sql`coalesce(${packs.startedAt}, now())`,
            })
            .where(and(eq(packs.id, id), inArray(packs.status, livePackStatuses)))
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
            matchId: string | null
            cvId: string | null
            language: string
        },
    ) {
        await this.db.update(packs).set(values).where(eq(packs.id, id))
    }

    async setJob(id: string, field: 'llmJobId' | 'checkJobId', jobId: string | null) {
        await this.db
            .update(packs)
            .set({
                [field]: jobId,
            })
            .where(eq(packs.id, id))
    }

    async written(
        id: string,
        values: {
            answer: PackAnswer
            promptTokens: number | null
            completionTokens: number | null
        },
    ) {
        await this.db
            .update(packs)
            .set({
                ...values,
                status: 'checking',
                llmJobId: null,
            })
            .where(and(eq(packs.id, id), inArray(packs.status, livePackStatuses)))
    }

    async checked(id: string, check: PackCheckRecord) {
        await this.db
            .update(packs)
            .set({
                check,
                checkJobId: null,
            })
            .where(and(eq(packs.id, id), inArray(packs.status, livePackStatuses)))
    }

    async ready(tx: Tx, id: string, content: PackContent): Promise<PackRow | undefined> {
        const [row] = await tx
            .update(packs)
            .set({
                content,
                status: 'ready',
                finishedAt: sql`now()`,
            })
            .where(and(eq(packs.id, id), inArray(packs.status, livePackStatuses)))
            .returning()
        return row
    }

    async fail(tx: Tx, id: string, code: string): Promise<PackRow | undefined> {
        const [row] = await tx
            .update(packs)
            .set({
                status: 'failed',
                failureCode: code,
                finishedAt: sql`now()`,
            })
            .where(and(eq(packs.id, id), inArray(packs.status, livePackStatuses)))
            .returning()
        return row
    }

    async setEdits(id: string, edits: PackEdits) {
        const [row] = await this.db
            .update(packs)
            .set({
                edits,
                editedAt: sql`now()`,
            })
            .where(and(eq(packs.id, id), eq(packs.status, 'ready')))
            .returning()
        return row
    }

    async get(userId: string, id: string): Promise<PackRow | undefined> {
        const [row] = await this.db
            .select()
            .from(packs)
            .where(and(eq(packs.userId, userId), eq(packs.id, id)))
        return row
    }

    async list(
        userId: string,
        filter: {
            applicationId?: string
            status?: string
        },
        limit: number,
    ): Promise<PackRow[]> {
        const where = [
            eq(packs.userId, userId),
        ]
        if (filter.applicationId) where.push(eq(packs.applicationId, filter.applicationId))
        if (filter.status) where.push(eq(packs.status, filter.status))
        return this.db
            .select()
            .from(packs)
            .where(and(...where))
            .orderBy(desc(packs.id))
            .limit(limit)
    }

    /** The newest version of each application. */
    async newestOf(userId: string, applicationIds: string[]): Promise<PackRow[]> {
        if (!applicationIds.length) return []
        return this.db
            .selectDistinctOn([
                packs.applicationId,
            ])
            .from(packs)
            .where(and(eq(packs.userId, userId), inArray(packs.applicationId, applicationIds)))
            .orderBy(packs.applicationId, desc(packs.id))
    }
}
