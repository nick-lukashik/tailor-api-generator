import { z } from 'zod'

/**
 * `generator.cv-for-application`: the first CV of an application, sent by
 * the match job when the match succeeds (`CV_ON_APPLICATION_MATCH`). Kept
 * apart from the CV module so the match module needs no import of it.
 */
export const CV_FOR_APPLICATION_QUEUE = 'generator.cv-for-application'

export const cvForApplicationPayloadSchema = z.object({
    userId: z.uuid(),
    applicationId: z.uuid(),
    vacancyId: z.uuid(),
    matchId: z.uuid(),
})
export type CvForApplicationPayload = z.output<typeof cvForApplicationPayloadSchema>
