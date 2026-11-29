import { z } from 'zod'
import { defineEvent } from '../common/messaging/event.js'
import { GENERATOR_PRODUCER } from '../match/match.events.js'

/** Public contract: the pack of an application is ready; its texts are asked from this service. */
export const packReadyV1 = defineEvent(
    'generator.pack.ready.v1',
    GENERATOR_PRODUCER,
    z.object({
        packId: z.uuid(),
        userId: z.uuid(),
        applicationId: z.uuid(),
        vacancyId: z.uuid(),
        version: z.number().int(),
        cvId: z.uuid().nullable(),
        language: z.string(),
        /** Form answers the person still has to fill (facts the profile lacks, emptied answers). */
        missingAnswers: z.number().int(),
        finishedAt: z.iso.datetime(),
    }),
)

/** Public contract: the pack of an application failed for good. */
export const packFailedV1 = defineEvent(
    'generator.pack.failed.v1',
    GENERATOR_PRODUCER,
    z.object({
        packId: z.uuid(),
        userId: z.uuid(),
        applicationId: z.uuid(),
        vacancyId: z.uuid(),
        version: z.number().int(),
        failureCode: z.string(),
        finishedAt: z.iso.datetime(),
    }),
)
