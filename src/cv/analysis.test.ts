import { describe, expect, it } from 'vitest'
import { aiProfile, exampleCase } from '../../test/fixtures/cv-profile.js'
import { type Analysis, analysisFromMatch, decideAiRole, planEmployments, tailoredEmployments } from './analysis.js'
import { tailoredSummarySource } from './compose.js'

const analysis = (aiRole: boolean, extra: Partial<Analysis> = {}): Analysis => ({
    vacancyKind: 'specific',
    vacancyKindReason: '',
    aiRole,
    aiRoleReason: '',
    withAiOnly: aiRole,
    requirements: [
        {
            id: 'R1',
            text: 'PostgreSQL in production',
            importance: 'must',
            categories: [
                'BE',
            ],
            technologies: [
                'PostgreSQL',
            ],
        },
    ],
    matches: [],
    ...extra,
})

describe('the AI-role rule (D-115)', () => {
    it.each([
        [
            'Forward Deployed Engineer',
            true,
        ],
        [
            'Senior LLM Engineer',
            true,
        ],
        [
            'Applied AI Engineer',
            true,
        ],
        [
            'Senior AI Full-Stack Engineer',
            true,
        ],
        [
            'Senior Full-Stack Engineer',
            false,
        ],
        [
            'Backend Engineer (Node.js)',
            false,
        ],
        [
            'Frontend Developer, AI-assisted team',
            false,
        ],
    ])('reads the title %j as an AI role: %s', (title, ai) => {
        expect(decideAiRole(title, false)).toBe(ai)
    })

    it("takes the model's decision for a title that does not say it", () => {
        expect(decideAiRole('Software Engineer', true)).toBe(true)
    })

    it('leaves the AI-only employment, summary paragraph and their cases out of a regular role', () => {
        const profile = aiProfile()
        expect(tailoredEmployments(profile, false).map(item => item.id)).toEqual([
            'acme',
        ])
        expect(tailoredEmployments(profile, true).map(item => item.id)).toEqual([
            'acme',
            'signal',
        ])
        expect(tailoredSummarySource(profile, false).map(item => item.id)).toEqual([
            'profile',
        ])
        expect(tailoredSummarySource(profile, true).map(item => item.id)).toEqual([
            'profile',
            'ai_tools',
        ])
        const regular = planEmployments(profile, 'Backend Engineer', analysis(false))
        expect(regular.flatMap(plan => plan.ranked.map(entry => entry.item.id))).not.toContain('t1')
        const ai = planEmployments(profile, 'LLM Engineer', analysis(true))
        expect(ai.find(plan => plan.employment.id === 'signal')?.suggested).toEqual([
            't1',
        ])
    })
})

describe('the analysis', () => {
    it('takes the requirements of the vacancy and the cases of the match', () => {
        const profile = aiProfile()
        const analysis = analysisFromMatch(
            {
                kind: 'specific',
                kindReason: 'A backend role.',
                title: 'Backend Engineer',
                aiRole: false,
                aiRoleReason: 'No AI.',
                aiRequirements: true,
                requirementItems: [
                    {
                        id: 'R1',
                        text: 'PostgreSQL',
                        importance: 'must',
                        categories: [
                            'BE',
                            'DB',
                        ],
                        technologies: [
                            'PostgreSQL',
                        ],
                    },
                    {
                        id: 'R2',
                        text: 'Kafka',
                        importance: 'preferred',
                        categories: [],
                        technologies: [
                            'Kafka',
                        ],
                    },
                ],
            },
            {
                requirements: [
                    {
                        id: 'R1',
                        coverage: 'closed',
                        caseIds: [
                            'c2',
                            'c2',
                            'gone',
                        ],
                    },
                    {
                        id: 'R2',
                        coverage: 'partial',
                        caseIds: [
                            'c1',
                        ],
                    },
                    {
                        id: 'R9',
                        coverage: 'closed',
                        caseIds: [
                            'c1',
                        ],
                    },
                ],
            },
            profile.cases,
        )
        expect(analysis.requirements.map(item => item.categories)).toEqual([
            [
                'BE',
            ],
            [],
        ])
        expect(analysis.matches).toEqual([
            {
                requirementId: 'R1',
                caseId: 'c2',
                match: 1,
                claimIds: [],
            },
            {
                requirementId: 'R2',
                caseId: 'c1',
                match: 0.5,
                claimIds: [],
            },
        ])
        // The AI-only parts follow the AI requirements, the AI role the parser or the title.
        expect(analysis.withAiOnly).toBe(true)
        expect(analysis.aiRole).toBe(false)
    })

    it('ranks the evidenced case first, the target capped by the candidates, one per group, a limited case only when named', () => {
        const profile = aiProfile()
        profile.cases.push(
            exampleCase('c3', 'acme', {
                achievementGroup: 'c2',
            }),
        )
        const [acme] = planEmployments(
            profile,
            'Backend Engineer',
            analysis(false, {
                matches: [
                    {
                        requirementId: 'R1',
                        caseId: 'c2',
                        match: 1,
                        claimIds: [],
                    },
                ],
            }),
        )
        expect(acme?.ranked[0]?.item.id).toBe('c2')
        // The quota's 5 capped by the two eligible cases.
        expect(acme?.quota).toEqual({
            min: 2,
            target: 2,
        })
        // c3 shares c2's group; c1 competes only when the vacancy mentions performance.
        expect(acme?.suggested).toEqual([
            'c2',
        ])
        expect(acme?.ranked.map(entry => entry.item.id)).toEqual([
            'c2',
            'c3',
        ])
        const named = planEmployments(
            profile,
            'Backend Engineer',
            analysis(false, {
                requirements: [
                    {
                        id: 'R1',
                        text: 'Web performance',
                        importance: 'must',
                        categories: [
                            'PF',
                        ],
                        technologies: [],
                    },
                ],
            }),
        )
        expect(named[0]?.suggested).toContain('c1')
    })

    it("ranks a case listing the vacancy's main stack above an equal one that does not", () => {
        const profile = aiProfile()
        profile.cases = [
            exampleCase('n1', 'acme', {
                technologies: [
                    'Node.js',
                ],
            }),
            exampleCase('p1', 'acme', {
                technologies: [
                    'Python (FastAPI)',
                ],
            }),
        ]
        const [acme] = planEmployments(
            profile,
            'Backend Engineer',
            analysis(false, {
                requirements: [
                    {
                        id: 'R1',
                        text: 'Python and FastAPI',
                        importance: 'must',
                        categories: [
                            'BE',
                        ],
                        technologies: [
                            'Python',
                            'FastAPI',
                        ],
                    },
                ],
            }),
        )
        expect(acme?.ranked.map(entry => entry.item.id)).toEqual([
            'p1',
            'n1',
        ])
    })
})
