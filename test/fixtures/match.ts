import type { Vacancy } from '../../src/vacancy/vacancy-format.js'

/** An invented vacancy in the single format. */
export const vacancy = (overrides: Partial<Vacancy> = {}): Vacancy => ({
    formatVersion: 3,
    promptVersion: 4,
    kind: 'specific',
    kindReason: 'One role with concrete requirements.',
    title: 'Senior Backend Engineer',
    company: 'Example Labs',
    companyDescription: 'Example Labs builds tools for logistics teams.',
    seniority: 'senior',
    language: 'en',
    role: 'backend',
    primaryTech: 'TypeScript',
    aiRole: false,
    aiRoleReason: 'A backend role.',
    aiRequirements: false,
    location: 'Europe',
    remote: 'remote',
    regions: [
        'EU',
    ],
    employmentType: 'full-time',
    salary: null,
    requirementItems: [
        {
            id: 'R1',
            text: 'Build the order API in Node.js and PostgreSQL',
            importance: 'responsibility',
            categories: [
                'BE',
            ],
            technologies: [
                'Node.js',
                'PostgreSQL',
            ],
            quote: 'Build the order API in Node.js and Postgres',
        },
        {
            id: 'R2',
            text: '5+ years of TypeScript in production',
            importance: 'must',
            categories: [
                'BE',
            ],
            technologies: [
                'TypeScript',
            ],
            quote: '5+ years of TypeScript in production',
        },
    ],
    skills: [
        {
            name: 'TypeScript',
            canonical: 'TypeScript',
            required: true,
            kind: 'technology',
            oneOf: null,
        },
        {
            name: 'Postgres',
            canonical: 'PostgreSQL',
            required: true,
            kind: 'technology',
            oneOf: null,
        },
        {
            name: 'Distributed systems',
            canonical: 'Distributed systems',
            required: false,
            kind: 'keyword',
            oneOf: null,
        },
    ],
    requirements: [
        '5+ years of TypeScript in production',
    ],
    responsibilities: [
        'Build the order API',
    ],
    niceToHave: [],
    tags: [
        'logistics',
        'b2b',
    ],
    applyChannels: [
        {
            kind: 'form',
            value: 'The form on the page',
        },
    ],
    summary: 'Example Labs is hiring a senior backend engineer for its order API.',
    warnings: [],
    ...overrides,
})

/** The internal card of tailor-api-catalog for a vacancy. */
export const card = (id: string, version = 1, document: Vacancy = vacancy()) => ({
    vacancy: {
        id,
        version,
        state: 'open',
        title: document.title,
        company: document.company,
    },
    document,
})

/** An invented profile document with the parts matching reads. */
export const profileDocument = () => ({
    career: {
        headline: 'Backend Engineer',
        careerStartYear: 2018,
    },
    employments: [
        {
            id: 'acme',
            company: {
                name: 'Acme Freight',
            },
            title: 'Senior Backend Engineer',
            start: '2021-01',
            end: null,
            aiOnly: false,
        },
    ],
    cases: [
        {
            id: 'A1',
            employmentId: 'acme',
            title: 'Order API on Node.js and PostgreSQL',
            primaryTheme: 'backend',
            technologies: [
                'TypeScript',
                'Node.js',
                'PostgreSQL',
            ],
            capabilities: [
                {
                    id: 'api',
                    name: 'API design',
                },
            ],
            keyClaims: [
                {
                    id: 'k1',
                    text: 'Built the order API used by 40 depots.',
                },
            ],
            metricClaims: [],
            active: true,
        },
    ],
    skills: [
        {
            label: 'Backend',
            aiOnly: false,
            items: [
                {
                    name: 'TypeScript',
                    aliases: [],
                },
                {
                    name: 'PostgreSQL',
                    aliases: [],
                },
            ],
        },
    ],
    languages: [
        {
            code: 'en',
            name: 'English',
            level: 'C1',
        },
    ],
    applicationFacts: {
        workFormats: [
            'remote',
        ],
        relocation: {
            willing: false,
            destinations: [],
        },
        salary: [
            {
                amount: 5000,
                currency: 'EUR',
                period: 'month',
            },
        ],
    },
    person: {
        names: [
            {
                firstName: 'Ada',
                lastName: 'Example',
            },
        ],
        email: 'ada@example.com',
    },
})

/** The base CV of that profile. */
export const baseCv = (version: number, withAiOnly: boolean) => ({
    version,
    withAiOnly,
    employments: [
        {
            id: 'acme',
            company: 'Acme Freight',
            title: 'Senior Backend Engineer',
            aiOnly: false,
            caseIds: [
                'A1',
            ],
        },
    ],
    caseIds: [
        'A1',
    ],
    skillRows: [
        {
            label: 'Backend',
            aiOnly: false,
            items: [
                'TypeScript',
                'PostgreSQL',
            ],
        },
    ],
})

/** A model answer for that vacancy and profile. */
export const modelAnswer = () => ({
    requirements: [
        {
            id: 'R1',
            coverage: 'closed',
            caseIds: [
                'A1',
            ],
            why: 'A1 is the same work: an order API on Node.js and PostgreSQL.',
        },
        {
            id: 'R2',
            coverage: 'closed',
            caseIds: [
                'A1',
            ],
            why: 'TypeScript in production since 2021, and the career since 2018.',
        },
    ],
    redFlags: [],
    group: 'A',
    groupReason: 'Every must requirement is shown by a case.',
    summary: 'The order API case matches the role closely.',
})
