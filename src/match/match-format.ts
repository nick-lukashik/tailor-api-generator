import { z } from 'zod'

/**
 * The match of one profile version and one vacancy version: what the model
 * says (`modelMatchSchema`) and what code makes of it (`matchResultSchema`).
 */
export const MATCH_FORMAT_VERSION = 5

/*
 * Version 2: a must requirement that is only partly shown counts as covered by
 * the base CV when the base CV names every technology it asks for; technologies
 * the profile names imply a few others (TypeScript is JavaScript, PostgreSQL is
 * SQL). Version 1 needed a printed case that closes every must.
 * Version 3 (D-145, D-146, D-147): alternatives (`oneOf`) are one group, a must
 * is covered when a printed case closes it or the base CV names every
 * technology it asks for, and a `check` flag never stops group A.
 * Version 4 (D-161): one base CV for every vacancy, no AI-only parts.
 * Version 5 (D-164): a technology of the same family stands for the asked one in skills, in the base CV and for a
 * requirement the model left missing (then partial, with the cases that show it).
 */

export const coverages = [
    /** One or more cases show it done. */
    'closed',
    /** Cases show something near it, or a part of it. */
    'partial',
    /** Nothing in the profile shows it. */
    'missing',
] as const
export type Coverage = (typeof coverages)[number]

export const groups = [
    'A',
    'B',
    'C',
    'D',
] as const
export type Group = (typeof groups)[number]

export const fits = [
    'strong',
    'partial',
    'weak',
] as const
export type Fit = (typeof fits)[number]

export const redFlagKinds = [
    /** Office or hybrid work the person does not do, without relocation they would take. */
    'office',
    /** A place, citizenship, visa or time zone the person does not meet. */
    'location',
    /** Pay below the person's minimum. */
    'salary',
    /** Another profession, or a level far from the person's. */
    'profession',
    /** Something to check before applying (work mode not stated, unclear whether they hire from the person's country); never rules a posting out (D-147). */
    'check',
    /** A language the person does not speak at the level asked. */
    'language',
    'other',
] as const
export type RedFlagKind = (typeof redFlagKinds)[number]

const reason = z.string().max(600)

export const modelMatchSchema = z.strictObject({
    requirements: z.array(
        z.strictObject({
            /** The requirement's id in the vacancy (R1, R2, …). */
            id: z.string().max(20),
            coverage: z.enum(coverages),
            /** Ids of every case that shows it (D-146); empty for missing. */
            caseIds: z.array(z.string().max(80)).max(16),
            why: reason,
        }),
    ),
    redFlags: z.array(
        z.strictObject({
            kind: z.enum(redFlagKinds),
            text: reason,
            /** The words of the posting it comes from, if any. */
            quote: z.string().max(300).nullable(),
        }),
    ),
    /** The model's own group by the owner's rules, and why. */
    group: z.enum(groups),
    groupReason: reason,
    summary: z.string().max(1_200),
})
export type ModelMatch = z.output<typeof modelMatchSchema>

export const requirementMatchSchema = z.object({
    id: z.string(),
    text: z.string(),
    importance: z.string(),
    coverage: z.enum(coverages),
    caseIds: z.array(z.string()),
    why: z.string(),
    /** Whether a case that closes or partly closes it is printed in the base CV. */
    inBaseCv: z.boolean(),
})

export const matchResultSchema = z
    .object({
        formatVersion: z.literal(MATCH_FORMAT_VERSION),
        requirements: z.array(requirementMatchSchema),
        counts: z.object({
            must: z.int(),
            mustClosed: z.int(),
            mustPartial: z.int(),
            mustMissing: z.int(),
        }),
        /** Share of must requirements closed (a partial counts half), 0–1; 1 when there are none. */
        score: z.number(),
        fit: z.enum(fits),
        /** Required technologies of the vacancy that neither the skills nor any case of the profile name. */
        missingSkills: z.array(z.string()),
        /** Technologies the vacancy names as a plus that the profile does not name. */
        missingNiceSkills: z.array(z.string()),
        baseCv: z.object({
            /**
             * Every must requirement (but the soft ones: collaboration, ownership) is closed by a case the base CV
             * prints, or is partly shown and every technology it asks for is named in the base CV; and the base CV
             * names every required technology.
             */
            coversMusts: z.boolean(),
            /** Must requirements the base CV does not cover. */
            uncovered: z.array(z.string()),
            /** Required technologies the base CV does not name. */
            missingSkills: z.array(z.string()),
        }),
        redFlags: z.array(
            z.object({
                kind: z.enum(redFlagKinds),
                text: z.string(),
                quote: z.string().nullable(),
                /** `code`: found by a rule of this service; `model`: said by the model. */
                by: z.enum([
                    'code',
                    'model',
                ]),
            }),
        ),
        /** The group by the owner's triage rules, applied in code. */
        group: z.enum(groups),
        groupRule: z.string(),
        /** The model's own suggestion and its reason. */
        modelGroup: z.enum(groups),
        modelGroupReason: z.string(),
        summary: z.string(),
        /** What code changed in the model's answer: case ids that do not exist, `closed` without a case. */
        corrections: z.array(z.string()),
    })
    .meta({
        id: 'MatchResult',
    })
export type MatchResult = z.output<typeof matchResultSchema>
