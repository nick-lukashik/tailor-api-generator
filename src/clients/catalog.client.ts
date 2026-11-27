import { Inject, Injectable } from '@nestjs/common'
import type { ConfigType } from '@nestjs/config'
import { z } from 'zod'
import { catalogConfig } from '../config/config.js'
import type { VacancyCard } from '../contracts/upstream.js'
import { internalGet, ping, UpstreamError } from './internal-client.js'

/**
 * The fields of `GET /api/v1/internal/vacancies/:id` this service's own logic
 * relies on, checked at run time; the rest is typed by tailor-api-catalog's
 * contract (`contracts/catalog.openapi.json`, its document is the parser's
 * `Vacancy`).
 */
const cardFieldsSchema = z.looseObject({
    vacancy: z.looseObject({
        id: z.uuid(),
        version: z.number().int(),
    }),
    document: z.looseObject({
        formatVersion: z.number().int(),
        promptVersion: z.number().int(),
        kind: z.string(),
        requirementItems: z.array(
            z.looseObject({
                id: z.string(),
                technologies: z.array(z.string()),
                families: z.array(z.looseObject({})),
            }),
        ),
        skills: z.array(
            z.looseObject({
                name: z.string(),
                canonical: z.string(),
                kind: z.string(),
            }),
        ),
    }),
    /** Whether the parse of the current version is stale (D-175): readiness reads it. */
    parse: z.looseObject({
        stale: z.boolean(),
    }),
    applyForm: z
        .looseObject({
            fields: z.array(z.looseObject({})),
        })
        .nullable(),
})

export type CatalogCard = VacancyCard

/** Vacancies are owned by tailor-api-catalog and asked from it with its service token. */
@Injectable()
export class CatalogClient {
    constructor(@Inject(catalogConfig.KEY) private readonly config: ConfigType<typeof catalogConfig>) {}

    async card(vacancyId: string, signal?: AbortSignal): Promise<CatalogCard> {
        const body = await internalGet('catalog', this.config, `/vacancies/${encodeURIComponent(vacancyId)}`, signal)
        if (!cardFieldsSchema.safeParse(body).success) throw new UpstreamError('catalog_bad_response', false)
        return body as CatalogCard
    }

    ping(): Promise<void> {
        return ping(this.config.url)
    }
}
