import { describe, expect, it } from 'vitest'
import { cvStackLine } from './master-cv.js'
import { skillKey } from './skills.js'
import { CV_TITLE_MAX, cvTitle, ruleTitle, validCvTitle } from './title.js'

const headline = 'Senior Full-Stack Engineer'

describe('the title of a tailored CV', () => {
    it("takes the model's English role name", () => {
        expect(
            cvTitle({
                proposed: ' Senior Backend Engineer (Python) ',
                vacancyTitle: 'Backend-разработчик Python (начинающий)',
                headline,
            }),
        ).toBe('Senior Backend Engineer (Python)')
    })

    it('refuses non-ASCII, entry-level and long titles', () => {
        expect(validCvTitle('Backend-разработчик Python')).toBeUndefined()
        expect(validCvTitle('Python Developer (начинающий)')).toBeUndefined()
        for (const title of [
            'Junior Python Developer',
            'Entry-Level Backend Engineer',
            'Beginner Developer',
            'Trainee Engineer',
            'Software Engineer Intern',
        ])
            expect(validCvTitle(title), title).toBeUndefined()
        expect(validCvTitle('A'.repeat(CV_TITLE_MAX + 1))).toBeUndefined()
        expect(validCvTitle('A'.repeat(CV_TITLE_MAX))).toBe('A'.repeat(CV_TITLE_MAX))
        // A word that only starts like one is fine.
        expect(validCvTitle('Internal Tools Engineer')).toBe('Internal Tools Engineer')
    })

    it("falls back to the vacancy's title when it is English, else to the profile's headline", () => {
        expect(
            cvTitle({
                proposed: 'Junior Python Developer',
                vacancyTitle: 'Senior Développeur Backend – Python',
                headline,
            }),
        ).toBe('Senior Developpeur Backend - Python')
        expect(
            cvTitle({
                proposed: 'Бэкенд-разработчик',
                vacancyTitle: 'Backend-разработчик Python (начинающий)',
                headline,
            }),
        ).toBe(headline)
        expect(
            cvTitle({
                proposed: '',
                vacancyTitle: 'Junior Backend Developer',
                headline,
            }),
        ).toBe(headline)
        expect(
            cvTitle({
                proposed: 'Senior Backend Engineer With A Very Long Title That Goes On And On',
                vacancyTitle: null,
                headline,
            }),
        ).toBe(headline)
    })
})

describe('the title by rule', () => {
    const vacancy = {
        title: 'Backend Engineer',
        seniority: null,
        role: 'backend',
        primaryTech: 'Python',
        location: 'Berlin, Germany',
        regions: [
            'EU',
        ],
    }

    it.for<
        [
            string,
            string,
        ]
    >([
        [
            'Backend Engineer, Payments',
            'Senior Backend Engineer',
        ],
        [
            'Senior Software Engineer (Remote, EU)',
            'Senior Software Engineer',
        ],
        [
            'Sr. Backend Engineer - Berlin',
            'Senior Backend Engineer',
        ],
        [
            'Staff Engineer | Remote',
            'Staff Engineer',
        ],
        [
            'Backend Engineer (Python)',
            'Senior Backend Engineer (Python)',
        ],
        [
            'Software Engineer - AI Tooling',
            'Senior Software Engineer',
        ],
        [
            'Senior Software Engineer: Assets',
            'Senior Software Engineer',
        ],
        [
            'Senior Full-Stack Engineer, Alpaca Connect',
            'Senior Full-Stack Engineer',
        ],
        [
            'Full-Stack Engineer (Backend Leaning) - Payments Engineering',
            'Senior Full-Stack Engineer (Backend Leaning)',
        ],
        [
            'Founding Engineer',
            'Founding Engineer',
        ],
        [
            'Junior Backend Developer',
            'Senior Backend Engineer (Python)',
        ],
        [
            'Backend-разработчик',
            'Senior Backend Engineer (Python)',
        ],
    ])('%s → %s', ([title, expected]) => {
        expect(
            ruleTitle({
                ...vacancy,
                title,
            }),
        ).toBe(expected)
    })

    it('drops a parenthesis that names a technology the profile lacks (D-154)', () => {
        const skills = [
            {
                name: 'Node.js',
                canonical: 'Node.js',
            },
            {
                name: 'Vue',
                canonical: 'Vue.js',
            },
        ]
        const title = (profile: string[]) =>
            ruleTitle({
                ...vacancy,
                title: 'Senior Full-Stack Engineer (Node.js & Vue)',
                skills,
                profileKeys: new Set(profile.map(skillKey)),
            })
        expect(
            title([
                'Node.js',
            ]),
        ).toBe('Senior Full-Stack Engineer')
        expect(
            title([
                'Node.js',
                'Vue',
            ]),
        ).toBe('Senior Full-Stack Engineer (Node.js & Vue)')
        expect(
            ruleTitle({
                ...vacancy,
                title: 'Full-Stack Engineer (Backend Leaning)',
                skills,
                profileKeys: new Set(),
            }),
        ).toBe('Senior Full-Stack Engineer (Backend Leaning)')
    })

    it('keeps a middle vacancy without Senior and builds a lead title from the role', () => {
        expect(
            ruleTitle({
                ...vacancy,
                seniority: 'middle',
            }),
        ).toBe('Backend Engineer')
        expect(
            ruleTitle({
                ...vacancy,
                title: null,
                seniority: 'lead',
                role: 'fullstack',
                primaryTech: null,
            }),
        ).toBe('Lead Full-Stack Engineer')
    })
})

describe('the stack line (D-151)', () => {
    it('drops its AI items without the AI-only parts', () => {
        const line = 'TypeScript · React · Node.js · Python · AI/LLM'
        expect(cvStackLine(line, false)).toBe('TypeScript · React · Node.js · Python')
        expect(cvStackLine(line, true)).toBe(line)
    })
})
