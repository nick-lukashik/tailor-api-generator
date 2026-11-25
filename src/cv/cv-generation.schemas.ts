import { z } from 'zod'

/*
 * What the models return for a CV (sent to the gateway as JSON Schema: every
 * key required, no length limits, so the answer has one shape; the code
 * grounds and clips it afterwards). Change them with the prompts in
 * `cv.prompts.ts` and bump `CV_PROMPT_VERSION`.
 */

export const requirementImportances = [
    'must',
    'responsibility',
    'preferred',
] as const
export type RequirementImportance = (typeof requirementImportances)[number]

export const vacancyKinds = [
    'general',
    'specific',
] as const
export type VacancyKind = (typeof vacancyKinds)[number]

const bulletSchema = z.strictObject({
    caseId: z.string(),
    full: z.string(),
    compact: z.string(),
    minimal: z.string(),
})

/**
 * The composition call of a tailored CV: the chosen cases rewritten, a few
 * spare ones (`extras`, printed only while the page has room, D-149) and the
 * summary adapted. Title and skill rows are the code's (`title.ts`,
 * `skills.ts`), requirements and their cases the match's.
 */
export const compositionAnswerSchema = z.strictObject({
    summary: z.array(
        z.strictObject({
            id: z.string(),
            full: z.string(),
            compact: z.string(),
        }),
    ),
    employments: z.array(
        z.strictObject({
            employmentId: z.string(),
            bullets: z.array(bulletSchema),
        }),
    ),
    extras: z.array(bulletSchema),
})
export type CompositionAnswer = z.output<typeof compositionAnswerSchema>

/**
 * The check of the bullets (D-153): per bullet, whether its case and the
 * profile support every claim (figures, technologies, scope); a flagged one
 * comes with a rewrite that keeps only what is supported.
 */
export const bulletCheckSchema = z.strictObject({
    bullets: z.array(
        z.strictObject({
            caseId: z.string(),
            supported: z.boolean(),
            /** What the case does not support, one short line each. */
            problems: z.array(z.string()),
            /** A rewrite of a flagged bullet; null when supported. */
            rewrite: z
                .strictObject({
                    full: z.string(),
                    compact: z.string(),
                    minimal: z.string(),
                })
                .nullable(),
        }),
    ),
})
export type BulletCheck = z.output<typeof bulletCheckSchema>
