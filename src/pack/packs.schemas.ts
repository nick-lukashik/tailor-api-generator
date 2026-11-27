import { z } from 'zod'
import { packContentSchema, textKinds } from './pack-format.js'

export const packStatuses = [
    'queued',
    'writing',
    'checking',
    'ready',
    'failed',
] as const

export const requestPackSchema = z
    .strictObject({
        applicationId: z.uuid(),
        vacancyId: z.uuid(),
    })
    .meta({
        id: 'RequestPack',
    })
export type RequestPack = z.output<typeof requestPackSchema>

export const packCheckRecordSchema = z.object({
    rounds: z.int(),
    checked: z.int(),
    flagged: z.array(
        z.object({
            target: z.string(),
            problems: z.array(z.string()),
            outcome: z.enum([
                'rewritten',
                'kept_with_warning',
                'emptied',
            ]),
        }),
    ),
})

export const packSchema = z
    .object({
        id: z.uuid(),
        applicationId: z.uuid(),
        vacancyId: z.uuid(),
        version: z.int(),
        status: z.enum(packStatuses),
        /** `vacancy_not_found`, `llm_timeout`, … */
        failureCode: z.string().nullable(),
        matchId: z.uuid().nullable(),
        cvId: z.uuid().nullable(),
        versions: z.object({
            prompt: z.int(),
            model: z.string(),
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
        /** The texts and the form answers with the person's edits in (`edited`); null until ready. */
        content: packContentSchema.nullable(),
        /** The claim check of the texts and answers (as D-153 for the CV). */
        check: packCheckRecordSchema.nullable(),
        origin: z.string(),
        createdAt: z.iso.datetime(),
        finishedAt: z.iso.datetime().nullable(),
        editedAt: z.iso.datetime().nullable(),
    })
    .meta({
        id: 'Pack',
    })
export type Pack = z.output<typeof packSchema>

export const packListSchema = z
    .object({
        items: z.array(packSchema),
    })
    .meta({
        id: 'PackList',
    })

export const packListQuerySchema = z.object({
    applicationId: z.uuid().optional(),
    status: z.enum(packStatuses).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
})
export type PackListQuery = z.output<typeof packListQuerySchema>

export const latestPackQuerySchema = z.object({
    applicationId: z.uuid(),
})

/** One edit: a text by its kind, or the answer to a form field by its key. Empty text: back to what was made. */
export const editPackSchema = z
    .union([
        z.strictObject({
            kind: z.enum(textKinds),
            text: z.string().max(20_000),
        }),
        z.strictObject({
            kind: z.literal('answer'),
            key: z.string().min(1).max(300),
            text: z.string().max(20_000),
        }),
    ])
    .meta({
        id: 'EditPack',
    })
export type EditPack = z.output<typeof editPackSchema>
