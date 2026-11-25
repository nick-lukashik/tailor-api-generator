import { describe, expect, it } from 'vitest'
import { checkOutcome, toCheck, toRecheck } from './bullet-check.js'

const draft = (caseId: string, sourced = false) => ({
    caseId,
    full: `${caseId} full.`,
    compact: `${caseId} compact.`,
    minimal: `${caseId} minimal.`,
    sourced,
})

const rewrite = {
    full: 'Rewritten full.',
    compact: 'Rewritten compact.',
    minimal: 'Rewritten minimal.',
}

describe('the bullet check (D-153)', () => {
    const drafts = [
        draft('a'),
        draft('b'),
        draft('c'),
        draft('s', true),
    ]
    const first = {
        bullets: [
            {
                caseId: 'a',
                supported: true,
                problems: [],
                rewrite: null,
            },
            {
                caseId: 'b',
                supported: false,
                problems: [
                    'team size',
                ],
                rewrite,
            },
            {
                caseId: 'c',
                supported: false,
                problems: [
                    '40% is not in the case',
                ],
                rewrite: null,
            },
        ],
    }

    it('checks only bullets that are not the case’s text, and rechecks only rewrites', () => {
        expect(toCheck(drafts).map(item => item.caseId)).toEqual([
            'a',
            'b',
            'c',
        ])
        expect(toRecheck(first, drafts)).toEqual([
            {
                caseId: 'b',
                ...rewrite,
            },
        ])
    })

    it('keeps a rewrite that holds, prints the case’s text otherwise', () => {
        const held = checkOutcome(drafts, [
            first,
            {
                bullets: [
                    {
                        caseId: 'b',
                        supported: true,
                        problems: [],
                        rewrite: null,
                    },
                ],
            },
        ])
        expect(held.overrides).toEqual({
            b: rewrite,
            c: null,
        })
        expect(
            held.check.flagged.map(item => [
                item.caseId,
                item.outcome,
            ]),
        ).toEqual([
            [
                'b',
                'rewritten',
            ],
            [
                'c',
                'case_text',
            ],
        ])
        expect(held.check).toMatchObject({
            rounds: 2,
            checked: 3,
        })
        const failed = checkOutcome(drafts, [
            first,
            {
                bullets: [
                    {
                        caseId: 'b',
                        supported: false,
                        problems: [
                            'still',
                        ],
                        rewrite: null,
                    },
                ],
            },
        ])
        expect(failed.overrides).toEqual({
            b: null,
            c: null,
        })
    })

    it('changes nothing without an answer, and ignores bullets it was not asked about', () => {
        expect(checkOutcome(drafts, []).overrides).toEqual({})
        expect(
            checkOutcome(drafts, [
                {
                    bullets: [
                        {
                            caseId: 'zz',
                            supported: false,
                            problems: [],
                            rewrite: null,
                        },
                    ],
                },
            ]).overrides,
        ).toEqual({})
    })
})
