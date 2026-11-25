import type { BaseCv, ProfileDocument } from '../clients/profile.client.js'
import type { Vacancy } from '../vacancy/vacancy-format.js'
import {
    type Coverage,
    type Fit,
    type Group,
    MATCH_FORMAT_VERSION,
    type MatchResult,
    type ModelMatch,
    type RedFlagKind,
} from './match-format.js'

/** The model's answer leaves a requirement out: the match cannot be trusted as a whole. */
export class MatchIncomplete extends Error {
    readonly code = 'llm_incomplete'

    constructor(readonly missing: string[]) {
        super(`requirements not answered: ${missing.join(', ')}`)
        this.name = 'MatchIncomplete'
    }
}

/** Spellings of one technology that a plain key does not join. */
const ALIASES: Record<string, string> = {
    node: 'nodejs',
    postgres: 'postgresql',
    psql: 'postgresql',
    k8s: 'kubernetes',
    js: 'javascript',
    ts: 'typescript',
    golang: 'go',
    reactjs: 'react',
    nextjs: 'next',
    nestjs: 'nest',
    expressjs: 'express',
    vuejs: 'vue',
    gcp: 'googlecloud',
    googlecloudplatform: 'googlecloud',
    aws: 'amazonwebservices',
    llm: 'llms',
    rest: 'restapis',
    restapi: 'restapis',
    restful: 'restapis',
    graphqlapi: 'graphql',
    mongo: 'mongodb',
    ci: 'cicd',
    oauth2: 'oauth',
    oauth20: 'oauth',
}

/** A technology the profile names stands for these too (`PostgreSQL` is SQL, `TypeScript` is JavaScript). */
const IMPLIES: Record<string, string[]> = {
    typescript: [
        'javascript',
    ],
    postgresql: [
        'sql',
    ],
    mysql: [
        'sql',
    ],
    mongodb: [
        'nosql',
    ],
    redis: [
        'nosql',
    ],
    nest: [
        'nodejs',
    ],
    nodejs: [
        'npm',
    ],
    githubactions: [
        'git',
        'cicd',
    ],
    gitlabcicd: [
        'git',
        'cicd',
    ],
    next: [
        'react',
    ],
}

/** A technology's name to compare: letters, digits, `+` and `#`, lowercased, with a few aliases joined. */
export function techKey(name: string): string {
    const key = name
        .normalize('NFKD')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}+#]+/gu, '')
    return ALIASES[key] ?? key
}

/** Every key a name of the profile stands for: `Python (FastAPI)` is Python and FastAPI. */
const keysOf = (name: string): string[] => {
    const inner = [
        ...name.matchAll(/\(([^)]*)\)/g),
    ].flatMap(match => (match[1] ?? '').split(/[,/]/))
    const outer = name.replace(/\([^)]*\)/g, ' ')
    const keys = [
        name,
        outer,
        ...outer.split('/'),
        ...inner,
    ]
        .map(part => techKey(part.trim()))
        .filter(Boolean)
    return [
        ...keys,
        ...keys.flatMap(key => IMPLIES[key] ?? []),
    ]
}

/** Requirements about the person rather than the work (collaboration, ownership) do not decide the base CV. */
const SOFT = new Set([
    'CO',
    'OW',
])
const isSoft = (item: Vacancy['requirementItems'][number]) =>
    item.technologies.length === 0 && item.categories.every(category => SOFT.has(category))

/** Red flags that rule a posting out (group D). */
const RULING_OUT = new Set<RedFlagKind>([
    'office',
    'salary',
    'profession',
    'location',
])

const MONTHS: Record<string, number | undefined> = {
    month: 1,
    year: 1 / 12,
}

export type MatchInput = {
    answer: ModelMatch
    vacancy: Vacancy
    profile: ProfileDocument
    /** The base CV this vacancy gets (D-137: with its AI-only parts only when `aiRequirements`). */
    baseCv: BaseCv
}

/**
 * The code checks of a match, pure: every requirement answered once (else
 * `MatchIncomplete`), only case ids that exist, `closed` only with a case;
 * then what code decides by itself: the score and fit, missing skills, the
 * base CV, red flags of the facts, and the group by the owner's rules.
 */
export function evaluate({ answer, vacancy, profile, baseCv }: MatchInput): MatchResult {
    const corrections: string[] = []
    const caseIds = new Set(profile.cases.filter(item => item.active).map(item => item.id))
    const printed = new Set(baseCv.caseIds)
    const answers = new Map<string, ModelMatch['requirements'][number]>()
    for (const item of answer.requirements) {
        if (answers.has(item.id)) corrections.push(`${item.id} answered twice: the first answer is kept`)
        else answers.set(item.id, item)
    }
    const known = new Set(vacancy.requirementItems.map(item => item.id))
    for (const id of answers.keys()) if (!known.has(id)) corrections.push(`${id} is not a requirement of the vacancy`)
    const unanswered = vacancy.requirementItems.filter(item => !answers.has(item.id)).map(item => item.id)
    if (unanswered.length) throw new MatchIncomplete(unanswered)

    const requirements = vacancy.requirementItems.map(item => {
        const given = answers.get(item.id) as ModelMatch['requirements'][number]
        const unknown = given.caseIds.filter(id => !caseIds.has(id))
        if (unknown.length) corrections.push(`${item.id}: no case ${unknown.join(', ')}`)
        let coverage: Coverage = given.coverage
        let ids = [
            ...new Set(given.caseIds.filter(id => caseIds.has(id))),
        ]
        if (coverage === 'closed' && ids.length === 0) {
            coverage = 'partial'
            corrections.push(`${item.id}: closed without a case, counted as partial`)
        }
        if (coverage === 'missing') ids = []
        return {
            id: item.id,
            text: item.text,
            importance: item.importance,
            coverage,
            caseIds: ids,
            why: given.why,
            inBaseCv: ids.some(id => printed.has(id)),
            soft: isSoft(item),
        }
    })

    const musts = requirements.filter(item => item.importance === 'must')
    const counts = {
        must: musts.length,
        mustClosed: musts.filter(item => item.coverage === 'closed').length,
        mustPartial: musts.filter(item => item.coverage === 'partial').length,
        mustMissing: musts.filter(item => item.coverage === 'missing').length,
    }
    const score = counts.must ? (counts.mustClosed + counts.mustPartial / 2) / counts.must : 1
    const fit: Fit = counts.mustClosed === counts.must ? 'strong' : score >= 0.5 ? 'partial' : 'weak'

    // Skills: the profile's skills and every case's technologies; the base CV: its rows and its printed cases.
    const profileKeys = new Set(
        [
            ...profile.skills.flatMap(row =>
                row.items.flatMap(item => [
                    item.name,
                    ...item.aliases,
                ]),
            ),
            ...profile.cases.flatMap(item => item.technologies),
        ].flatMap(keysOf),
    )
    const baseKeys = new Set(
        [
            ...baseCv.skillRows.flatMap(row => row.items),
            ...profile.cases.filter(item => printed.has(item.id)).flatMap(item => item.technologies),
        ].flatMap(keysOf),
    )
    const technologies = vacancy.skills.filter(skill => skill.kind === 'technology')
    const has = (keys: Set<string>, skill: (typeof technologies)[number]) =>
        keys.has(techKey(skill.canonical)) || keys.has(techKey(skill.name))
    const missingSkills = technologies
        .filter(skill => skill.required && !has(profileKeys, skill))
        .map(skill => skill.canonical)
    const missingNiceSkills = technologies
        .filter(skill => !skill.required && !has(profileKeys, skill))
        .map(skill => skill.canonical)
    const baseMissing = technologies
        .filter(skill => skill.required && !has(baseKeys, skill))
        .map(skill => skill.canonical)
    // A must is covered by the base CV when a printed case closes it, or when it is at least partly shown and the
    // base CV names every technology it asks for (the owner's "every must skill is in the CV").
    const technologiesOf = new Map(
        vacancy.requirementItems.map(item => [
            item.id,
            item.technologies,
        ]),
    )
    const namedInBase = (id: string) => {
        const named = technologiesOf.get(id) ?? []
        return named.length > 0 && named.every(name => keysOf(name).some(key => baseKeys.has(key)))
    }
    const uncovered = requirements
        .filter(
            item =>
                item.importance === 'must'
                && !item.soft
                && !(item.coverage === 'closed' && item.inBaseCv)
                && !(item.coverage === 'partial' && namedInBase(item.id)),
        )
        .map(item => item.id)
    const coversMusts = uncovered.length === 0 && baseMissing.length === 0

    // Red flags: the facts code can check itself, then the model's.
    const redFlags: MatchResult['redFlags'] = []
    const facts = profile.applicationFacts
    const formats = facts?.workFormats ?? []
    if (
        (vacancy.remote === 'onsite' || vacancy.remote === 'hybrid')
        && !formats.includes(vacancy.remote)
        && !(facts?.relocation?.willing ?? false)
    )
        redFlags.push({
            kind: 'office',
            text: `The work is ${vacancy.remote}; the profile works ${formats.join(', ') || 'remotely'} and does not relocate.`,
            quote: vacancy.location,
            by: 'code',
        })
    const pay = vacancy.salary
    const top = pay?.max ?? pay?.min ?? null
    const perMonth = pay?.period ? MONTHS[pay.period] : undefined
    if (pay && top !== null && pay.currency && perMonth !== undefined) {
        const minimum = facts?.salary.find(
            item => item.currency.toUpperCase() === pay.currency?.toUpperCase() && MONTHS[item.period] !== undefined,
        )
        if (minimum) {
            const wanted = minimum.amount * (MONTHS[minimum.period] ?? 1)
            const offered = top * perMonth
            if (offered < wanted)
                redFlags.push({
                    kind: 'salary',
                    text: `At most ${top} ${pay.currency} a ${pay.period}, below the minimum of ${minimum.amount} ${minimum.currency} a ${minimum.period}.`,
                    quote: null,
                    by: 'code',
                })
        }
    }
    for (const flag of answer.redFlags) {
        if (flag.kind === 'office' && redFlags.some(item => item.kind === 'office')) continue
        if (flag.kind === 'salary' && redFlags.some(item => item.kind === 'salary')) continue
        redFlags.push({
            ...flag,
            by: 'model',
        })
    }

    let group: Group
    let groupRule: string
    const ruling = redFlags.find(flag => RULING_OUT.has(flag.kind))
    if (ruling) {
        group = 'D'
        groupRule = `D: a red flag rules it out (${ruling.kind})`
    } else if (techKey(vacancy.primaryTech ?? '') === 'python') {
        group = 'C'
        groupRule = 'C: the primary technology is Python'
    } else if (coversMusts && redFlags.length === 0) {
        group = 'A'
        groupRule = 'A: the base CV closes every must requirement and names every required technology, no red flags'
    } else {
        group = 'B'
        groupRule = coversMusts
            ? 'B: the base CV covers the musts, but there are red flags'
            : `B: the base CV does not cover ${[
                  ...uncovered,
                  ...baseMissing,
              ].join(', ')}`
    }

    return {
        formatVersion: MATCH_FORMAT_VERSION,
        requirements: requirements.map(({ soft: _soft, ...item }) => item),
        counts,
        score: Math.round(score * 1000) / 1000,
        fit,
        missingSkills,
        missingNiceSkills,
        baseCv: {
            withAiOnly: baseCv.withAiOnly,
            coversMusts,
            uncovered,
            missingSkills: baseMissing,
        },
        redFlags,
        group,
        groupRule,
        modelGroup: answer.group,
        modelGroupReason: answer.groupReason,
        summary: answer.summary,
        corrections,
    }
}
