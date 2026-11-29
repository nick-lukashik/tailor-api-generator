import type { ProfileDocument } from '../profile/profile.schemas.js'
import type { CvDocument } from '../tex/cv-document.js'
import type { Vacancy } from '../vacancy/vacancy-format.js'
import { type Analysis, analysisFromMatch, type EmploymentPlan, type MatchSource, planEmployments } from './analysis.js'
import {
    type BulletChanges,
    bulletChanges,
    bulletVariants,
    composeJobs,
    composeSkills,
    composeSummary,
    cvSkillRows,
    extrasOrder,
    profileKeysOf,
    type TailoredContent,
    type TailoredJob,
    tailoredSummarySource,
    type Variants,
} from './compose.js'
import { compositionUserMessage, extrasOf, vacancyStack } from './cv.prompts.js'
import type { CompositionAnswer } from './cv-generation.schemas.js'
import type { CvInputs } from './cv-inputs.js'
import { buildGeneralCv, generalContent } from './general-cv.js'
import { cvHeadline } from './master-cv.js'
import { missingSkills, type VacancySkill, vacancySkillsOf } from './skills.js'
import { buildTailoredCv, type FitState, initialFitState } from './tailored-cv.js'
import { cvTitle, ruleTitle } from './title.js'

/*
 * One tailored CV, apart from I/O: what code decides before the model call
 * (`planCv`: the title, the AI-only parts, the cases each employment is offered,
 * the skill rows, the message to the model) and how the model's answer becomes
 * the content and the document (`contentOf`). A general vacancy (a talent pool)
 * needs no call: the master CV as is (`general-cv.ts`).
 */

export type CvPlan = {
    general: boolean
    title: string
    analysis: Analysis
    plans: EmploymentPlan[]
    vacancySkills: VacancySkill[]
    /** The user message of the model call; null for a general vacancy. */
    message: string | null
}

export function planCv(input: { profile: ProfileDocument; vacancy: Vacancy; match: MatchSource }): CvPlan {
    const { profile, vacancy } = input
    const analysis = analysisFromMatch(vacancy, input.match, profile.cases)
    if (vacancy.kind === 'general')
        return {
            general: true,
            title: cvHeadline(profile),
            analysis,
            plans: [],
            vacancySkills: [],
            message: null,
        }
    const title = cvTitle({
        proposed: ruleTitle({
            ...vacancy,
            profileKeys: profileKeysOf(profile),
        }),
        vacancyTitle: vacancy.title,
        headline: cvHeadline(profile),
    })
    const plans = planEmployments(profile, vacancy.title ?? '', analysis)
    const vacancySkills = vacancySkillsOf(
        vacancy.skills,
        cvSkillRows(profile, analysis.withAiOnly),
        profileKeysOf(profile),
    )
    return {
        general: false,
        title,
        analysis,
        plans,
        vacancySkills,
        message: compositionUserMessage({
            profile,
            parsed: vacancy,
            analysis,
            plans,
            summary: tailoredSummarySource(profile, analysis.withAiOnly),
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
    aiRole: plan.analysis.aiRole,
    withAiOnly: plan.analysis.withAiOnly,
    employments: plan.plans.map(item => ({
        employmentId: item.employment.id,
        target: item.quota.target,
        extras: extrasOf(item),
        min: item.quota.min,
        suggested: item.suggested,
        offered: item.ranked.map(entry => entry.item.id),
    })),
    vacancySkills: plan.vacancySkills,
})

export type CvContent = {
    content: TailoredContent
    build: (state: FitState) => CvDocument
    /** The fit starts with the spare bullets left out; the growth brings them back in this order (D-149). */
    initial: FitState
    extras: string[]
    headline: string
    changes: BulletChanges | null
    /** Vacancy skills no row prints: empty when D-118 holds. */
    missingSkills: string[]
}

/** A bullet's variants after the check (D-153): a rewrite, or null for the case's own text. */
export type BulletOverrides = Record<string, Variants | null>

/** The bullets the composition gives, after the code's own checks, as the bullet check reads them. */
export function draftBullets(plan: CvPlan, answer: CompositionAnswer) {
    return composeJobs(plan.plans, answer.employments, answer.extras, extrasOf).flatMap(job =>
        job.bullets.map(bullet => ({
            caseId: bullet.caseId,
            ...bullet.variants,
            sourced: bullet.sourced,
        })),
    )
}

/** The content and the document builder: the model's bullets and summary, the code's title and rows. */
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
            extras: [],
            headline: plan.title,
            changes: null,
            missingSkills: [],
        } satisfies CvContent
    }
    const { analysis } = plan
    const content: TailoredContent = {
        summary: composeSummary(profile, analysis.withAiOnly, answer.summary),
        jobs: withOverrides(composeJobs(plan.plans, answer.employments, answer.extras, extrasOf), profile, overrides),
        skills: composeSkills(profile, analysis.withAiOnly, plan.vacancySkills, analysis),
    }
    const meta = {
        headline: plan.title,
        withAiOnly: analysis.withAiOnly,
        keywords: [
            ...plan.vacancySkills.map(skill => skill.name),
            ...cvSkillRows(profile, analysis.withAiOnly).flatMap(row =>
                row.items.filter(item => item.core).map(item => item.name),
            ),
        ],
    }
    const extras = extrasOrder(content.jobs)
    return {
        content,
        build: (state: FitState) => buildTailoredCv(profile, content, state, meta),
        initial: {
            ...initialFitState(),
            removed: extras,
        },
        extras,
        headline: plan.title,
        changes: bulletChanges(content.jobs, profile.cases, vacancyStack(vacancy, analysis)),
        missingSkills: missingSkills(content.skills, plan.vacancySkills).map(skill => skill.name),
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
