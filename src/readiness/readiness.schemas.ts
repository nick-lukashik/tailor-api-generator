import { z } from 'zod'

/** `ready`: built; `running`: under way; `none`: never asked for; `failed`: the newest one failed. */
export const readinessStates = [
    'ready',
    'running',
    'none',
    'failed',
] as const
export type ReadinessState = (typeof readinessStates)[number]

export const readinessQuerySchema = z
    .strictObject({
        userId: z.uuid(),
        applicationIds: z.array(z.uuid()).min(1).max(200),
    })
    .meta({
        id: 'ReadinessQuery',
    })
export type ReadinessQuery = z.output<typeof readinessQuerySchema>

const state = z.enum(readinessStates)

/** What is built for each application and what of it is by older rules (D-159, D-175). */
export const readinessSchema = z
    .object({
        items: z.array(
            z.object({
                applicationId: z.uuid(),
                /** The newest match of the application. */
                match: state,
                /** The newest CV version. */
                cv: state,
                /** The apply-form answers of the newest materials. */
                answers: state,
                /** The cover letter and the messages of the newest materials. */
                letters: state,
                /** Built by older rules: the vacancy's parse is stale or a newer parse exists; each part by its versions. */
                stale: z.object({
                    vacancy: z.boolean(),
                    match: z.boolean(),
                    cv: z.boolean(),
                    materials: z.boolean(),
                }),
            }),
        ),
    })
    .meta({
        id: 'Readiness',
    })
export type Readiness = z.output<typeof readinessSchema>
