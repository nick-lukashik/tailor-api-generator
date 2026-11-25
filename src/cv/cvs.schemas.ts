import { z } from 'zod'
import { cvInputsSchema, cvReportSchema } from './cv-inputs.js'

export const cvStatuses = [
    'queued',
    'composing',
    'checking',
    'rendering',
    'ready',
    'failed',
] as const

export const requestCvSchema = z
    .strictObject({
        /** The application of tailor-api-tracker the CV is for: the public link and the versions belong to it. */
        applicationId: z.uuid(),
        vacancyId: z.uuid(),
        /** The match to follow; by default the newest one of the vacancy that succeeded. */
        matchId: z.uuid().nullable().default(null),
    })
    .meta({
        id: 'RequestCv',
    })
export type RequestCv = z.output<typeof requestCvSchema>

export const cvSchema = z
    .object({
        id: z.uuid(),
        applicationId: z.uuid(),
        vacancyId: z.uuid(),
        /** 1, 2, … per application. */
        version: z.int(),
        status: z.enum(cvStatuses),
        /** Why it failed: `match_not_ready`, `cv_does_not_fit`, `tex_unprocessable`, `llm_timeout`, … */
        failureCode: z.string().nullable(),
        matchId: z.uuid(),
        versions: z.object({
            prompt: z.int(),
            model: z.string(),
            /** Known once the job read them. */
            profile: z.int().nullable(),
            vacancy: z.int().nullable(),
        }),
        /** The CV's title: its headline and its file name. Known once the job planned it. */
        title: z.string().nullable(),
        /** The AI-only parts are in (D-137, D-143). */
        withAiOnly: z.boolean().nullable(),
        /** What code decided before the model call; null until planned. */
        inputs: cvInputsSchema.nullable(),
        /** The bullet check (D-153) and the fit (D-149); null until checked. */
        report: cvReportSchema.nullable(),
        pages: z.int().nullable(),
        file: z
            .object({
                /** `First-Last-Role-CV.pdf`. */
                name: z.string(),
                size: z.int(),
                /** The link for an employer: `<CV_PUBLIC_URL>/<application id>/<file name>`; it always serves the newest ready version. */
                publicUrl: z.url(),
            })
            .nullable(),
        origin: z.string(),
        createdAt: z.iso.datetime(),
        finishedAt: z.iso.datetime().nullable(),
    })
    .meta({
        id: 'Cv',
    })
export type Cv = z.output<typeof cvSchema>

export const cvListQuerySchema = z.object({
    applicationId: z.uuid().optional(),
    vacancyId: z.uuid().optional(),
    status: z.enum(cvStatuses).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
})
export type CvListQuery = z.output<typeof cvListQuerySchema>

export const cvListSchema = z
    .object({
        /** Newest first. */
        items: z.array(cvSchema),
    })
    .meta({
        id: 'CvList',
    })

export const latestCvQuerySchema = z.object({
    applicationId: z.uuid(),
})
