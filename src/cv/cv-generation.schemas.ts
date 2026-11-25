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

/**
 * The one model call of a tailored CV: the chosen cases rewritten and the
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
            bullets: z.array(
                z.strictObject({
                    caseId: z.string(),
                    full: z.string(),
                    compact: z.string(),
                    minimal: z.string(),
                }),
            ),
        }),
    ),
})
export type CompositionAnswer = z.output<typeof compositionAnswerSchema>
