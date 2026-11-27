import type { ProfileDocument } from '../profile/profile.schemas.js'

/*
 * The base CV a person built (D-162): every tailored CV starts from it and a
 * general vacancy gets it as is. Its parts fall back one by one to the
 * profile while the person has not built them: the title to the headline, the
 * stack line and the summary to the profile's, the skill rows to the
 * profile's rows, the cases to the code's selection (`masterCases`).
 */

type SkillRow = ProfileDocument['skills'][number]

export type CvSummaryParagraph = {
    id: string
    full: string
    compact: string
}

export type CvBase = {
    title: string
    stackLine: string
    /** At most the template's 2 paragraphs. */
    summary: CvSummaryParagraph[]
    /** The base CV's cases per employment, in order; null while the person has not picked any. */
    employments:
        | {
              employmentId: string
              caseIds: string[]
          }[]
        | null
    /** The base CV's rows with the profile's aliases and core flags, else the profile's rows. */
    skillRows: SkillRow[]
}

const SUMMARY_PARAGRAPHS = 2
const SKILL_ROWS = 14

/** The first target role's headline, else the profile's own. */
export const profileHeadline = (profile: ProfileDocument) =>
    profile.career.targetRoles[0]?.headline ?? profile.career.headline

const itemKey = (value: string) => value.trim().toLowerCase()

export function cvBase(profile: ProfileDocument): CvBase {
    const base = profile.baseCv
    const paragraphs = base.summary
        .split(/\n\s*\n/)
        .map(item => item.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .slice(0, SUMMARY_PARAGRAPHS)
    const summary = paragraphs.length
        ? paragraphs.map((text, index) => ({
              id: `base-${index + 1}`,
              full: text,
              compact: text,
          }))
        : profile.summary
              .filter(item => item.full || item.compact)
              .slice(0, SUMMARY_PARAGRAPHS)
              .map(item => {
                  const full = item.full || item.compact
                  const compact = item.compact || item.full
                  return {
                      id: item.id,
                      full,
                      compact: compact.length > full.length ? full : compact,
                  }
              })
    const profileItems = new Map(
        profile.skills.flatMap(row =>
            row.items.flatMap(item =>
                [
                    item.name,
                    ...item.aliases,
                ].map(name => [
                    itemKey(name),
                    item,
                ]),
            ),
        ),
    )
    const rows = base.skillRows.length
        ? base.skillRows.map(row => ({
              label: row.label,
              items: row.items.map(name => ({
                  name,
                  aliases: profileItems.get(itemKey(name))?.aliases ?? [],
                  core: profileItems.get(itemKey(name))?.core ?? false,
              })),
          }))
        : profile.skills
    const employments = new Set(profile.employments.map(item => item.id))
    const picked = base.employments.filter(item => employments.has(item.employmentId))
    return {
        title: base.title.trim() || profileHeadline(profile),
        stackLine: base.stackLine.trim() || profile.career.stackLine,
        summary,
        employments: picked.length ? picked : null,
        skillRows: rows.slice(0, SKILL_ROWS),
    }
}
