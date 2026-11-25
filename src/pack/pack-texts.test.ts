import { describe, expect, it } from 'vitest'
import { applyCheck, clip, finishTexts, withLink } from './pack-texts.js'

const answer = {
    coverLetter: 'I am {name}. I built order APIs.\n\n{signature}',
    emailSubject: 'Backend role — order APIs',
    emailBody: 'Hi, I am {name}.\n\n{cvUrl}\n\n{signature}',
    telegram: 'Hi. Order APIs, 3 months to profit. CV: {cvUrl}. Who should I talk to?',
    linkedin: 'Hi. Order APIs. {cvUrl}',
    answers: [
        {
            key: 'q',
            answer: 'I led a team of 12.',
            bankAnswerId: null,
        },
    ],
}

describe('the pack texts', () => {
    it('writes in the name, signature and link, without long dashes', () => {
        const texts = finishTexts(answer, {
            cvUrl: 'https://cv.example.com/a/CV.pdf',
            name: 'Alex',
            signature: 'Alex Example',
        })
        expect(texts.coverLetter.text).toBe('I am Alex. I built order APIs.\n\nAlex Example')
        expect(texts.emailSubject.text).toBe('Backend role, order APIs')
        expect(texts.emailBody.text).toContain('https://cv.example.com/a/CV.pdf')
        expect(texts.telegram.text).toContain('CV: https://cv.example.com/a/CV.pdf.')
    })

    it('drops the link line without a CV, and never cuts the link', () => {
        expect(withLink('Hi.\n\n{cvUrl}\n\nAlex', null, 100, true)).toBe('Hi.\n\nAlex')
        const long = withLink(`${'word '.repeat(80)}{cvUrl}`, 'https://cv.example.com/x.pdf', 120, true)
        expect(long.endsWith('\n\nhttps://cv.example.com/x.pdf')).toBe(true)
        expect(long.length).toBeLessThanOrEqual(120)
        expect(clip('One. Two three four.', 8)).toBe('One.')
    })

    it('takes a rewrite that holds, warns on a text flagged twice, empties an answer flagged twice', () => {
        const first = {
            items: [
                {
                    target: 'telegram',
                    supported: false,
                    problems: [
                        '3 months is not the profit figure',
                    ],
                    rewrite: 'Hi. Order APIs. CV: {cvUrl}. Who should I talk to?',
                },
                {
                    target: 'coverLetter',
                    supported: false,
                    problems: [
                        'invented employer',
                    ],
                    rewrite: 'I am {name}.\n\n{signature}',
                },
                {
                    target: 'answer:q',
                    supported: false,
                    problems: [
                        'team of 12',
                    ],
                    rewrite: 'I led the delivery.',
                },
            ],
        }
        const second = {
            items: [
                {
                    target: 'telegram',
                    supported: true,
                    problems: [],
                    rewrite: null,
                },
                {
                    target: 'coverLetter',
                    supported: false,
                    problems: [
                        'still invented',
                    ],
                    rewrite: null,
                },
                {
                    target: 'answer:q',
                    supported: false,
                    problems: [
                        'still',
                    ],
                    rewrite: null,
                },
            ],
        }
        const result = applyCheck(
            answer,
            [
                first,
                second,
            ],
            5,
        )
        expect(result.answer.telegram).toBe('Hi. Order APIs. CV: {cvUrl}. Who should I talk to?')
        expect(result.answer.coverLetter).toBe('I am {name}.\n\n{signature}')
        expect(result.answer.answers[0]?.answer).toBe('')
        expect(result.warnings).toEqual([
            {
                target: 'coverLetter',
                problems: [
                    'still invented',
                ],
            },
        ])
        expect(result.record.flagged.map(item => item.outcome)).toEqual([
            'rewritten',
            'kept_with_warning',
            'emptied',
        ])
    })
})
