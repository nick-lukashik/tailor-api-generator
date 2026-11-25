import type { ProfileDocument } from '../profile/profile.schemas.js'
import type { CvDocument } from '../tex/cv-document.js'
import type { Vacancy } from '../vacancy/vacancy-format.js'
import { type Analysis, analysisFromMatch, type EmploymentPlan, type MatchSource, planEmployments } from './analysis.js'
import {
    type BulletChanges,
    bulletChanges,
    composeJobs,
    composeSkills,
    composeSummary,
    cvSkillRows,
    type TailoredContent,
    tailoredSummarySource,
} from './compose.js'
import { compositionUserMessage, vacancyStack } from './cv.prompts.js'
import type { CompositionAnswer } from './cv-generation.schemas.js'
import type { CvInputs } from './cv-inputs.js'
import { buildGeneralCv, generalContent } from './general-cv.js'
import { cvHeadline } from './master-cv.js'
import { missingSkills, type VacancySkill, vacancySkillsOf } from './skills.js'
import { buildTailoredCv, type FitState } from './tailored-cv.js'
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
        proposed: ruleTitle(vacancy),
        vacancyTitle: vacancy.title,
        headline: cvHeadline(profile),
    })
    const plans = planEmployments(profile, vacancy.title ?? '', analysis)
    const vacancySkills = vacancySkillsOf(vacancy.skills, cvSkillRows(profile, analysis.withAiOnly))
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
        min: item.quota.min,
        suggested: item.suggested,
        offered: item.ranked.map(entry => entry.item.id),
    })),
    vacancySkills: plan.vacancySkills,
})

export type CvContent = {
    content: TailoredContent
    build: (state: FitState) => CvDocument
    headline: string
    changes: BulletChanges | null
    /** Vacancy skills no row prints: empty when D-118 holds. */
    missingSkills: string[]
}

/** The content and the document builder: the model's bullets and summary, the code's title and rows. */
export function contentOf(plan: CvPlan, profile: ProfileDocument, vacancy: Vacancy, answer: CompositionAnswer | null) {
    if (plan.general || !answer) {
        const content = generalContent(profile)
        return {
            content,
            build: (state: FitState) => buildGeneralCv(profile, content, state),
            headline: plan.title,
            changes: null,
            missingSkills: [],
        } satisfies CvContent
    }
    const { analysis } = plan
    const content: TailoredContent = {
        summary: composeSummary(profile, analysis.withAiOnly, answer.summary),
        jobs: composeJobs(plan.plans, answer.employments),
        skills: composeSkills(profile, analysis.withAiOnly, plan.vacancySkills, analysis),
    }
    const meta = {
        headline: plan.title,
        keywords: [
            ...plan.vacancySkills.map(skill => skill.name),
            ...cvSkillRows(profile, analysis.withAiOnly).flatMap(row =>
                row.items.filter(item => item.core).map(item => item.name),
            ),
        ],
    }
    return {
        content,
        build: (state: FitState) => buildTailoredCv(profile, content, state, meta),
        headline: plan.title,
        changes: bulletChanges(content.jobs, profile.cases, vacancyStack(vacancy, analysis)),
        missingSkills: missingSkills(content.skills, plan.vacancySkills).map(skill => skill.name),
    } satisfies CvContent
}
