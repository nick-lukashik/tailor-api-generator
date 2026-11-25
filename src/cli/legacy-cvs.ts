import { z } from 'zod'

/** One CV link of the old tailor-api: its application id, the file name of the link, the key in R2. */
export const legacyCvSchema = z.strictObject({
    applicationId: z.uuid(),
    fileName: z
        .string()
        .min(5)
        .max(200)
        .regex(/^[^/\\]+\.pdf$/, {
            error: 'a file name ending in .pdf, no slashes',
        }),
    fileKey: z
        .string()
        .min(5)
        .max(300)
        .regex(/^[A-Za-z0-9._/-]+\.pdf$/, {
            error: 'an R2 key ending in .pdf',
        })
        .refine(key => !key.split('/').includes('..'), {
            error: 'no .. in the key',
        }),
})
export type LegacyCv = z.output<typeof legacyCvSchema>

/**
 * The export of the old database, a JSON array (`ROLLOUT-V1`, data migration):
 * every entry checked, the problems listed by index, nothing imported when any.
 */
export function parseLegacyCvs(text: string):
    | {
          ok: true
          rows: LegacyCv[]
      }
    | {
          ok: false
          problems: string[]
      } {
    let raw: unknown
    try {
        raw = JSON.parse(text)
    } catch {
        return {
            ok: false,
            problems: [
                'not JSON',
            ],
        }
    }
    const parsed = z.array(legacyCvSchema).max(10_000).safeParse(raw)
    if (!parsed.success)
        return {
            ok: false,
            problems: parsed.error.issues.map(issue => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
        }
    const seen = new Set<string>()
    const problems: string[] = []
    parsed.data.forEach((row, index) => {
        if (seen.has(row.applicationId)) problems.push(`${index}.applicationId: twice`)
        seen.add(row.applicationId)
    })
    return problems.length
        ? {
              ok: false,
              problems,
          }
        : {
              ok: true,
              rows: parsed.data,
          }
}
