import type { ProfileDocument } from '../contracts/upstream.js'
import type { RequirementImportance, VacancyKind } from './cv-generation.schemas.js'
import { matchingStack } from './skills.js'

/*
 * The analysis of a tailored CV, ported from Work Finder (resume/domain:
 * references, role-policy, scoring, selection): the vacancy's requirements
 * and the match's cases for each (`analysisFromMatch`), the AI-role decision
 * (D-115: the title and the emphasis only), the cases each employment may
 * print and their ranking. Every employment is in every CV (D-161).
 */

type ProfileCase = ProfileDocument['cases'][number]
/** The 12 categories a case is rated on (the profile's) and a requirement is about (the parser's). */
export type CaseCategory = keyof ProfileCase['categoryRatings']
type Employment = ProfileDocument['employments'][number]

export type Requirement = {
    id: string
    text: string
    importance: RequirementImportance
    categories: CaseCategory[]
    technologies: string[]
}
export type Match = {
    requirementId: string
    caseId: string
    match: 0.5 | 1
    claimIds: string[]
}

/** The analysis as stored on the CV (`cvs.analysis`) and used by the later steps. */
export type Analysis = {
    /** `general`: no concrete role or requirements to tailor to; the CV is the master CV as is. */
    vacancyKind: VacancyKind
    vacancyKindReason: string
    aiRole: boolean
    aiRoleReason: string
    requirements: Requirement[]
    matches: Match[]
}

const MAX_REQUIREMENTS = 60

/** Titles that name an applied-AI, LLM or forward-deployed role outright. */
const AI_TITLE =
    /forward[\s-]*deployed|\bllms?\b|\bapplied\s+(ai|ml)\b|\bgen(erative)?[\s-]*ai\b|\bai\b[^,;|()]*\b(engineer|developer)\b/i

/**
 * D-115: an applied-AI, LLM engineer or forward-deployed engineer vacancy:
 * the ranking weighs AI cases higher and the summary leans on them. The
 * parser decides it; a title that names such a role says so on its own.
 * Nothing is left out of a CV for it (D-161).
 */
export const decideAiRole = (title: string, modelAiRole: boolean) => modelAiRole || AI_TITLE.test(title)

export type RoleProfile = 'frontend' | 'backend' | 'fullstack' | 'ai'

const PRIORITIES: Record<RoleProfile, Record<CaseCategory, number>> = {
    frontend: {
        FE: 24,
        BE: 4,
        AR: 8,
        RE: 6,
        PF: 10,
        QA: 8,
        SE: 4,
        OW: 8,
        EE: 8,
        CO: 5,
        UX: 13,
        AI: 2,
    },
    backend: {
        FE: 3,
        BE: 24,
        AR: 13,
        RE: 13,
        PF: 8,
        QA: 8,
        SE: 10,
        OW: 8,
        EE: 7,
        CO: 4,
        UX: 1,
        AI: 1,
    },
    fullstack: {
        FE: 16,
        BE: 16,
        AR: 10,
        RE: 8,
        PF: 6,
        QA: 8,
        SE: 5,
        OW: 10,
        EE: 12,
        CO: 5,
        UX: 3,
        AI: 1,
    },
    ai: {
        FE: 8,
        BE: 12,
        AR: 10,
        RE: 10,
        PF: 4,
        QA: 8,
        SE: 5,
        OW: 8,
        EE: 10,
        CO: 3,
        UX: 2,
        AI: 20,
    },
}

/** The categories this service scores, in the order of its tables. */
export const caseCategories = Object.keys(PRIORITIES.backend) as CaseCategory[]

export const IMPORTANCE: Record<RequirementImportance, number> = {
    must: 3,
    responsibility: 2,
    preferred: 1,
}

/** The role profile from the title and the core requirements (Work Finder's role policy). */
export function roleProfile(title: string, analysis: Pick<Analysis, 'aiRole' | 'requirements'>): RoleProfile {
    if (analysis.aiRole) return 'ai'
    const core = analysis.requirements.filter(item => item.importance !== 'preferred')
    const demand = (category: CaseCategory) => core.filter(item => item.categories.includes(category)).length
    const frontend = /front[\s-]?end/i.test(title)
    const backend = /back[\s-]?end/i.test(title)
    if (/full[\s-]?stack/i.test(title)) return 'fullstack'
    if (frontend && !backend) return 'frontend'
    if (backend && !frontend) return 'backend'
    if (demand('FE') > 0 && demand('FE') >= 2 * demand('BE')) return 'frontend'
    if (demand('BE') > 0 && demand('BE') >= 2 * demand('FE')) return 'backend'
    return 'fullstack'
}

/** Weights of the 12 categories, summing to 1: 60 % the role's priorities, 40 % what the requirements ask for. */
export function categoryWeights(role: RoleProfile, requirements: Requirement[]): Record<CaseCategory, number> {
    const signals = Object.fromEntries(
        caseCategories.map(id => [
            id,
            0,
        ]),
    ) as Record<CaseCategory, number>
    for (const item of requirements)
        for (const id of item.categories) signals[id] += IMPORTANCE[item.importance] / item.categories.length
    const total = Object.values(signals).reduce((sum, value) => sum + value, 0)
    const priors = PRIORITIES[role]
    const priorTotal = Object.values(priors).reduce((sum, value) => sum + value, 0)
    return Object.fromEntries(
        caseCategories.map(id => [
            id,
            total ? (0.6 * priors[id]) / priorTotal + (0.4 * signals[id]) / total : priors[id] / priorTotal,
        ]),
    ) as Record<CaseCategory, number>
}

const literal = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** A case limited to some vacancies (`whenVacancyMentions`) competes only when the vacancy names one of its terms. */
export function eligible(item: ProfileCase, vacancyTexts: string[]) {
    if (!item.whenVacancyMentions.length) return true
    return item.whenVacancyMentions.some(term => {
        const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${literal(term)}(?![\\p{L}\\p{N}])`, 'iu')
        return vacancyTexts.some(text => pattern.test(text))
    })
}

/** 0.6 × category fit + 0.4 × evidence fit, both 0..100 (Work Finder's scoring). */
export function scoreCase(
    item: ProfileCase,
    analysis: Pick<Analysis, 'requirements' | 'matches'>,
    weights: Record<CaseCategory, number>,
) {
    const categoryFit = 100 * caseCategories.reduce((sum, id) => sum + (weights[id] * item.categoryRatings[id]) / 5, 0)
    const total = analysis.requirements.reduce((sum, requirement) => sum + IMPORTANCE[requirement.importance], 0)
    const evidence = analysis.requirements.reduce((sum, requirement) => {
        const match = analysis.matches.find(entry => entry.caseId === item.id && entry.requirementId === requirement.id)
        return sum + IMPORTANCE[requirement.importance] * (match?.match ?? 0)
    }, 0)
    const evidenceFit = total ? (100 * evidence) / total : 0
    return 0.6 * categoryFit + 0.4 * evidenceFit
}

/** Points a case gains for listing the vacancy's main stack: 5 per technology, at most 10. */
const STACK_POINTS = 5
const STACK_BONUS_MAX = 10

/** The technologies of the requirements that are the work itself (must and responsibility). */
export const mainStack = (requirements: Requirement[]) =>
    requirements.filter(item => item.importance !== 'preferred').flatMap(item => item.technologies)

/** The bonus of a case whose technologies match the vacancy's main stack. */
export const stackBonus = (item: ProfileCase, stack: string[]) =>
    Math.min(STACK_BONUS_MAX, STACK_POINTS * matchingStack(item.technologies, stack).length)

export type Quota = {
    min: number
    target: number
}

export type EmploymentPlan = {
    employment: Employment
    quota: Quota
    /** Its eligible active cases (and those the base CV picked), best first, with their score. */
    ranked: {
        item: ProfileCase
        score: number
    }[]
    /** The code's pick: the base CV's cases first, then the best ones, one per achievement group on the whole CV. */
    suggested: string[]
    /** Cases written beyond the target to fill the last page (`cvRules.fillPages`); the fit drops them first. */
    fill: number
}

/** Bullets an employment may print at most (the template's 20, fixed bullets first). */
const BULLETS_MAX = 20
/** Cases an employment may get beyond its target when the person wants the pages filled. */
export const FILL_CANDIDATES = 6

/** The base CV's cases of each employment, in order (D-162); null: the person has not picked any. */
export type BasePick =
    | {
          employmentId: string
          caseIds: string[]
      }[]
    | null

/**
 * Employments a CV prints, every one of them (D-161): the base CV's in its
 * order first, then the others by `order`.
 */
export function tailoredEmployments(profile: ProfileDocument, base: BasePick = null) {
    const position = new Map(
        (base ?? []).map((item, index) => [
            item.employmentId,
            index,
        ]),
    )
    const rank = (id: string) => position.get(id) ?? Number.POSITIVE_INFINITY
    return profile.employments
        .map((employment, index) => ({
            employment,
            index,
        }))
        .sort(
            (a, b) =>
                rank(a.employment.id) - rank(b.employment.id)
                || a.employment.order - b.employment.order
                || a.index - b.index,
        )
        .map(({ employment }) => employment)
}

/**
 * Per employment: its target (the general quota; else as many cases as the
 * base CV picked; else every eligible case), capped by the cases and the
 * template's bullets; its cases ranked by score (plus the bonus for the
 * vacancy's main stack); the code's suggestion the composition may revise:
 * the base CV's cases first. With `fillPages` up to FILL_CANDIDATES more
 * cases are written, and the fit drops them first while the pages overflow.
 */
export function planEmployments(
    profile: ProfileDocument,
    title: string,
    analysis: Analysis,
    base: BasePick = null,
    fillPages = false,
): EmploymentPlan[] {
    const role = roleProfile(title, analysis)
    const weights = categoryWeights(role, analysis.requirements)
    const texts = analysis.requirements.flatMap(requirement => [
        requirement.text,
        ...requirement.technologies,
    ])
    const stack = mainStack(analysis.requirements)
    const usedGroups = new Set<string>()
    return tailoredEmployments(profile, base).map(employment => {
        const room = Math.max(0, BULLETS_MAX - employment.fixedBullets.length)
        const picked = base?.find(item => item.employmentId === employment.id)?.caseIds ?? []
        const ranked = profile.cases
            .filter(
                item =>
                    item.employmentId === employment.id
                    && item.active
                    && (picked.includes(item.id) || eligible(item, texts)),
            )
            .map((item, index) => ({
                item,
                index,
                score: scoreCase(item, analysis, weights) + stackBonus(item, stack),
            }))
            .sort((a, b) => b.score - a.score || a.index - b.index)
            .map(({ item, score }) => ({
                item,
                score,
            }))
        const known = new Set(ranked.map(entry => entry.item.id))
        const basePicked = picked.filter(id => known.has(id))
        const configured = employment.quota?.general
        const wanted = configured?.target ?? (base && basePicked.length ? basePicked.length : ranked.length)
        const target = Math.min(room, ranked.length, wanted)
        const quota = {
            min: Math.min(target, configured?.min ?? 0),
            target,
        }
        const suggested: string[] = []
        for (const id of basePicked) {
            if (suggested.length >= quota.target) break
            const item = ranked.find(entry => entry.item.id === id)?.item
            if (item?.achievementGroup) usedGroups.add(item.achievementGroup)
            suggested.push(id)
        }
        for (const { item } of ranked) {
            if (suggested.length >= quota.target) break
            if (suggested.includes(item.id)) continue
            if (item.achievementGroup && usedGroups.has(item.achievementGroup)) continue
            if (item.achievementGroup) usedGroups.add(item.achievementGroup)
            suggested.push(item.id)
        }
        const fill = fillPages ? Math.max(0, Math.min(FILL_CANDIDATES, ranked.length - target, room - target)) : 0
        return {
            employment,
            quota,
            ranked,
            suggested,
            fill,
        }
    })
}

/** What the analysis needs of a vacancy in the single format and of its match (tailor-api-generator's own). */
export type MatchSource = {
    requirements: {
        id: string
        coverage: 'closed' | 'partial' | 'missing'
        caseIds: string[]
    }[]
}

/**
 * The analysis of a vacancy from the single format and its match, instead of
 * the old analysis call: requirements are the vacancy's (D-132), a requirement
 * a case closes is a match of 1, a partial one of 0.5. `aiRole` (title,
 * emphasis) stays the parser's, or a title that names an AI role;
 * `aiRequirements` is only a filter of the catalog and changes nothing here (D-161).
 */
export function analysisFromMatch(
    vacancy: {
        kind: VacancyKind
        kindReason: string
        title: string | null
        aiRole: boolean
        aiRoleReason: string
        requirementItems: {
            id: string
            text: string
            importance: RequirementImportance
            categories: string[]
            technologies: string[]
        }[]
    },
    match: MatchSource,
    cases: ProfileCase[],
): Analysis {
    const categories = new Set<string>(caseCategories)
    // A case the profile no longer has, or has made inactive since the match, is no evidence.
    const active = new Set(cases.filter(item => item.active).map(item => item.id))
    const requirements: Requirement[] = vacancy.requirementItems.slice(0, MAX_REQUIREMENTS).map(item => ({
        id: item.id,
        text: item.text.slice(0, 500),
        importance: item.importance,
        categories: item.categories.filter(category => categories.has(category)) as CaseCategory[],
        technologies: item.technologies,
    }))
    const known = new Set(requirements.map(item => item.id))
    const matches: Match[] = match.requirements
        .filter(item => known.has(item.id) && item.coverage !== 'missing')
        .flatMap(item =>
            [
                ...new Set(item.caseIds),
            ]
                .filter(caseId => active.has(caseId))
                .map(caseId => ({
                    requirementId: item.id,
                    caseId,
                    match: item.coverage === 'closed' ? 1 : 0.5,
                    claimIds: [],
                })),
        )
    return {
        vacancyKind: vacancy.kind,
        vacancyKindReason: vacancy.kindReason,
        aiRole: decideAiRole(vacancy.title ?? '', vacancy.aiRole),
        aiRoleReason: vacancy.aiRoleReason,
        requirements,
        matches,
    }
}
