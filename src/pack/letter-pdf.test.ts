import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { letterPdf, wrap } from './letter-pdf.js'

describe('the cover letter PDF', () => {
    it('wraps words to the width', () => {
        const font = {
            widthOfTextAtSize: (text: string) => text.length,
        }
        expect(wrap('one two three four', font, 10, 9)).toEqual([
            'one two',
            'three',
            'four',
        ])
    })

    it('lays out a letter in English and Russian on one page', async () => {
        const pdf = await letterPdf({
            name: 'Alex Example',
            contacts: [
                'alex@example.com',
                'Example City',
            ],
            title: 'Alex Example, cover letter',
            text: 'Hi,\n\nI build **order APIs**.\n\nЗдравствуйте! Пишу по вакансии.\n\nAlex',
        })
        expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
        const read = await PDFDocument.load(pdf)
        expect(read.getPageCount()).toBe(1)
        expect(read.getTitle()).toBe('Alex Example, cover letter')
    })
})
