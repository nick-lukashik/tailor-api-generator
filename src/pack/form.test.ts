import { describe, expect, it } from 'vitest'
import { aiProfile } from '../../test/fixtures/cv-profile.js'
import type { ApplyField } from '../vacancy/apply-form.js'
import { cleanAnswer, formAnswers, handleOf, planForm, standardAnswer } from './form.js'

const field = (key: string, label: string, extra: Partial<ApplyField> = {}): ApplyField => ({
    key,
    label,
    type: 'text',
    required: true,
    ...extra,
})

const profile = () => {
    const document = aiProfile()
    document.applicationFacts.workAuthorization.needsSponsorship = false
    document.applicationFacts.salary = [
        {
            amount: 5000,
            currency: 'USD',
            period: 'month',
            contract: '',
        },
    ]
    document.applicationFacts.noticePeriodWeeks = 2
    document.applicationFacts.workFormats = [
        'remote',
    ]
    document.answers = [
        {
            id: 'why-company',
            questionClass: 'motivation.company',
            locale: 'en',
            text: 'Because the product is used by developers every day.',
            short: '',
            tags: [],
        },
    ]
    return document
}

describe('the apply form by code', () => {
    it('answers contacts from the person and facts from applicationFacts', () => {
        const document = profile()
        expect(standardAnswer(field('first_name', 'First Name'), document)).toMatchObject({
            answer: 'Alex',
            source: 'profile',
        })
        expect(standardAnswer(field('email', 'Email'), document)?.answer).toBe('alex@example.com')
        expect(
            standardAnswer(
                field('q1', 'Will you now or in the future require visa sponsorship?', {
                    type: 'select',
                    options: [
                        'Yes',
                        'No',
                    ],
                }),
                document,
            ),
        ).toMatchObject({
            answer: 'No',
            source: 'facts',
        })
        expect(standardAnswer(field('q2', 'What are your salary expectations?'), document)?.answer).toBe(
            '5,000 USD per month',
        )
        expect(standardAnswer(field('q3', 'Notice period'), document)?.answer).toBe('2 weeks')
        expect(
            standardAnswer(
                field('q4', 'Gender', {
                    type: 'select',
                    options: [
                        'Male',
                        'Female',
                        'Decline to self-identify',
                    ],
                }),
                document,
            )?.answer,
        ).toBe('Decline to self-identify')
        expect(
            standardAnswer(
                field('cv', 'Resume/CV', {
                    type: 'file',
                }),
                document,
            )?.source,
        ).toBe('file')
    })

    it('answers the newer kinds of fields from the profile, and leaves consents and addresses to the person', () => {
        const document = profile()
        const answer = (label: string, extra: Partial<ApplyField> = {}) =>
            standardAnswer(field('q', label, extra), document)
        expect(answer('Which location and timezone will you be working from?')?.answer).toBe(
            'Example City, Exampleland, UTC+4',
        )
        expect(answer('Please provide your full legal birth name (as seen on government-issued ID)')?.answer).toBe(
            'Alex Example',
        )
        expect(answer('Please provide full mailing address (permanent & shipping)')?.source).toBe('missing')
        expect(
            answer('I have read the Candidates Privacy Policy.', {
                type: 'select',
                options: [
                    'Yes',
                ],
            }),
        ).toMatchObject({
            answer: '',
            source: 'missing',
        })
        expect(answer('Please use USD/monthly and indicate Gross or Net.')?.answer).toBe('5,000 USD per month')
        expect(answer('Current company')?.answer).toBe('Acme Example')
        // A yes/no question about mobile apps is not the phone field.
        expect(
            answer('Do you have 3 years of experience building mobile applications?', {
                type: 'boolean',
            }),
        ).toBeUndefined()
    })

    it('gives the handle for a handle or username question and the link for a URL or profile one', () => {
        const document = profile()
        document.person.links = [
            {
                kind: 'github',
                url: 'https://github.com/alex-example',
                label: 'github.com/alex-example',
            },
            {
                kind: 'linkedin',
                url: 'https://www.linkedin.com/in/alex-example/',
                label: 'linkedin.com/in/alex-example',
            },
        ]
        const answer = (label: string) => standardAnswer(field('q', label), document)?.answer
        expect(answer('GitHub handle?')).toBe('alex-example')
        expect(answer('GitHub username')).toBe('alex-example')
        expect(answer('LinkedIn handle')).toBe('alex-example')
        expect(answer('GitHub URL')).toBe('https://github.com/alex-example')
        expect(answer('GitHub profile')).toBe('https://github.com/alex-example')
        expect(answer('Link to your GitHub username')).toBe('https://github.com/alex-example')
        expect(answer('LinkedIn')).toBe('https://www.linkedin.com/in/alex-example/')
        expect(handleOf('')).toBe('')
        expect(handleOf('github.com/alex-example/')).toBe('alex-example')
        expect(handleOf('https://example.com/')).toBe('https://example.com/')
    })

    it('never guesses a fact the profile lacks', () => {
        const document = profile()
        expect(
            standardAnswer(
                field('q', 'Are you legally authorized to work in the United States?', {
                    type: 'boolean',
                }),
                document,
            ),
        ).toMatchObject({
            answer: '',
            source: 'missing',
            questionClass: 'work_authorization',
        })
    })

    it('takes a kept answer from the bank and leaves the rest to the model', () => {
        const document = profile()
        const form = {
            source: 'greenhouse' as const,
            url: null,
            fields: [
                field('first_name', 'First Name'),
                field('why', 'Why do you want to work at Acme?'),
                field('hard', 'Describe a hard technical problem you solved'),
            ],
        }
        const plan = planForm(form, document, 'en')
        expect(plan.questions.map(question => question.key)).toEqual([
            'hard',
        ])
        const answers = formAnswers(form, document, plan, [
            {
                key: 'hard',
                answer: 'Duplicate callbacks — fixed with idempotency keys.',
                bankAnswerId: null,
            },
        ])
        expect(
            answers.map(item => [
                item.key,
                item.source,
                item.answer,
            ]),
        ).toEqual([
            [
                'first_name',
                'profile',
                'Alex',
            ],
            [
                'why',
                'bank',
                'Because the product is used by developers every day.',
            ],
            [
                'hard',
                'generated',
                'Duplicate callbacks, fixed with idempotency keys.',
            ],
        ])
        expect(answers[1]?.bankAnswerId).toBe('why-company')
    })

    it('keeps a choice to the field’s own options', () => {
        const select = field('s', 'Level', {
            type: 'select',
            options: [
                'Junior',
                'Senior',
            ],
        })
        expect(cleanAnswer(select, 'senior')).toBe('Senior')
        expect(cleanAnswer(select, 'Principal')).toBe('')
    })
})
