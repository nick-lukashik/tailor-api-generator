import { z } from 'zod'
import { defineEvent } from '../common/messaging/event.js'
import { fits, groups } from './match-format.js'

/** The producer name of this service's events: exchange `tailor-generator.events`. */
export const GENERATOR_PRODUCER = 'tailor-generator'
/** tailor-api-tracker: the person's applications. */
export const TRACKER_PRODUCER = 'tailor-tracker'

/** The contract of tailor-api-tracker: a person has a new application with a vacancy of the base. */
export const applicationCreatedV1 = defineEvent(
    'tracker.application.created.v1',
    TRACKER_PRODUCER,
    z.looseObject({
        applicationId: z.uuid(),
        userId: z.uuid(),
        vacancyId: z.uuid(),
        origin: z.string(),
    }),
)

/**
 * Public contract: a match of a person and a vacancy is ready. The summary a
 * list needs; the whole match is asked from this service.
 */
export const matchReadyV1 = defineEvent(
    'generator.match.ready.v1',
    GENERATOR_PRODUCER,
    z.object({
        matchId: z.uuid(),
        userId: z.uuid(),
        vacancyId: z.uuid(),
        vacancyVersion: z.number().int(),
        applicationId: z.uuid().nullable(),
        profileVersion: z.number().int(),
        group: z.enum(groups),
        fit: z.enum(fits),
        score: z.number(),
        baseCvCoversMusts: z.boolean(),
        missingSkills: z.array(z.string()),
        /** The kinds of the red flags (`office`, `salary`, …). */
        redFlags: z.array(z.string()),
        finishedAt: z.iso.datetime(),
    }),
)
