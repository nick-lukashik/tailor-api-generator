import { Inject, Injectable, Logger } from '@nestjs/common'
import type { ConfigType } from '@nestjs/config'
import { z } from 'zod'
import { parserConfig } from '../config/config.js'
import type { SkillFamilies } from '../contracts/upstream.js'
import type { ParserVersions } from '../versions/stale.js'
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

/** The fields of `GET /api/v1/internal/versions` this service reads. */
const versionsSchema = z.looseObject({
    promptVersion: z.number().int(),
    formatVersion: z.number().int(),
})
/** The parser's versions change with its release: asked again after this. */
const VERSIONS_CACHE_MS = 60_000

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
    private versionsCache?: {
        at: number
        versions: ParserVersions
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

    /**
     * The parser's current versions (D-175), kept a minute; while the parser
     * does not answer, the last ones; without any, undefined: nothing is
     * called stale for its vacancy's parse versions then.
     */
    async versions(signal?: AbortSignal): Promise<ParserVersions | undefined> {
        if (this.versionsCache && Date.now() - this.versionsCache.at < VERSIONS_CACHE_MS)
            return this.versionsCache.versions
        try {
            const body = await internalGet('parser', this.config, '/versions', signal)
            if (!versionsSchema.safeParse(body).success) throw new UpstreamError('parser_bad_response', false)
            this.versionsCache = {
                at: Date.now(),
                versions: body as ParserVersions,
            }
        } catch (error) {
            this.logger.warn(
                {
                    code: error instanceof UpstreamError ? error.code : 'unknown',
                },
                'Parser versions unavailable: the last known ones stand',
            )
        }
        return this.versionsCache?.versions
    }

    ping(): Promise<void> {
        return ping(this.config.url)
    }
}
