import { z } from 'zod'

/** What code decided for a CV version before its model call, stored with it (`cvs.inputs`). */
export const cvInputsSchema = z
    .object({
        matchId: z.uuid(),
        /** The profile version the match was made from; the CV's own is `versions.profile`. */
        matchProfileVersion: z.int().nullable(),
        /** A talent pool or an open application: the master CV, no model call. */
        general: z.boolean(),
        title: z.string(),
        /** The role is about AI (D-115): the title and the emphasis. */
        aiRole: z.boolean(),
        /** The AI-only employment, skill rows and summary are in: the vacancy has AI requirements (D-137, D-143). */
        withAiOnly: z.boolean(),
        /** Per employment: how many bullets, the code's pick and every case offered to the model, ranked. */
        employments: z.array(
            z.object({
                employmentId: z.string(),
                target: z.int(),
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
    })
    .meta({
        id: 'CvInputs',
    })
export type CvInputs = z.output<typeof cvInputsSchema>
