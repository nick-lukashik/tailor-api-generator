import { describe, expect, it } from 'vitest'
import { aiProfile, exampleCase } from '../../test/fixtures/cv-profile.js'
import { FamilyIndex } from '../vacancy/families.js'
import { cvBase } from './base-cv.js'
import { composeSkills, profileKeysOf, type TailoredJob } from './compose.js'
import { skillKey } from './skills.js'
import { enforceSubstitutions, substitutionsOf, withProfileSubstitutions } from './substitutions.js'

const index = new FamilyIndex(
    [
        {
            id: 'message-broker',
            terms: [
                'Kafka',
                'RabbitMQ',
            ],
        },
        {
            id: 'frontend-framework',
            terms: [
                'React',
                'Vue',
            ],
        },
    ],
    skillKey,
)

const profile = () => {
    const value = aiProfile()
    value.cases.push(
        exampleCase('broker', 'acme', {
            technologies: [
                'RabbitMQ',
                'Node.js',
            ],
            variants: {
                full: 'Moved order events to RabbitMQ with retries and a dead-letter queue for every consumer.',
                compact: 'Moved order events to RabbitMQ with retries.',
                minimal: 'Moved events to RabbitMQ.',
            },
        }),
    )
    return value
}

const vacancy = [
    {
        name: 'Kafka',
        family: 'message-broker',
    },
    {
        name: 'Vue',
        family: 'frontend-framework',
    },
]

describe('same-family technologies (D-164, D-173)', () => {
    it('pairs the person’s technology with the vacancy’s of the family they lack', () => {
        const person = profile()
        const pairs = substitutionsOf({
            profile: person,
            vacancy,
            index,
            profileKeys: profileKeysOf(person),
        })
        expect(pairs.cases).toContainEqual({
            caseId: 'broker',
            from: 'RabbitMQ',
            to: 'Kafka',
            family: 'message-broker',
        })
        expect(pairs.cases.every(item => item.from !== 'Node.js')).toBe(true)
        expect(pairs.profile).toEqual(
            expect.arrayContaining([
                {
                    from: 'React',
                    to: 'Vue',
                    family: 'frontend-framework',
                },
                {
                    from: 'RabbitMQ',
                    to: 'Kafka',
                    family: 'message-broker',
                },
            ]),
        )
    })

    it('replaces nothing the person has as well', () => {
        const person = profile()
        person.cases.push(
            exampleCase('kafka', 'acme', {
                technologies: [
                    'Kafka',
                ],
            }),
        )
        const pairs = substitutionsOf({
            profile: person,
            vacancy,
            index,
            profileKeys: profileKeysOf(person),
        })
        expect(pairs.cases.map(item => item.to)).not.toContain('Kafka')
    })

    it('writes Kafka in the bullet of the RabbitMQ case where the model kept RabbitMQ, and checks the rest', () => {
        const person = profile()
        const acme = person.employments.find(item => item.id === 'acme')
        if (!acme) throw new Error('no acme')
        const bullet = (caseId: string, full: string) => ({
            caseId,
            score: 1,
            sourced: false,
            variants: {
                full,
                compact: full,
                minimal: full,
            },
        })
        const jobs: TailoredJob[] = [
            {
                employment: acme,
                minBullets: 0,
                bullets: [
                    bullet('broker', 'Moved order events to RabbitMQ with retries and dead letters.'),
                    bullet('other', 'Moved order events to Kafka with retries.'),
                ],
            },
        ]
        const { jobs: checked, outcomes } = enforceSubstitutions(
            jobs,
            [
                {
                    caseId: 'broker',
                    from: 'RabbitMQ',
                    to: 'Kafka',
                    family: 'message-broker',
                },
                {
                    caseId: 'other',
                    from: 'RabbitMQ',
                    to: 'Kafka',
                    family: 'message-broker',
                },
            ],
            person,
        )
        expect(checked[0]?.bullets[0]?.variants.full).toBe('Moved order events to Kafka with retries and dead letters.')
        expect(outcomes.map(item => item.outcome)).toEqual([
            'code',
            'model',
        ])
    })

    it('prints Vue instead of React in the skill rows and the stack line', () => {
        const person = profile()
        const pairs = [
            {
                from: 'React',
                to: 'Vue',
                family: 'frontend-framework',
            },
        ]
        const rows = composeSkills({
            profile: person,
            base: cvBase(person),
            answer: [
                {
                    label: 'Frontend',
                    items: [
                        'React.js',
                    ],
                },
            ],
            vacancySkills: [
                {
                    name: 'Vue',
                    required: true,
                    kind: 'technology',
                },
            ],
            analysis: {
                requirements: [],
            },
            substitutions: pairs,
        })
        expect(rows.flatMap(row => row.items.map(item => item.name))).toEqual([
            'Vue',
        ])
        expect(withProfileSubstitutions('TypeScript · React · Node.js', pairs, person)).toBe(
            'TypeScript · Vue · Node.js',
        )
    })
})
