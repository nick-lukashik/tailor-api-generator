import { sql } from 'drizzle-orm'
import { boolean, index, integer, jsonb, pgTable, real, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core'
import type { CompositionAnswer } from '../cv/cv-generation.schemas.js'
import type { CvInputs, CvReport } from '../cv/cv-inputs.js'
import type { MatchResult, ModelMatch } from '../match/match-format.js'
import type { PackAnswer, PackContent } from '../pack/pack-format.js'
import type { PackCheckRecord } from '../pack/pack-texts.js'
import type { CvDocument } from '../tex/cv-document.js'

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
        /** The prompt and format of the vacancy version's parse (D-175: older than the parser's current is stale). */
        vacancyPromptVersion: integer('vacancy_prompt_version'),
        vacancyFormatVersion: integer('vacancy_format_version'),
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

/**
 * One version of a person's tailored CV for an application: 1, 2, … per
 * application, each made once by the `generator.cv` job and never changed
 * after. It keeps what it was made from (the match, the profile and vacancy
 * versions, the prompt and the model, the plan the model saw and its answer)
 * and what came out (the document, the file). The public link
 * `cv.<domain>/<application id>/<file name>` serves the newest `ready` one.
 */
export const cvs = pgTable(
    'cvs',
    {
        id: uuid('id').primaryKey(),
        userId: uuid('user_id').notNull(),
        applicationId: uuid('application_id').notNull(),
        vacancyId: uuid('vacancy_id').notNull(),
        version: integer('version').notNull(),
        /** `queued`, `composing` (the model call), `checking` (the bullet check), `rendering` (fit, PDF, upload), `ready`, `failed`. */
        status: text('status').notNull(),
        failureCode: text('failure_code'),
        /** The match whose requirements and cases it follows. */
        matchId: uuid('match_id').notNull(),
        /** Known once the job read them. */
        vacancyVersion: integer('vacancy_version'),
        /** The prompt and format of the vacancy version's parse (D-175: older than the parser's current is stale). */
        vacancyPromptVersion: integer('vacancy_prompt_version'),
        vacancyFormatVersion: integer('vacancy_format_version'),
        profileVersion: integer('profile_version'),
        promptVersion: integer('prompt_version').notNull(),
        model: text('model').notNull(),
        effort: text('effort').notNull(),
        /** The gateway's job of the model call, so a restart picks up the same call. */
        llmJobId: text('llm_job_id'),
        /** What code decided before the call (title, rows, the cases offered). */
        inputs: jsonb('inputs').$type<CvInputs>(),
        /** The model's answer as it came. */
        answer: jsonb('answer').$type<CompositionAnswer>(),
        /** The gateway's job of the current bullet-check call (D-153). */
        checkJobId: text('check_job_id'),
        /** The bullet check and the fit: what was flagged and what became of it, spare bullets added, builds. */
        report: jsonb('report').$type<CvReport>(),
        /** The document the PDF was built from. */
        document: jsonb('document').$type<CvDocument>(),
        /** The CV's title: its headline and its file name. */
        title: text('title'),
        /** `<prefix>cv/<application id>/<cv id>.pdf`; `First-Last-Role-CV.pdf`. Null until ready. */
        fileKey: text('file_key'),
        fileName: text('file_name'),
        fileSize: integer('file_size'),
        pages: integer('pages'),
        /** tailor-api-tex builds the fit took. */
        builds: integer('builds'),
        /** `person` (a request), `regenerate` (a new version asked for). */
        origin: text('origin').notNull(),
        promptTokens: integer('prompt_tokens'),
        completionTokens: integer('completion_tokens'),
        createdAt: at('created_at').notNull().defaultNow(),
        startedAt: at('started_at'),
        finishedAt: at('finished_at'),
    },
    t => [
        unique('cvs_application_version_key').on(t.applicationId, t.version),
        index('cvs_user_application_idx').on(t.userId, t.applicationId, t.id.desc()),
        index('cvs_application_ready_idx').on(t.applicationId, t.id.desc()).where(sql`${t.status} = 'ready'`),
    ],
)

/** What the person changed in a pack after it was made: texts by kind, form answers by key. */
export type PackEdits = {
    texts: Partial<Record<string, string>>
    answers: Record<string, string>
}

/**
 * One version of the pack of an application (step 1.5): the answers to the
 * apply form and the texts, made once by the `generator.pack` job. The model's
 * answer, the claim check and what code made of them are kept; the person's
 * edits sit beside (`edits`), so the version itself stays as it was made.
 */
export const packs = pgTable(
    'packs',
    {
        id: uuid('id').primaryKey(),
        userId: uuid('user_id').notNull(),
        applicationId: uuid('application_id').notNull(),
        vacancyId: uuid('vacancy_id').notNull(),
        version: integer('version').notNull(),
        /** `queued`, `writing`, `checking`, `ready`, `failed`. */
        status: text('status').notNull(),
        failureCode: text('failure_code'),
        /** The newest succeeded match and the newest ready CV when the job ran; null when there was none. */
        matchId: uuid('match_id'),
        cvId: uuid('cv_id'),
        vacancyVersion: integer('vacancy_version'),
        /** The prompt and format of the vacancy version's parse (D-175: older than the parser's current is stale). */
        vacancyPromptVersion: integer('vacancy_prompt_version'),
        vacancyFormatVersion: integer('vacancy_format_version'),
        profileVersion: integer('profile_version'),
        promptVersion: integer('prompt_version').notNull(),
        model: text('model').notNull(),
        effort: text('effort').notNull(),
        llmJobId: text('llm_job_id'),
        checkJobId: text('check_job_id'),
        language: text('language'),
        /** The model's answer as it came. */
        answer: jsonb('answer').$type<PackAnswer>(),
        /** The claim check: rounds, what was flagged and what became of it, the answers. */
        check: jsonb('check').$type<PackCheckRecord>(),
        /** The pack as made. */
        content: jsonb('content').$type<PackContent>(),
        edits: jsonb('edits').$type<PackEdits>(),
        editedAt: at('edited_at'),
        origin: text('origin').notNull(),
        promptTokens: integer('prompt_tokens'),
        completionTokens: integer('completion_tokens'),
        createdAt: at('created_at').notNull().defaultNow(),
        startedAt: at('started_at'),
        finishedAt: at('finished_at'),
    },
    t => [
        unique('packs_application_version_key').on(t.applicationId, t.version),
        index('packs_user_application_idx').on(t.userId, t.applicationId, t.id.desc()),
    ],
)
