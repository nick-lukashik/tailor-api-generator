import { Inject, Injectable } from '@nestjs/common'
import type { ConfigType } from '@nestjs/config'
import { z } from 'zod'
import { catalogConfig } from '../config/config.js'
import { applyFormSchema } from '../vacancy/apply-form.js'
import { vacancySchema } from '../vacancy/vacancy-format.js'
import { internalGet, ping, UpstreamError } from './internal-client.js'

/** What matching needs of `GET /api/v1/internal/vacancies/:id`: the version and the document. */
const cardSchema = z.object({
    vacancy: z.looseObject({
        id: z.uuid(),
        version: z.number().int(),
        state: z.string(),
        title: z.string().nullable(),
        company: z.string().nullable(),
    }),
    document: vacancySchema,
    /** The vacancy's apply form, when the board shows one. */
    applyForm: applyFormSchema.nullable().optional(),
})
export type CatalogCard = z.output<typeof cardSchema>

/** Vacancies are owned by tailor-api-catalog and asked from it with its service token. */
@Injectable()
export class CatalogClient {
    constructor(@Inject(catalogConfig.KEY) private readonly config: ConfigType<typeof catalogConfig>) {}

    async card(vacancyId: string, signal?: AbortSignal): Promise<CatalogCard> {
        const body = await internalGet('catalog', this.config, `/vacancies/${encodeURIComponent(vacancyId)}`, signal)
        const card = cardSchema.safeParse(body)
        if (!card.success) throw new UpstreamError('catalog_bad_response', false)
        return card.data
    }

    ping(): Promise<void> {
        return ping(this.config.url)
    }
}
