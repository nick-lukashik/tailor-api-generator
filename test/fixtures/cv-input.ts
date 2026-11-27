import type { CvInput } from '../../src/contracts/upstream.js'

/*
 * A test data builder: a CV input of tailor-api-profile (`GET
 * /internal/profiles/:userId/cv-input`) from a partial profile of invented
 * data, every field the partial leaves out set as an empty profile has it.
 * Typed by the profile's contract; no copy of its schema.
 */

// biome-ignore lint/suspicious/noExplicitAny: a builder of loose test data, typed by its result.
type Loose = any

const RATINGS = [
    'FE',
    'BE',
    'AR',
    'RE',
    'PF',
    'QA',
    'SE',
    'OW',
    'EE',
    'CO',
    'UX',
    'AI',
]

const fullCase = (item: Loose) => ({
    projectId: null,
    primaryTheme: '',
    secondaryThemes: [],
    achievementGroup: '',
    technologies: [],
    capabilities: [],
    keyClaims: [],
    metricClaims: [],
    whenVacancyMentions: [],
    active: true,
    ...item,
    variants: item.variants ?? {
        full: `${item.title}.`,
        compact: `${item.title}.`,
        minimal: `${item.title}.`,
    },
    categoryRatings: Object.fromEntries(
        RATINGS.map(id => [
            id,
            item.categoryRatings?.[id] ?? 0,
        ]),
    ),
})

const fullEmployment = (item: Loose) => ({
    kind: 'job',
    end: null,
    location: '',
    order: 0,
    fixedBullets: [],
    projects: [],
    ...item,
    start: item.start ?? '2020-01',
    company: {
        domain: '',
        industry: '',
        size: '',
        description: '',
        ...(typeof item.company === 'string'
            ? {
                  name: item.company,
              }
            : item.company),
    },
})

/** What the profile resolves an empty base CV to: per employment by `order`, its active cases up to the quota, one per group. */
function resolvedBase(employments: Loose[], cases: Loose[]) {
    const groups = new Set<string>()
    return [
        ...employments,
    ]
        .sort((a, b) => a.order - b.order)
        .map(employment => {
            const target = employment.quota?.general.target ?? Number.POSITIVE_INFINITY
            const picked: Loose[] = []
            for (const item of cases) {
                if (picked.length >= target || item.employmentId !== employment.id || !item.active) continue
                if (item.achievementGroup && groups.has(item.achievementGroup)) continue
                if (item.achievementGroup) groups.add(item.achievementGroup)
                picked.push(item)
            }
            return {
                employmentId: employment.id,
                cases: picked,
            }
        })
}

export function cvInput(document: Loose, version = 1): CvInput {
    const employments = (document.employments ?? []).map(fullEmployment)
    const cases = (document.cases ?? []).map(fullCase)
    const skills = (document.skills ?? []).map((row: Loose) => ({
        ...row,
        items: row.items.map((item: Loose) => ({
            aliases: [],
            core: false,
            ...item,
        })),
    }))
    const career = {
        headline: '',
        targetRoles: [],
        stackLine: '',
        ...document.career,
    }
    const names = document.person?.names ?? []
    const english = names.find((item: Loose) => item.locale === 'en') ?? names[0]
    const base = document.baseCv ?? {}
    // A resolved base CV (a CV input passed again) keeps what it says; a document's base CV is built when it has anything.
    const built = base.selection
        ? base.selection === 'baseCv'
        : Boolean(base.employments?.length || base.title || base.summary || base.skillRows?.length)
    const byId = new Map(
        cases.map((item: Loose) => [
            item.id,
            item,
        ]),
    )
    return {
        profileVersion: version,
        person: {
            name: english ? `${english.firstName} ${english.lastName ?? ''}`.trim() : '',
            headline: career.targetRoles[0]?.headline ?? career.headline,
            names: names.map((item: Loose) => ({
                lastName: '',
                ...item,
            })),
            signatures: [],
            links: [],
            citizenship: [],
            residence: [],
            ...document.person,
            location: {
                city: '',
                country: '',
                timezone: '',
                ...document.person?.location,
            },
        },
        career,
        employments,
        cases,
        skills,
        education: {
            degrees: [],
            certificates: [],
            ...document.education,
        },
        languages: (document.languages ?? []).map((item: Loose) => ({
            note: '',
            ...item,
        })),
        summary: (document.summary ?? []).map((item: Loose) => ({
            full: '',
            compact: '',
            ...item,
        })),
        story: {
            aboutMe: '',
            careerPath: [],
            personal: [],
            motivation: '',
            ...document.story,
        },
        baseCv: {
            selection: built ? 'baseCv' : 'profile',
            title: (built && base.title) || career.targetRoles[0]?.headline || career.headline,
            stackLine: (built && base.stackLine) || career.stackLine,
            summary:
                built && base.summary
                    ? Array.isArray(base.summary)
                        ? base.summary
                        : String(base.summary)
                              .split(/\n\s*\n/)
                              .filter(Boolean)
                    : (document.summary ?? []).map((item: Loose) => item.full),
            employments: built
                ? (base.employments ?? []).map((item: Loose) => ({
                      employmentId: item.employmentId,
                      cases: (item.caseIds ?? item.cases.map((entry: Loose) => entry.id))
                          .map((id: string) => byId.get(id))
                          .filter(Boolean),
                  }))
                : resolvedBase(employments, cases),
            skillRows:
                (built && base.skillRows)
                || skills.map((row: Loose) => ({
                    label: row.label,
                    items: row.items.map((item: Loose) => item.name),
                })),
        },
        cvRules: {
            prompt: '',
            title: '',
            skillRows: '',
            fillPages: false,
            ...document.cvRules,
        },
        settings: {
            maxPages: 2,
            template: 'minimal-violet',
            font: '',
            cvLocale: 'en',
            factsMode: 'strict',
            cvShowLocation: true,
            cvShowPhone: true,
            ...document.settings,
            promptAdditions: {
                cv: '',
                letters: '',
                ...document.settings?.promptAdditions,
            },
        },
        answers: (document.answers ?? []).map((item: Loose) => ({
            short: '',
            tags: [],
            ...item,
        })),
        voice: {
            rules: [],
            stopPhrases: [],
            templates: [],
            samples: [],
            ...document.voice,
        },
        applicationFacts: {
            workFormats: [],
            salary: [],
            contract: '',
            usTaxForm: '',
            eeo: 'prefer_not_to_say',
            ...document.applicationFacts,
            workAuthorization: {
                byCountry: [],
                ...document.applicationFacts?.workAuthorization,
            },
            relocation: {
                destinations: [],
                ...document.applicationFacts?.relocation,
            },
        },
    } as CvInput
}
