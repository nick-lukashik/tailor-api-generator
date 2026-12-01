import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** Width of the preview of page 1, in pixels (D-154). */
export const PREVIEW_WIDTH = 1200
const PREVIEW_TIMEOUT_MS = 20_000

/**
 * Page 1 of a PDF as a PNG about 1200 px wide, through poppler's `pdftoppm`
 * (in the image, D-154: tailor-api-tex stays as it is). Files go to a temporary
 * folder under /tmp, removed after.
 */
export async function pdfPreview(pdf: Buffer, pdftoppm = 'pdftoppm'): Promise<Buffer> {
    const dir = await mkdtemp(join(tmpdir(), 'cv-preview-'))
    try {
        await writeFile(join(dir, 'cv.pdf'), pdf)
        await run(
            pdftoppm,
            [
                '-png',
                '-f',
                '1',
                '-l',
                '1',
                '-scale-to-x',
                String(PREVIEW_WIDTH),
                '-scale-to-y',
                '-1',
                '-singlefile',
                join(dir, 'cv.pdf'),
                join(dir, 'page'),
            ],
            {
                timeout: PREVIEW_TIMEOUT_MS,
            },
        )
        return await readFile(join(dir, 'page.png'))
    } finally {
        await rm(dir, {
            recursive: true,
            force: true,
        })
    }
}
