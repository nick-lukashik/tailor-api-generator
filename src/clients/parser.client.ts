import { Inject, Injectable, Logger } from '@nestjs/common'
import type { ConfigType } from '@nestjs/config'
import { z } from 'zod'
import { parserConfig } from '../config/config.js'
import type { SkillFamilies } from '../contracts/upstream.js'
import { internalGet, ping, UpstreamError } from './internal-client.js'

/** The fields of `GET /api/v1/internal/skill-families` of tailor-api-parser this service reads, checked at run time. */
const familiesSchema = z.looseObject({
    families: z.array(
        z.looseObject({
            id: z.string(),
            terms: z.array(z.string()),
        }),
    ),
})

/** How long the families are kept: they change only with a migration or a person's edit of the dictionary. */
const CACHE_MS = 5 * 60_000

/**
 * The families of technologies (D-164), owned by tailor-api-parser's
 * dictionary and asked with its service token, kept a few minutes. While the
 * parser does not answer, the last answer stands; without one, the step is
 * retried.
 */
@Injectable()
export class ParserClient {
    private readonly logger = new Logger(ParserClient.name)
    private cached?: {
        at: number
        families: SkillFamilies
    }

    constructor(@Inject(parserConfig.KEY) private readonly config: ConfigType<typeof parserConfig>) {}

    async families(signal?: AbortSignal): Promise<SkillFamilies> {
        if (this.cached && Date.now() - this.cached.at < CACHE_MS) return this.cached.families
        try {
            const body = await internalGet('parser', this.config, '/skill-families', signal)
            const parsed = familiesSchema.safeParse(body)
            if (!parsed.success) throw new UpstreamError('parser_bad_response', false)
            this.cached = {
                at: Date.now(),
                families: parsed.data.families,
            }
            return parsed.data.families
        } catch (error) {
            if (!this.cached) throw error instanceof UpstreamError ? new UpstreamError(error.code, true) : error
            this.logger.warn(
                {
                    code: error instanceof UpstreamError ? error.code : 'unknown',
                },
                'Skill families from the cache: the parser did not answer',
            )
            return this.cached.families
        }
    }

    ping(): Promise<void> {
        return ping(this.config.url)
    }
}
