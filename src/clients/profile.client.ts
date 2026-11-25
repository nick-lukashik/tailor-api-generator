import { Inject, Injectable } from '@nestjs/common'
import type { ConfigType } from '@nestjs/config'
import { z } from 'zod'
import { profileConfig } from '../config/config.js'
import { profileDocumentSchema as fullDocumentSchema } from '../profile/profile.schemas.js'
import { internalGet, ping, UpstreamError } from './internal-client.js'

const text = z.string()
const named = z.looseObject({
    name: text,
})

/**
 * The part of the profile document matching reads. Loose: the profile has
 * more, and its own schema is tailor-api-profile's.
 */
export const profileDocumentSchema = z.looseObject({
    career: z
        .looseObject({
            headline: text.optional(),
            careerStartYear: z.number().int().nullable().optional(),
        })
        .optional(),
    employments: z.array(
        z.looseObject({
            id: text,
            company: z.union([
                text,
                named,
            ]),
            title: text,
            start: text.nullable().optional(),
            end: text.nullable().optional(),
            aiOnly: z.boolean().optional(),
        }),
    ),
    cases: z.array(
        z.looseObject({
            id: text,
            employmentId: text,
            title: text,
            primaryTheme: text.optional(),
            technologies: z.array(text).default([]),
            capabilities: z
                .array(
                    z.union([
                        text,
                        named,
                    ]),
                )
                .default([]),
            keyClaims: z
                .array(
                    z.union([
                        text,
                        z.looseObject({
                            text,
                        }),
                    ]),
                )
                .default([]),
            metricClaims: z
                .array(
                    z.union([
                        text,
                        z.looseObject({
                            text,
                        }),
                    ]),
                )
                .default([]),
            active: z.boolean().default(true),
        }),
    ),
    skills: z
        .array(
            z.looseObject({
                label: text,
                aiOnly: z.boolean().optional(),
                items: z.array(
                    z.looseObject({
                        name: text,
                        aliases: z.array(text).default([]),
                    }),
                ),
            }),
        )
        .default([]),
    languages: z
        .array(
            z.looseObject({
                name: text.optional(),
                code: text.optional(),
                level: text.optional(),
            }),
        )
        .default([]),
    applicationFacts: z
        .looseObject({
            workFormats: z.array(text).default([]),
            relocation: z
                .looseObject({
                    willing: z.boolean().default(false),
                    destinations: z.array(text).default([]),
                })
                .optional(),
            salary: z
                .array(
                    z.looseObject({
                        amount: z.number(),
                        currency: text,
                        period: text,
                    }),
                )
                .default([]),
            workAuthorization: z
                .looseObject({
                    needsSponsorship: z.boolean().optional(),
                })
                .optional(),
        })
        .optional(),
})
export type ProfileDocument = z.output<typeof profileDocumentSchema>

const profileSchema = z.object({
    version: z.number().int(),
    document: profileDocumentSchema,
})
export type Profile = z.output<typeof profileSchema>

const fullProfileSchema = z.object({
    version: z.number().int(),
    document: fullDocumentSchema,
})
export type FullProfile = z.output<typeof fullProfileSchema>

/** `GET /api/v1/internal/profiles/:userId/base-cv`: what the base CV prints (D-137). */
const baseCvSchema = z.object({
    version: z.number().int(),
    withAiOnly: z.boolean(),
    employments: z.array(
        z.object({
            id: text,
            company: text,
            title: text,
            aiOnly: z.boolean(),
            caseIds: z.array(text),
        }),
    ),
    caseIds: z.array(text),
    skillRows: z.array(
        z.object({
            label: text,
            aiOnly: z.boolean(),
            items: z.array(text),
        }),
    ),
})
export type BaseCv = z.output<typeof baseCvSchema>

/** Profiles are owned by tailor-api-profile and asked from it with its service token. */
@Injectable()
export class ProfileClient {
    constructor(@Inject(profileConfig.KEY) private readonly config: ConfigType<typeof profileConfig>) {}

    async profile(userId: string, signal?: AbortSignal): Promise<Profile> {
        const body = await internalGet('profile', this.config, `/profiles/${encodeURIComponent(userId)}`, signal)
        const profile = profileSchema.safeParse(body)
        if (!profile.success) throw new UpstreamError('profile_bad_response', false)
        return profile.data
    }

    /** The current profile with its whole document, for the CV: parsed by its own schema (`profile.schemas.ts`). */
    async document(userId: string, signal?: AbortSignal): Promise<FullProfile> {
        const body = await internalGet('profile', this.config, `/profiles/${encodeURIComponent(userId)}`, signal)
        const profile = fullProfileSchema.safeParse(body)
        if (!profile.success) throw new UpstreamError('profile_bad_response', false)
        return profile.data
    }

    async baseCv(userId: string, withAiOnly: boolean, signal?: AbortSignal): Promise<BaseCv> {
        const body = await internalGet(
            'profile',
            this.config,
            `/profiles/${encodeURIComponent(userId)}/base-cv?withAiOnly=${withAiOnly}`,
            signal,
        )
        const cv = baseCvSchema.safeParse(body)
        if (!cv.success) throw new UpstreamError('profile_bad_response', false)
        return cv.data
    }

    ping(): Promise<void> {
        return ping(this.config.url)
    }
}
