import { z } from 'zod'
import { fits, groups, matchResultSchema } from './match-format.js'

export const matchStatuses = [
    'queued',
    'running',
    'succeeded',
    'failed',
] as const

export const requestMatchSchema = z
    .strictObject({
        vacancyId: z.uuid(),
        /** The application of tailor-api-tracker the match is for, if any: its event names it. */
        applicationId: z.uuid().nullable().default(null),
        /** `true`: a new model call even when a match of the same versions exists (a re-run). */
        force: z.boolean().default(false),
    })
    .meta({
        id: 'RequestMatch',
    })
export type RequestMatch = z.output<typeof requestMatchSchema>

export const matchSchema = z
    .object({
        id: z.uuid(),
        vacancyId: z.uuid(),
        applicationId: z.uuid().nullable(),
        status: z.enum(matchStatuses),
        /** Why it failed: `llm_timeout`, `llm_incomplete`, `profile_not_found`, `vacancy_not_found`, … */
        failureCode: z.string().nullable(),
        versions: z.object({
            prompt: z.int(),
            format: z.int(),
            model: z.string(),
            /** Known once the match read them. */
            profile: z.int().nullable(),
            vacancy: z.int().nullable(),
            /** The prompt and format of the vacancy version's parse; null until read. */
            vacancyParse: z
                .object({
                    prompt: z.int(),
                    format: z.int(),
                })
                .nullable(),
        }),
        /** Built by older rules (D-175): its prompt or format, or its vacancy's parse, is older than current. Nothing rebuilds by itself. */
        stale: z.boolean(),
        group: z.enum(groups).nullable(),
        fit: z.enum(fits).nullable(),
        score: z.number().nullable(),
        baseCvCoversMusts: z.boolean().nullable(),
        /** The whole match; null until it succeeded. */
        result: matchResultSchema.nullable(),
        /** The match whose model answer this one took (same versions), if any. */
        reusedFrom: z.uuid().nullable(),
        origin: z.string(),
        createdAt: z.iso.datetime(),
        finishedAt: z.iso.datetime().nullable(),
    })
    .meta({
        id: 'Match',
    })
export type Match = z.output<typeof matchSchema>

export const matchListQuerySchema = z.object({
    vacancyId: z.uuid().optional(),
    applicationId: z.uuid().optional(),
    status: z.enum(matchStatuses).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
})
export type MatchListQuery = z.output<typeof matchListQuerySchema>

export const matchListSchema = z
    .object({
        /** Newest first. */
        items: z.array(matchSchema),
    })
    .meta({
        id: 'MatchList',
    })
