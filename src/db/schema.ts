import { sql } from 'drizzle-orm'
import { boolean, index, integer, jsonb, pgTable, real, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import type { MatchResult, ModelMatch } from '../match/match-format.js'

// Platform tables every service with events carries: outbox and inbox.
export { inbox, outbox } from '../common/messaging/outbox.schema.js'

/** Millisecond precision, so an ISO string from JSON round-trips exactly. */
const at = (name: string) =>
    timestamp(name, {
        withTimezone: true,
        precision: 3,
    })

/**
 * One match of a person's profile version and a vacancy version, never
 * rewritten once finished. Its versions (prompt, format, model, profile,
 * vacancy) say exactly what it was made from; a match of the same versions is
 * taken as is instead of a second model call.
 */
export const matchRuns = pgTable(
    'match_runs',
    {
        id: uuid('id').primaryKey(),
        userId: uuid('user_id').notNull(),
        vacancyId: uuid('vacancy_id').notNull(),
        /** The application of tailor-api-tracker it was made for, if any. */
        applicationId: uuid('application_id'),
        /** `queued`, `running`, `succeeded`, `failed`. */
        status: text('status').notNull(),
        failureCode: text('failure_code'),
        /** Known once the job read them. */
        vacancyVersion: integer('vacancy_version'),
        profileVersion: integer('profile_version'),
        promptVersion: integer('prompt_version').notNull(),
        formatVersion: integer('format_version').notNull(),
        model: text('model').notNull(),
        effort: text('effort').notNull(),
        /** The gateway's job of the model call, so a restart picks up the same call. */
        llmJobId: text('llm_job_id'),
        /** The model's answer as it came. */
        answer: jsonb('answer').$type<ModelMatch>(),
        /** What code made of it. */
        result: jsonb('result').$type<MatchResult>(),
        group: text('group'),
        fit: text('fit'),
        score: real('score'),
        baseCvCoversMusts: boolean('base_cv_covers_musts'),
        reusedFrom: uuid('reused_from'),
        /** Whether an earlier match of the same versions may be taken instead of a model call (false for a re-run). */
        allowReuse: boolean('allow_reuse').notNull(),
        /** `person` (a request), `application` (the tracker's event). */
        origin: text('origin').notNull(),
        promptTokens: integer('prompt_tokens'),
        completionTokens: integer('completion_tokens'),
        createdAt: at('created_at').notNull().defaultNow(),
        startedAt: at('started_at'),
        finishedAt: at('finished_at'),
    },
    t => [
        index('match_runs_user_vacancy_idx').on(t.userId, t.vacancyId, t.id.desc()),
        index('match_runs_active_idx').on(t.userId, t.vacancyId).where(sql`${t.status} in ('queued', 'running')`),
    ],
)
