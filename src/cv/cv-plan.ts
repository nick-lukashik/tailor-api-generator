import type { ProfileDocument } from '../profile/profile.schemas.js'
import type { CvDocument } from '../tex/cv-document.js'
import { FamilyIndex, type SkillFamily, vacancyFamilyTechnologies } from '../vacancy/families.js'
import type { Vacancy } from '../vacancy/vacancy-format.js'
import { type Analysis, analysisFromMatch, type EmploymentPlan, type MatchSource, planEmployments } from './analysis.js'
import { type CvBase, cvBase } from './base-cv.js'
import {
    type BulletChanges,
    bulletChanges,
    bulletVariants,
    composeJobs,
    composeSkills,
    composeSummary,
    fillDropOrder,
    profileKeysOf,
    type TailoredContent,
    type TailoredJob,
    type Variants,
} from './compose.js'
import { type CvPromptRules, compositionUserMessage, vacancyStack } from './cv.prompts.js'
import type { CompositionAnswer } from './cv-generation.schemas.js'
import type { CvInputs } from './cv-inputs.js'
import { buildGeneralCv, generalContent } from './general-cv.js'
import { missingSkills, skillKey, type VacancySkill, vacancySkillsOf } from './skills.js'
import {
    type CaseSubstitution,
    enforceSubstitutions,
    type SubstitutionOutcome,
    substitutionsOf,
    type TechSubstitution,
    withProfileSubstitutions,
} from './substitutions.js'
import { buildTailoredCv, type FitState, initialFitState } from './tailored-cv.js'
import { cvTitle } from './title.js'

/*
 * One tailored CV, apart from I/O: what code decides before the model call
 * (`planCv`: the base CV it starts from, the cases each employment is
 * offered, the vacancy's skills, the message to the model) and how the
 * model's answer becomes the content and the document (`contentOf`). The
 * title and the skill rows follow the person's rules (`cvRules`, D-163) in
 * the model's answer, grounded by code. A general vacancy (a talent pool)
 * needs no call: the base CV as is (`general-cv.ts`).
 */

export type CvPlan = {
    general: boolean
    base: CvBase
    /** The base title: the CV's title until the model has chosen one. */
    title: string
    fillPages: boolean
    analysis: Analysis
    plans: EmploymentPlan[]
    vacancySkills: VacancySkill[]
    /** The vacancy's technologies the CV writes for the person's of the same family (D-164). */
    substitutions: {
        cases: CaseSubstitution[]
        profile: TechSubstitution[]
    }
    /** The user message of the model call; null for a general vacancy. */
    message: string | null
}

/** The person's rules the CV prompt carries. */
export const promptRulesOf = (profile: ProfileDocument): CvPromptRules => ({
    prompt: profile.cvRules.prompt,
    title: profile.cvRules.title,
    skillRows: profile.cvRules.skillRows,
    additions: profile.settings.promptAdditions.cv,
})

export function planCv(input: {
    profile: ProfileDocument
    vacancy: Vacancy
    match: MatchSource
    /** The families of technologies of tailor-api-parser (D-164). */
    families?: SkillFamily[]
}): CvPlan {
    const { profile, vacancy } = input
    const analysis = analysisFromMatch(vacancy, input.match, profile.cases)
    const base = cvBase(profile)
    const fillPages = profile.cvRules.fillPages
    if (vacancy.kind === 'general')
        return {
            general: true,
            base,
            title: base.title,
            fillPages,
            analysis,
            plans: [],
            vacancySkills: [],
            substitutions: {
                cases: [],
                profile: [],
            },
            message: null,
        }
    const plans = planEmployments(profile, vacancy.title ?? '', analysis, base.employments, fillPages)
    const profileKeys = profileKeysOf(profile)
    const vacancySkills = vacancySkillsOf(vacancy.skills, base.skillRows, profileKeys)
    const index = new FamilyIndex(input.families ?? [], skillKey)
    const substitutions = substitutionsOf({
        profile,
        vacancy: vacancyFamilyTechnologies(vacancy, index),
        index,
        profileKeys,
    })
    return {
        general: false,
        base,
        title: base.title,
        fillPages,
        analysis,
        plans,
        vacancySkills,
        substitutions,
        message: compositionUserMessage({
            profile,
            parsed: vacancy,
            analysis,
            plans,
            base,
            substitutions,
        }),
    }
}

/** What is stored on the CV of its plan: enough to see later why it came out as it did. */
export const inputsOf = (
    plan: CvPlan,
    match: {
        id: string
        profileVersion: number | null
    },
): CvInputs => ({
    matchId: match.id,
    matchProfileVersion: match.profileVersion,
    general: plan.general,
    title: plan.title,
    fillPages: plan.fillPages,
    aiRole: plan.analysis.aiRole,
    employments: plan.plans.map(item => ({
        employmentId: item.employment.id,
        target: item.quota.target,
        fill: item.fill,
        min: item.quota.min,
        suggested: item.suggested,
        offered: item.ranked.map(entry => entry.item.id),
    })),
    vacancySkills: plan.vacancySkills,
    substitutions: plan.substitutions.cases,
})

export type CvContent = {
    content: TailoredContent
    build: (state: FitState) => CvDocument
    initial: FitState
    /** The bullets written to fill the page, in the order the fit drops them. */
    fillDrops: string[]
    headline: string
    changes: BulletChanges | null
    /** Vacancy skills no row prints: empty when D-118 holds. */
    missingSkills: string[]
    /** What became of each pair of D-164 in its case's bullet. */
    substitutions: SubstitutionOutcome[]
}

/** A bullet's variants after the check (D-153): a rewrite, or null for the case's own text. */
export type BulletOverrides = Record<string, Variants | null>

/** The bullets the composition gives, after the code's own checks, as the bullet check reads them. */
export function draftBullets(plan: CvPlan, answer: CompositionAnswer) {
    return composeJobs(plan.plans, answer.employments).flatMap(job =>
        job.bullets.map(bullet => ({
            caseId: bullet.caseId,
            ...bullet.variants,
            sourced: bullet.sourced,
        })),
    )
}

/** The content and the document builder: the model's title, rows, bullets and summary, grounded by code. */
export function contentOf(
    plan: CvPlan,
    profile: ProfileDocument,
    vacancy: Vacancy,
    answer: CompositionAnswer | null,
    overrides: BulletOverrides = {},
) {
    if (plan.general || !answer) {
        const content = generalContent(profile)
        return {
            content,
            build: (state: FitState) => buildGeneralCv(profile, content, state),
            initial: initialFitState(),
            fillDrops: [],
            headline: plan.title,
            changes: null,
            missingSkills: [],
            substitutions: [],
        } satisfies CvContent
    }
    const { analysis, base, substitutions } = plan
    const headline = cvTitle({
        proposed: answer.title,
        base: base.title,
    })
    const swapped = enforceSubstitutions(
        withOverrides(composeJobs(plan.plans, answer.employments), profile, overrides),
        substitutions.cases,
        profile,
    )
    const content: TailoredContent = {
        summary: composeSummary(profile, base, answer.summary).map(item => ({
            id: item.id,
            full: withProfileSubstitutions(item.full, substitutions.profile, profile),
            compact: withProfileSubstitutions(item.compact, substitutions.profile, profile),
        })),
        jobs: swapped.jobs,
        skills: composeSkills({
            profile,
            base,
            answer: answer.skillRows,
            vacancySkills: plan.vacancySkills,
            analysis,
            substitutions: substitutions.profile,
        }),
    }
    const meta = {
        headline,
        stack: withProfileSubstitutions(base.stackLine, substitutions.profile, profile),
        keywords: [
            ...plan.vacancySkills.map(skill => skill.name),
            ...base.skillRows.flatMap(row => row.items.filter(item => item.core).map(item => item.name)),
        ],
    }
    return {
        content,
        build: (state: FitState) => buildTailoredCv(profile, content, state, meta),
        initial: initialFitState(),
        fillDrops: fillDropOrder(content.jobs),
        headline,
        changes: bulletChanges(content.jobs, profile.cases, vacancyStack(vacancy, analysis)),
        missingSkills: missingSkills(content.skills, plan.vacancySkills).map(skill => skill.name),
        substitutions: swapped.outcomes,
    } satisfies CvContent
}

/** The checked bullets in place of the composed ones; a null override prints the case's own text. */
function withOverrides(jobs: TailoredJob[], profile: ProfileDocument, overrides: BulletOverrides): TailoredJob[] {
    const cases = new Map(
        profile.cases.map(item => [
            item.id,
            item,
        ]),
    )
    return jobs.map(job => ({
        ...job,
        bullets: job.bullets.map(bullet => {
            const item = cases.get(bullet.caseId)
            if (!item || !(bullet.caseId in overrides)) return bullet
            return {
                ...bullet,
                ...bulletVariants(item, overrides[bullet.caseId] ?? undefined),
            }
        }),
    }))
}
