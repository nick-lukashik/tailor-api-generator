import { describe, expect, it } from 'vitest'
import { cvInput } from '../../test/fixtures/cv-input.js'
import type { BaseCv } from '../clients/profile.client.js'
import type { ProfileDocument, Vacancy } from '../contracts/upstream.js'
import { FamilyIndex } from '../vacancy/families.js'
import { evaluate, MatchIncomplete, techKey } from './evaluate.js'
import type { ModelMatch } from './match-format.js'

const vacancy = (overrides: Partial<Vacancy> = {}): Vacancy =>
    ({
        title: 'Senior Backend Engineer',
        company: 'Example Labs',
        primaryTech: 'TypeScript',
        remote: 'remote',
        location: 'Europe',
        salary: null,
        aiRequirements: false,
        requirementItems: [
            {
                id: 'R1',
                text: '5+ years of Node.js',
                importance: 'must',
                categories: [
                    'BE',
                ],
                technologies: [
                    'Node.js',
                ],
                quote: '5+ years of Node.js',
                families: [],
            },
            {
                id: 'R2',
                text: 'Kafka in production',
                importance: 'must',
                categories: [
                    'BE',
                ],
                technologies: [
                    'Kafka',
                ],
                quote: 'Kafka in production',
                families: [],
            },
            {
                id: 'R3',
                text: 'Great communication',
                importance: 'must',
                categories: [
                    'CO',
                ],
                technologies: [],
                quote: 'Great communication',
                families: [],
            },
            {
                id: 'R4',
                text: 'Kubernetes is a plus',
                importance: 'preferred',
                categories: [
                    'RE',
                ],
                technologies: [
                    'Kubernetes',
                ],
                quote: 'Kubernetes is a plus',
                families: [],
            },
        ],
        skills: [
            {
                name: 'Node',
                canonical: 'Node.js',
                required: true,
                kind: 'technology',
                oneOf: null,
                family: null,
            },
            {
                name: 'Kafka',
                canonical: 'Kafka',
                required: true,
                kind: 'technology',
                oneOf: null,
                family: null,
            },
            {
                name: 'k8s',
                canonical: 'Kubernetes',
                required: false,
                kind: 'technology',
                oneOf: null,
                family: null,
            },
            {
                name: 'Distributed systems',
                canonical: 'Distributed systems',
                required: true,
                kind: 'keyword',
                oneOf: null,
                family: null,
            },
        ],
        ...overrides,
    }) as Vacancy

const profile: ProfileDocument = cvInput({
    employments: [
        {
            id: 'acme',
            company: 'Acme',
            title: 'Engineer',
        },
    ],
    cases: [
        {
            id: 'C1',
            employmentId: 'acme',
            title: 'Order API',
            technologies: [
                'Node.js',
                'PostgreSQL',
            ],
            capabilities: [],
            keyClaims: [],
            metricClaims: [],
            active: true,
        },
        {
            id: 'C2',
            employmentId: 'acme',
            title: 'Event bus',
            technologies: [
                'RabbitMQ',
            ],
            capabilities: [],
            keyClaims: [],
            metricClaims: [],
            active: true,
        },
        {
            id: 'OLD',
            employmentId: 'acme',
            title: 'Retired',
            technologies: [],
            capabilities: [],
            keyClaims: [],
            metricClaims: [],
            active: false,
        },
    ],
    skills: [
        {
            label: 'Backend',
            items: [
                {
                    name: 'Python (FastAPI)',
                    aliases: [],
                },
                {
                    name: 'Node.js',
                    aliases: [],
                },
            ],
        },
    ],
    languages: [],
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
                amount: 4000,
                currency: 'USD',
                period: 'month',
            },
        ],
    },
})

const baseCv: BaseCv = {
    caseIds: [
        'C1',
        'C2',
    ],
    skillRows: [
        {
            label: 'Backend',
            items: [
                'Node.js',
            ],
        },
    ],
}

const answer = (overrides: Partial<ModelMatch> = {}): ModelMatch => ({
    requirements: [
        {
            id: 'R1',
            coverage: 'closed',
            caseIds: [
                'C1',
            ],
            why: 'The order API is Node.js.',
        },
        {
            id: 'R2',
            coverage: 'partial',
            caseIds: [
                'C2',
            ],
            why: 'RabbitMQ, not Kafka.',
        },
        {
            id: 'R3',
            coverage: 'partial',
            caseIds: [],
            why: 'No case shows it.',
        },
        {
            id: 'R4',
            coverage: 'missing',
            caseIds: [
                'C1',
            ],
            why: 'Nothing about Kubernetes.',
        },
    ],
    redFlags: [],
    group: 'B',
    groupReason: 'Kafka is missing.',
    summary: 'A backend fit without Kafka.',
    ...overrides,
})

describe('evaluate', () => {
    it('scores the musts, finds missing skills and gives B when the base CV lacks one', () => {
        const result = evaluate({
            answer: answer(),
            vacancy: vacancy(),
            profile,
            baseCv,
        })
        expect(result.counts).toEqual({
            must: 3,
            mustClosed: 1,
            mustPartial: 2,
            mustMissing: 0,
        })
        expect(result.score).toBe(0.667)
        expect(result.fit).toBe('partial')
        // `Node` is Node.js; Kafka is nowhere; Kubernetes is a plus; a keyword is no technology.
        expect(result.missingSkills).toEqual([
            'Kafka',
        ])
        expect(result.missingNiceSkills).toEqual([
            'Kubernetes',
        ])
        // The soft R3 does not decide the base CV; R2 is only partial.
        expect(result.baseCv).toEqual({
            coversMusts: false,
            uncovered: [
                'R2',
            ],
            missingSkills: [
                'Kafka',
            ],
        })
        expect(result.requirements[3]).toMatchObject({
            coverage: 'missing',
            caseIds: [],
        })
        expect(result.group).toBe('B')
        expect(result.modelGroup).toBe('B')
    })

    it('gives A when the base CV closes every must and names every required technology', () => {
        const result = evaluate({
            answer: answer({
                requirements: answer().requirements.map(item =>
                    item.id === 'R2'
                        ? {
                              ...item,
                              coverage: 'closed',
                          }
                        : item,
                ),
            }),
            vacancy: vacancy({
                skills: vacancy().skills.filter(skill => skill.name !== 'Kafka'),
            }),
            profile,
            baseCv,
        })
        expect(result.baseCv.coversMusts).toBe(true)
        expect(result.group).toBe('A')
        expect(result.fit).toBe('partial')
    })

    it('counts a partly shown must as covered when the base CV names every technology it asks for', () => {
        const result = evaluate({
            answer: answer({
                requirements: answer().requirements.map(item =>
                    item.id === 'R1'
                        ? {
                              ...item,
                              coverage: 'partial',
                              caseIds: [],
                          }
                        : item.id === 'R2'
                          ? {
                                ...item,
                                coverage: 'closed',
                            }
                          : item,
                ),
            }),
            vacancy: vacancy({
                skills: vacancy().skills.filter(skill => skill.name !== 'Kafka'),
            }),
            profile,
            baseCv,
        })
        // R1 asks for Node.js, which the base CV's skills name; R2 is closed by a printed case.
        expect(result.baseCv.uncovered).toEqual([])
        expect(result.group).toBe('A')
    })

    it('reads implied technologies: TypeScript is JavaScript, PostgreSQL is SQL, OAuth 2.0 is OAuth', () => {
        const result = evaluate({
            answer: answer(),
            vacancy: vacancy({
                skills: [
                    {
                        name: 'JavaScript',
                        canonical: 'JavaScript',
                        required: true,
                        kind: 'technology',
                        oneOf: null,
                        family: null,
                    },
                    {
                        name: 'SQL',
                        canonical: 'SQL',
                        required: true,
                        kind: 'technology',
                        oneOf: null,
                        family: null,
                    },
                    {
                        name: 'OAuth',
                        canonical: 'OAuth',
                        required: true,
                        kind: 'technology',
                        oneOf: null,
                        family: null,
                    },
                ],
            }),
            profile: {
                ...profile,
                skills: [
                    {
                        label: 'Backend',
                        items: [
                            {
                                name: 'OAuth 2.0',
                                aliases: [],
                                core: false,
                            },
                            {
                                name: 'TypeScript',
                                aliases: [],
                                core: false,
                            },
                        ],
                    },
                ],
            },
            baseCv,
        })
        expect(result.missingSkills).toEqual([])
    })

    it('drops case ids that do not exist and counts a closed requirement without a case as partial', () => {
        const result = evaluate({
            answer: answer({
                requirements: answer().requirements.map(item =>
                    item.id === 'R1'
                        ? {
                              ...item,
                              caseIds: [
                                  'OLD',
                                  'C9',
                              ],
                          }
                        : item,
                ),
            }),
            vacancy: vacancy(),
            profile,
            baseCv,
        })
        expect(result.requirements[0]).toMatchObject({
            coverage: 'partial',
            caseIds: [],
            inBaseCv: false,
        })
        expect(result.corrections).toEqual([
            'R1: no case OLD, C9',
            'R1: closed without a case, counted as partial',
        ])
    })

    it('refuses an answer that leaves a requirement out', () => {
        expect(() =>
            evaluate({
                answer: answer({
                    requirements: answer().requirements.slice(0, 2),
                }),
                vacancy: vacancy(),
                profile,
                baseCv,
            }),
        ).toThrow(MatchIncomplete)
    })

    it('rules out an onsite role and pay below the minimum by the facts, and marks Python as C', () => {
        const onsite = evaluate({
            answer: answer(),
            vacancy: vacancy({
                remote: 'onsite',
                location: 'Berlin',
                salary: {
                    min: 30_000,
                    max: 40_000,
                    currency: 'USD',
                    period: 'year',
                },
            }),
            profile,
            baseCv,
        })
        expect(
            onsite.redFlags.map(flag => [
                flag.kind,
                flag.by,
            ]),
        ).toEqual([
            [
                'office',
                'code',
            ],
            [
                'salary',
                'code',
            ],
        ])
        expect(onsite.group).toBe('D')
        const python = evaluate({
            answer: answer(),
            vacancy: vacancy({
                primaryTech: 'Python',
            }),
            profile,
            baseCv,
        })
        expect(python.group).toBe('C')
        expect(python.missingSkills).toEqual([
            'Kafka',
        ])
    })

    it('keeps the model’s red flags and lets a language flag stop A without ruling the posting out', () => {
        const result = evaluate({
            answer: answer({
                redFlags: [
                    {
                        kind: 'language',
                        text: 'German C1 is required.',
                        quote: 'German C1',
                    },
                ],
            }),
            vacancy: vacancy(),
            profile,
            baseCv,
        })
        expect(result.redFlags).toEqual([
            {
                kind: 'language',
                text: 'German C1 is required.',
                quote: 'German C1',
                by: 'model',
            },
        ])
        expect(result.group).toBe('B')
    })

    it.each([
        [
            'Postgres',
            'postgresql',
        ],
        [
            'Node',
            'nodejs',
        ],
        [
            'Node.js',
            'nodejs',
        ],
        [
            'k8s',
            'kubernetes',
        ],
        [
            'C#',
            'c#',
        ],
    ])('techKey %s → %s', (name, key) => {
        expect(techKey(name)).toBe(key)
    })

    it('takes alternatives as one group: any one of them is enough', () => {
        const result = evaluate({
            answer: answer(),
            vacancy: vacancy({
                skills: [
                    {
                        name: 'Kafka',
                        canonical: 'Kafka',
                        required: true,
                        kind: 'technology',
                        oneOf: 'queue',
                        family: null,
                    },
                    {
                        name: 'RabbitMQ',
                        canonical: 'RabbitMQ',
                        required: true,
                        kind: 'technology',
                        oneOf: 'queue',
                        family: null,
                    },
                    {
                        name: 'SQS',
                        canonical: 'SQS',
                        required: true,
                        kind: 'technology',
                        oneOf: 'aws-queue',
                        family: null,
                    },
                    {
                        name: 'Kinesis',
                        canonical: 'Kinesis',
                        required: true,
                        kind: 'technology',
                        oneOf: 'aws-queue',
                        family: null,
                    },
                ],
            }),
            profile,
            baseCv,
        })
        // RabbitMQ is in a case: the queue group is there; neither SQS nor Kinesis is.
        expect(result.missingSkills).toEqual([
            'SQS or Kinesis',
        ])
    })

    it('marks an unstated work mode as something to check, which does not stop A', () => {
        const result = evaluate({
            answer: answer({
                requirements: answer().requirements.map(item =>
                    item.id === 'R2'
                        ? {
                              ...item,
                              coverage: 'closed',
                          }
                        : item,
                ),
            }),
            vacancy: vacancy({
                remote: 'unknown',
                location: 'Lisbon',
                skills: vacancy().skills.filter(skill => skill.name !== 'Kafka'),
            }),
            profile,
            baseCv,
        })
        expect(result.redFlags).toEqual([
            {
                kind: 'check',
                text: 'The posting does not state the work mode; check whether remote work is possible.',
                quote: 'Lisbon',
                by: 'code',
            },
        ])
        expect(result.group).toBe('A')
    })

    it('counts a technology of the same family as the one asked for: RabbitMQ for Kafka (D-164)', () => {
        const families = new FamilyIndex(
            [
                {
                    id: 'message-broker',
                    terms: [
                        'Kafka',
                        'RabbitMQ',
                        'Amazon SQS',
                    ],
                },
            ],
            techKey,
        )
        const kafka = vacancy({
            skills: vacancy().skills.map(skill =>
                skill.name === 'Kafka'
                    ? {
                          ...skill,
                          family: 'message-broker',
                      }
                    : skill,
            ),
        })
        const result = evaluate({
            answer: answer({
                requirements: answer().requirements.map(item =>
                    item.id === 'R2'
                        ? {
                              ...item,
                              coverage: 'missing',
                              caseIds: [],
                          }
                        : item,
                ),
            }),
            vacancy: kafka,
            profile,
            baseCv,
            families,
        })
        expect(result.missingSkills).toEqual([])
        expect(result.baseCv.missingSkills).toEqual([])
        // The model left it missing; the RabbitMQ case shows a broker: partial, and the base CV prints that case.
        expect(result.requirements[1]).toMatchObject({
            id: 'R2',
            coverage: 'partial',
            caseIds: [
                'C2',
            ],
            inBaseCv: true,
        })
        expect(result.baseCv.uncovered).toEqual([])
        expect(result.corrections).toContainEqual(expect.stringContaining('R2: missing, but cases show'))
        // Without the families, Kafka stays missing.
        expect(
            evaluate({
                answer: answer(),
                vacancy: kafka,
                profile,
                baseCv,
            }).missingSkills,
        ).toEqual([
            'Kafka',
        ])
    })
})
