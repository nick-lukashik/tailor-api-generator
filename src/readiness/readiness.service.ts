import { Injectable, Logger } from '@nestjs/common'
import { CatalogClient } from '../clients/catalog.client.js'
import { ParserClient } from '../clients/parser.client.js'
import { CvsRepository } from '../cv/cvs.repository.js'
import type { CvRow, MatchRunRow, PackRow } from '../db/types.js'
import { MatchesRepository } from '../match/matches.repository.js'
import { PacksRepository } from '../pack/packs.repository.js'
import { cvStale, matchStale, packStale, type VacancyNow } from '../versions/stale.js'
import type { Readiness, ReadinessState } from './readiness.schemas.js'

/** Cards asked of the catalog at once. */
const CARD_CONCURRENCY = 8

const matchState = (row?: MatchRunRow): ReadinessState => {
    if (!row) return 'none'
    if (row.status === 'succeeded') return 'ready'
    return row.status === 'failed' ? 'failed' : 'running'
}

const cvState = (row?: CvRow): ReadinessState => {
    if (!row) return 'none'
    if (row.status === 'ready') return 'ready'
    return row.status === 'failed' ? 'failed' : 'running'
}

const packState = (row?: PackRow): ReadinessState => {
    if (!row) return 'none'
    if (row.status === 'ready') return 'ready'
    return row.status === 'failed' ? 'failed' : 'running'
}

/**
 * The readiness of a person's applications for the gateway's Today and pool
 * (D-159, D-175): the newest match, CV and materials of each, their states
 * and whether they were built by older rules. The vacancy now (its version,
 * whether its parse is stale) is the catalog's card; while the catalog does
 * not answer, only the parts' own versions decide.
 */
@Injectable()
export class ReadinessService {
    private readonly logger = new Logger(ReadinessService.name)

    constructor(
        private readonly matches: MatchesRepository,
        private readonly cvs: CvsRepository,
        private readonly packs: PacksRepository,
        private readonly catalog: CatalogClient,
        private readonly parser: ParserClient,
    ) {}

    async of(userId: string, applicationIds: string[]): Promise<Readiness> {
        const ids = [
            ...new Set(applicationIds),
        ]
        const [matchRows, cvRows, packRows, parser] = await Promise.all([
            this.matches.newestOf(userId, ids),
            this.cvs.newestOf(userId, ids),
            this.packs.newestOf(userId, ids),
            this.parser.versions(),
        ])
        const cvOf = new Map(
            cvRows.map(row => [
                row.applicationId,
                row,
            ]),
        )
        const packOf = new Map(
            packRows.map(row => [
                row.applicationId,
                row,
            ]),
        )
        const matchOf = new Map(
            matchRows.flatMap(row =>
                row.applicationId
                    ? [
                          [
                              row.applicationId,
                              row,
                          ] as const,
                      ]
                    : [],
            ),
        )
        // A match made before the application existed: the one its CV or materials followed.
        const followed = ids.flatMap(id => {
            const matchId = matchOf.has(id) ? null : (cvOf.get(id)?.matchId ?? packOf.get(id)?.matchId)
            return matchId
                ? [
                      matchId,
                  ]
                : []
        })
        const byId = new Map(
            (await this.matches.byIds(userId, followed)).map(row => [
                row.id,
                row,
            ]),
        )
        for (const id of ids) {
            if (matchOf.has(id)) continue
            const matchId = cvOf.get(id)?.matchId ?? packOf.get(id)?.matchId
            const row = matchId ? byId.get(matchId) : undefined
            if (row) matchOf.set(id, row)
        }
        const vacancyOf = (id: string) =>
            cvOf.get(id)?.vacancyId ?? packOf.get(id)?.vacancyId ?? matchOf.get(id)?.vacancyId
        const now = await this.vacanciesNow([
            ...new Set(ids.map(vacancyOf).filter(id => id !== undefined)),
        ])
        return {
            items: ids.map(applicationId => {
                const match = matchOf.get(applicationId)
                const cv = cvOf.get(applicationId)
                const pack = packOf.get(applicationId)
                const vacancyId = vacancyOf(applicationId)
                const vacancy = vacancyId ? now.get(vacancyId) : undefined
                const packStateNow = packState(pack)
                const built = [
                    match,
                    cv,
                    pack,
                ].filter(row => row !== undefined)
                return {
                    applicationId,
                    match: matchState(match),
                    cv: cvState(cv),
                    answers: packStateNow,
                    letters: packStateNow,
                    stale: {
                        vacancy: Boolean(
                            vacancy
                                && (vacancy.parseStale
                                    || built.some(
                                        row => row.vacancyVersion !== null && row.vacancyVersion < vacancy.version,
                                    )),
                        ),
                        match: match ? matchStale(match, parser, vacancy) : false,
                        cv: cv ? cvStale(cv, parser, vacancy) : false,
                        materials: pack ? packStale(pack, parser, vacancy) : false,
                    },
                }
            }),
        }
    }

    /** Each vacancy's current version and whether its parse is stale, from the catalog's cards. */
    private async vacanciesNow(vacancyIds: string[]): Promise<Map<string, VacancyNow>> {
        const now = new Map<string, VacancyNow>()
        let failed = 0
        for (let start = 0; start < vacancyIds.length; start += CARD_CONCURRENCY)
            await Promise.all(
                vacancyIds.slice(start, start + CARD_CONCURRENCY).map(async id => {
                    try {
                        const card = await this.catalog.card(id)
                        now.set(id, {
                            version: card.vacancy.version,
                            parseStale: card.parse.stale,
                        })
                    } catch {
                        failed++
                    }
                }),
            )
        if (failed)
            this.logger.warn(
                {
                    failed,
                },
                'Readiness without the catalog for some vacancies: their own versions decide',
            )
        return now
    }
}
