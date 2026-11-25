import { describe, expect, it } from 'vitest'
import { parseLegacyCvs } from './legacy-cvs.js'

const row = {
    applicationId: '019a5f00-0000-7000-8000-000000000001',
    fileName: 'Alex-Example-Senior-Backend-Engineer-CV.pdf',
    fileKey: 'tailor/cv/019a5f00-0000-7000-8000-000000000001/019a5f00-0000-7000-8000-0000000000c1.pdf',
}

describe('the export of the old CV links', () => {
    it('takes a list of links', () => {
        expect(
            parseLegacyCvs(
                JSON.stringify([
                    row,
                ]),
            ),
        ).toEqual({
            ok: true,
            rows: [
                row,
            ],
        })
    })

    it('refuses the whole file for one bad entry', () => {
        expect(parseLegacyCvs('{')).toEqual({
            ok: false,
            problems: [
                'not JSON',
            ],
        })
        const bad = parseLegacyCvs(
            JSON.stringify([
                row,
                {
                    ...row,
                    applicationId: 'x',
                    fileKey: '../etc/passwd',
                },
            ]),
        )
        expect(bad.ok).toBe(false)
        expect(bad.ok ? [] : bad.problems).toEqual(
            expect.arrayContaining([
                expect.stringMatching(/^1\.applicationId/),
                expect.stringMatching(/^1\.fileKey/),
            ]),
        )
        expect(
            parseLegacyCvs(
                JSON.stringify([
                    row,
                    row,
                ]),
            ),
        ).toEqual({
            ok: false,
            problems: [
                '1.applicationId: twice',
            ],
        })
        expect(
            parseLegacyCvs(
                JSON.stringify([
                    {
                        ...row,
                        fileName: 'a/b.pdf',
                    },
                ]),
            ).ok,
        ).toBe(false)
        expect(
            parseLegacyCvs(
                JSON.stringify([
                    {
                        ...row,
                        fileKey: 'tailor/../x.pdf',
                    },
                ]),
            ).ok,
        ).toBe(false)
    })
})
