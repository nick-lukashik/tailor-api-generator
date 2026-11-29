import { describe, expect, it } from 'vitest'
import { CV_TITLE_MAX, cvTitle, validCvTitle } from './title.js'

const base = 'Senior Full-Stack Engineer'

describe('the title of a tailored CV', () => {
    it("takes the model's title, cleaned", () => {
        expect(
            cvTitle({
                proposed: ' "Senior Backend Engineer (Python)" ',
                base,
            }),
        ).toBe('Senior Backend Engineer (Python)')
    })

    it('leaves the wording to the person: a level word is no reason to refuse it', () => {
        expect(validCvTitle('Junior Python Developer')).toBe('Junior Python Developer')
    })

    it('refuses what cannot be printed or named, and keeps the base title then', () => {
        for (const proposed of [
            '',
            'Backend-разработчик Python',
            '1234',
            'A'.repeat(CV_TITLE_MAX + 1),
            null,
        ]) {
            expect(validCvTitle(proposed)).toBeUndefined()
            expect(
                cvTitle({
                    proposed,
                    base,
                }),
            ).toBe(base)
        }
    })
})
