import { z } from 'zod'

/** What code decided for a CV version before its model call, stored with it (`cvs.inputs`). */
export const cvInputsSchema = z
    .object({
        matchId: z.uuid(),
        /** The profile version the match was made from; the CV's own is `versions.profile`. */
        matchProfileVersion: z.int().nullable(),
        /** A talent pool or an open application: the base CV as is, no model call. */
        general: z.boolean(),
        /** The base CV's title the model starts from; the CV's own is `title` of the version. */
        title: z.string(),
        /** The person's rule: write cases beyond the targets to fill the last page (`cvRules.fillPages`). */
        fillPages: z.boolean(),
        /** The role is about AI (D-115): the title and the emphasis. */
        aiRole: z.boolean(),
        /** Per employment: how many bullets and spares, the code's pick and every case offered to the model, ranked. */
        employments: z.array(
            z.object({
                employmentId: z.string(),
                target: z.int(),
                /** Cases written beyond the target to fill the page; the fit drops them first. */
                fill: z.int(),
                min: z.int(),
                suggested: z.array(z.string()),
                offered: z.array(z.string()),
            }),
        ),
        /** The vacancy's skills as the CV prints them, every one (D-118, D-135, D-136), in the posting's spelling (D-140). */
        vacancySkills: z.array(
            z.object({
                name: z.string(),
                required: z.boolean(),
                row: z.string().optional(),
                kind: z
                    .enum([
                        'technology',
                        'keyword',
                    ])
                    .optional(),
            }),
        ),
        /** D-164: the vacancy's technology the CV writes in a case's bullets for the person's of the same family. */
        substitutions: z
            .array(
                z.object({
                    caseId: z.string(),
                    from: z.string(),
                    to: z.string(),
                    family: z.string(),
                }),
            )
            .default([]),
    })
    .meta({
        id: 'CvInputs',
    })
export type CvInputs = z.output<typeof cvInputsSchema>

/** What happened after the composition (D-153) and in the fit, stored with the CV version (`cvs.report`). */
export const cvReportSchema = z
    .object({
        check: z.object({
            /** Check calls made: 0 (a general CV), 1, or 2 when a rewrite was checked again. */
            rounds: z.int(),
            checked: z.int(),
            flagged: z.array(
                z.object({
                    caseId: z.string(),
                    problems: z.array(z.string()),
                    /** `rewritten`: the rewrite held; `case_text`: the case's own text is printed. */
                    outcome: z.enum([
                        'rewritten',
                        'case_text',
                    ]),
                }),
            ),
            /** Answers of the check calls as they came, one per round. */
            answers: z.array(z.unknown()),
        }),
        fit: z
            .object({
                builds: z.int(),
                nearMiss: z.boolean(),
                /** Bullets written to fill the page, and those the fit dropped to stay within the pages. */
                fillOffered: z.int(),
                fillDropped: z.array(z.string()),
                /** Fill of the last page, 0 to 1. */
                lastPageFill: z.number(),
            })
            .nullable(),
        /** D-164: per pair, `model` (the bullet named the vacancy's term), `code` (code wrote it in), `absent`. */
        substitutions: z
            .array(
                z.object({
                    caseId: z.string(),
                    from: z.string(),
                    to: z.string(),
                    family: z.string(),
                    outcome: z.enum([
                        'model',
                        'code',
                        'absent',
                    ]),
                }),
            )
            .default([]),
    })
    .meta({
        id: 'CvReport',
    })
export type CvReport = z.output<typeof cvReportSchema>
