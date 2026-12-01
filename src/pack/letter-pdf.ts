import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import fontkit from '@pdf-lib/fontkit'
import { PDFDocument, type PDFFont, rgb } from 'pdf-lib'

/*
 * The cover letter as a one-page PDF for the upload fields of a form (D-154).
 * tailor-api-tex builds only CV documents (a letter has no jobs or skills) and
 * stays as it is (D-133), so the letter is laid out here with pdf-lib and IBM
 * Plex Sans (OFL, `assets/fonts`, the CV's own font): the name, a line of
 * contacts, the letter's paragraphs. A text longer than a page goes on to a
 * second one.
 */

const FONTS = fileURLToPath(new URL('../../assets/fonts/', import.meta.url))
const A4 = {
    width: 595.28,
    height: 841.89,
}
const MARGIN = 64
const BODY_SIZE = 10.5
const LEADING = 15.5
const INK = rgb(0.1, 0.1, 0.12)
const MUTED = rgb(0.38, 0.38, 0.42)

let fonts:
    | Promise<
          [
              Uint8Array,
              Uint8Array,
          ]
      >
    | undefined
const fontFiles = () => {
    fonts ??= Promise.all([
        readFile(`${FONTS}IBMPlexSans-Regular.ttf`),
        readFile(`${FONTS}IBMPlexSans-SemiBold.ttf`),
    ])
    return fonts
}

/** Words of a paragraph in lines no wider than `width`; a word longer than a line stays whole. */
export function wrap(text: string, font: Pick<PDFFont, 'widthOfTextAtSize'>, size: number, width: number): string[] {
    const lines: string[] = []
    let line = ''
    for (const word of text.split(/\s+/).filter(Boolean)) {
        const next = line ? `${line} ${word}` : word
        if (line && font.widthOfTextAtSize(next, size) > width) {
            lines.push(line)
            line = word
        } else line = next
    }
    if (line) lines.push(line)
    return lines
}

export async function letterPdf(input: {
    name: string
    contacts: string[]
    text: string
    title: string
}): Promise<Buffer> {
    const [regularBytes, semiBoldBytes] = await fontFiles()
    const pdf = await PDFDocument.create()
    pdf.registerFontkit(fontkit)
    pdf.setTitle(input.title)
    pdf.setAuthor(input.name)
    pdf.setProducer('Tailor')
    pdf.setCreator('Tailor')
    const regular = await pdf.embedFont(regularBytes, {
        subset: true,
    })
    const semiBold = await pdf.embedFont(semiBoldBytes, {
        subset: true,
    })
    const width = A4.width - 2 * MARGIN
    let page = pdf.addPage([
        A4.width,
        A4.height,
    ])
    let y = A4.height - MARGIN
    page.drawText(input.name, {
        x: MARGIN,
        y: y - 18,
        size: 18,
        font: semiBold,
        color: INK,
    })
    y -= 34
    const contacts = input.contacts.filter(Boolean).join('  ·  ')
    for (const line of wrap(contacts, regular, 9, width)) {
        page.drawText(line, {
            x: MARGIN,
            y,
            size: 9,
            font: regular,
            color: MUTED,
        })
        y -= 13
    }
    y -= 22
    const paragraphs = input.text
        .replace(/\*\*/g, '')
        .split(/\n\s*\n/)
        .map(paragraph => paragraph.replace(/\s*\n\s*/g, ' ').trim())
        .filter(Boolean)
    for (const paragraph of paragraphs) {
        for (const line of wrap(paragraph, regular, BODY_SIZE, width)) {
            if (y < MARGIN) {
                page = pdf.addPage([
                    A4.width,
                    A4.height,
                ])
                y = A4.height - MARGIN
            }
            page.drawText(line, {
                x: MARGIN,
                y,
                size: BODY_SIZE,
                font: regular,
                color: INK,
            })
            y -= LEADING
        }
        y -= LEADING * 0.6
    }
    return Buffer.from(await pdf.save())
}
