import { Inject, Injectable } from '@nestjs/common'
import type { ConfigType } from '@nestjs/config'
import { ParserClient } from '../clients/parser.client.js'
import { DB } from '../common/database/database.js'
import { notFound } from '../common/http/app-error.js'
import { uuidv7 } from '../common/ids.js'
import { llmConfig } from '../config/config.js'
import type { Db, MatchRunRow, Tx } from '../db/types.js'
import { matchStale, type ParserVersions } from '../versions/stale.js'
import { MatchJob } from './match.job.js'
import { MATCH_PROMPT_VERSION } from './match.prompt.js'
import { MATCH_FORMAT_VERSION } from './match-format.js'
import { MatchesRepository } from './matches.repository.js'
import type { Match, MatchListQuery, RequestMatch } from './matches.schemas.js'

export const toMatch = (row: MatchRunRow, parser?: ParserVersions): Match => ({
    id: row.id,
    vacancyId: row.vacancyId,
    applicationId: row.applicationId,
    status: row.status as Match['status'],
    failureCode: row.failureCode,
    versions: {
        prompt: row.promptVersion,
        format: row.formatVersion,
        model: row.model,
        profile: row.profileVersion,
        vacancy: row.vacancyVersion,
        vacancyParse:
            row.vacancyPromptVersion !== null && row.vacancyFormatVersion !== null
                ? {
                      prompt: row.vacancyPromptVersion,
                      format: row.vacancyFormatVersion,
                  }
                : null,
    },
    stale: matchStale(row, parser),
    group: row.group as Match['group'],
    fit: row.fit as Match['fit'],
    score: row.score,
    baseCvCoversMusts: row.baseCvCoversMusts,
    result: row.result ?? null,
    reusedFrom: row.reusedFrom,
    origin: row.origin,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
})

/** Match runs of a person: asked for, listed, read. */
@Injectable()
export class MatchesService {
    constructor(
        @Inject(DB) private readonly db: Db,
        @Inject(llmConfig.KEY) private readonly llm: ConfigType<typeof llmConfig>,
        private readonly repository: MatchesRepository,
        private readonly job: MatchJob,
        private readonly parser: ParserClient,
    ) {}

    /** A match of the person and the vacancy: the one under way, or a new one. */
    async request(userId: string, input: RequestMatch, origin: 'person' | 'application' = 'person'): Promise<Match> {
        const row = await this.db.transaction(tx => this.requestIn(tx, userId, input, origin))
        return toMatch(row, await this.parser.versions())
    }

    async requestIn(tx: Tx, userId: string, input: RequestMatch, origin: 'person' | 'application') {
        await this.repository.lockKey(tx, `match:${userId}:${input.vacancyId}`)
        const active = await this.repository.active(tx, userId, input.vacancyId)
        if (active) return active
        const row = await this.repository.insert(tx, {
            id: uuidv7(),
            userId,
            vacancyId: input.vacancyId,
            applicationId: input.applicationId,
            status: 'queued',
            promptVersion: MATCH_PROMPT_VERSION,
            formatVersion: MATCH_FORMAT_VERSION,
            model: this.llm.model,
            effort: this.llm.effort,
            allowReuse: !input.force,
            origin,
        })
        await this.job.request(tx, row.id)
        return row
    }

    async get(userId: string, id: string): Promise<Match> {
        const row = await this.repository.get(userId, id)
        if (!row) throw notFound('Match')
        return toMatch(row, await this.parser.versions())
    }

    async list(userId: string, query: MatchListQuery) {
        const rows = await this.repository.list(userId, query, query.limit)
        const parser = await this.parser.versions()
        return {
            items: rows.map(row => toMatch(row, parser)),
        }
    }

    /** The newest match of the person and the vacancy that succeeded. */
    async latest(userId: string, vacancyId: string): Promise<Match> {
        const [row] = await this.repository.list(
            userId,
            {
                vacancyId,
                status: 'succeeded',
            },
            1,
        )
        if (!row) throw notFound('Match')
        return toMatch(row, await this.parser.versions())
    }
}
