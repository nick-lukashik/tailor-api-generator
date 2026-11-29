import { Inject, Injectable } from '@nestjs/common'
import type { ConfigType } from '@nestjs/config'
import { z } from 'zod'
import { profileConfig } from '../config/config.js'
import type { CvInput } from '../contracts/upstream.js'
import { internalGet, ping, UpstreamError } from './internal-client.js'

/**
 * The fields of the CV input this service's own logic relies on, checked at
 * run time (ids that cross-reference, the version, the base CV's shape); the
 * rest is typed by tailor-api-profile's contract (`contracts/profile.openapi.json`).
 */
const cvInputFieldsSchema = z.looseObject({
    profileVersion: z.number().int(),
    employments: z.array(
        z.looseObject({
            id: z.string(),
        }),
    ),
    cases: z.array(
        z.looseObject({
            id: z.string(),
            employmentId: z.string(),
            active: z.boolean(),
            technologies: z.array(z.string()),
        }),
    ),
    skills: z.array(
        z.looseObject({
            label: z.string(),
            items: z.array(z.looseObject({})),
        }),
    ),
    baseCv: z.looseObject({
        employments: z.array(
            z.looseObject({
                employmentId: z.string(),
                cases: z.array(
                    z.looseObject({
                        id: z.string(),
                    }),
                ),
            }),
        ),
        skillRows: z.array(z.looseObject({})),
    }),
    cvRules: z.looseObject({}),
    settings: z.looseObject({
        maxPages: z.number().int(),
    }),
})

export type Profile = {
    version: number
    document: CvInput
}

/** What the base CV prints, for matching: its cases and its rows (D-146, D-162). */
export type BaseCv = {
    caseIds: string[]
    skillRows: {
        label: string
        items: string[]
    }[]
}

export const baseCvOf = (input: CvInput): BaseCv => ({
    caseIds: input.baseCv.employments.flatMap(employment => employment.cases.map(item => item.id)),
    skillRows: input.baseCv.skillRows,
})

/** Profiles are owned by tailor-api-profile: this service reads only its CV input, with its service token. */
@Injectable()
export class ProfileClient {
    constructor(@Inject(profileConfig.KEY) private readonly config: ConfigType<typeof profileConfig>) {}

    /** `GET /api/v1/internal/profiles/:userId/cv-input`: everything matching, the CV and the materials read. */
    async cvInput(userId: string, signal?: AbortSignal): Promise<Profile> {
        const body = await internalGet(
            'profile',
            this.config,
            `/profiles/${encodeURIComponent(userId)}/cv-input`,
            signal,
        )
        if (!cvInputFieldsSchema.safeParse(body).success) throw new UpstreamError('profile_bad_response', false)
        const document = body as CvInput
        return {
            version: document.profileVersion,
            document,
        }
    }

    ping(): Promise<void> {
        return ping(this.config.url)
    }
}
