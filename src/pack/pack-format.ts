import { z } from 'zod'
import { applyFieldTypes } from '../contracts/upstream.js'

/*
 * The pack of an application (step 1.5): the answers to the vacancy's apply
 * form, a cover letter, an e-mail, a Telegram message and a LinkedIn note,
 * on one screen. What the model returns is checked and finished by code
 * (`pack-texts.ts`); bump `PACK_PROMPT_VERSION` with a change of these.
 */

export const packLanguages = [
    'en',
    'ru',
] as const
export type PackLanguage = (typeof packLanguages)[number]

/** Where the CV link goes in a text; code writes the real one in. */
export const CV_LINK = '{cvUrl}'

/** The one writing call: every text and the answers to the questions code does not answer. */
export const packAnswerSchema = z.strictObject({
    coverLetter: z.string(),
    emailSubject: z.string(),
    emailBody: z.string(),
    telegram: z.string(),
    linkedin: z.string(),
    answers: z.array(
        z.strictObject({
            key: z.string(),
            answer: z.string(),
            /** The id of the answers-bank entry the answer reuses, if any. */
            bankAnswerId: z.string().nullable(),
        }),
    ),
})
export type PackAnswer = z.output<typeof packAnswerSchema>

export const textKinds = [
    'coverLetter',
    'emailSubject',
    'emailBody',
    'telegram',
    'linkedin',
] as const
export type TextKind = (typeof textKinds)[number]

/** The claim check of the pack (as D-153 for the CV): per text or answer, whether the CV and the profile support it. */
export const packCheckSchema = z.strictObject({
    items: z.array(
        z.strictObject({
            /** `coverLetter`, `emailBody`, `telegram`, `linkedin`, or `answer:<key>`. */
            target: z.string(),
            supported: z.boolean(),
            problems: z.array(z.string()),
            /** The text with only what is supported; null when supported. */
            rewrite: z.string().nullable(),
        }),
    ),
})
export type PackCheck = z.output<typeof packCheckSchema>

/**
 * Where an answer came from: `profile` (name, contacts, links), `facts`
 * (`applicationFacts`: salary, notice, visas, work format), `bank` (an
 * answer the person kept, as is), `generated` (the model, from the CV and the
 * profile), `missing` (a fact the profile does not have: the person fills it),
 * `file` (an upload: the CV).
 */
export const answerSources = [
    'profile',
    'facts',
    'bank',
    'generated',
    'missing',
    'file',
] as const
export type AnswerSource = (typeof answerSources)[number]

export const packFormAnswerSchema = z.object({
    key: z.string(),
    label: z.string(),
    type: z.enum(applyFieldTypes),
    required: z.boolean(),
    options: z.array(z.string()).optional(),
    answer: z.string(),
    source: z.enum(answerSources),
    /** The answers-bank entry it came from or reuses. */
    bankAnswerId: z.string().nullable(),
    /** The kind of question, when code recognised it (`motivation.company`, `salary`, …): the class a kept answer gets. */
    questionClass: z.string().nullable(),
    /** The person changed it after the pack was made. */
    edited: z.boolean(),
})
export type PackFormAnswer = z.output<typeof packFormAnswerSchema>

const textSchema = z.object({
    text: z.string(),
    edited: z.boolean(),
})

export const packContentSchema = z.object({
    language: z.enum(packLanguages),
    /** The public link of the CV the texts name; null when the application has no ready CV. */
    cvUrl: z.string().nullable(),
    texts: z.object({
        coverLetter: textSchema,
        emailSubject: textSchema,
        emailBody: textSchema,
        telegram: textSchema,
        linkedin: textSchema,
    }),
    /** Every field of the apply form, in its order; empty without a form. */
    answers: z.array(packFormAnswerSchema),
    /** What the claim check still flags after its rewrite: shown next to the text. */
    warnings: z.array(
        z.object({
            target: z.string(),
            problems: z.array(z.string()),
        }),
    ),
})
export type PackContent = z.output<typeof packContentSchema>
