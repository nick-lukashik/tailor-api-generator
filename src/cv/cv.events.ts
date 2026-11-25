import { z } from 'zod'
import { defineEvent } from '../common/messaging/event.js'
import { GENERATOR_PRODUCER } from '../match/match.events.js'

/** Public contract: a CV version of an application is ready; the file is asked from this service. */
export const cvReadyV1 = defineEvent(
    'generator.cv.ready.v1',
    GENERATOR_PRODUCER,
    z.object({
        cvId: z.uuid(),
        userId: z.uuid(),
        applicationId: z.uuid(),
        vacancyId: z.uuid(),
        version: z.number().int(),
        matchId: z.uuid(),
        profileVersion: z.number().int(),
        vacancyVersion: z.number().int(),
        title: z.string(),
        fileName: z.string(),
        pages: z.number().int(),
        /** The AI-only parts are in (D-137). */
        withAiOnly: z.boolean(),
        finishedAt: z.iso.datetime(),
    }),
)

/** Public contract: a CV version failed for good; `failureCode` says why (`cv_does_not_fit`, `llm_timeout`, …). */
export const cvFailedV1 = defineEvent(
    'generator.cv.failed.v1',
    GENERATOR_PRODUCER,
    z.object({
        cvId: z.uuid(),
        userId: z.uuid(),
        applicationId: z.uuid(),
        vacancyId: z.uuid(),
        version: z.number().int(),
        failureCode: z.string(),
        finishedAt: z.iso.datetime(),
    }),
)
