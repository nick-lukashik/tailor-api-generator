import type { Variants } from './compose.js'
import type { BulletCheck } from './cv-generation.schemas.js'
import type { CvReport } from './cv-inputs.js'
import type { BulletOverrides } from './cv-plan.js'

/*
 * The bullet check of D-153, apart from I/O: round 1 asks the model whether
 * every composed bullet is supported by its case; a flagged one is replaced
 * by the check's rewrite, which round 2 checks once more; a rewrite that is
 * flagged again, or missing, prints the case's own text.
 */

export type DraftBullet = Variants & {
    caseId: string
    /** Already the case's own text (the code's figure check): nothing to check. */
    sourced: boolean
}

/** Bullets round 1 checks: the composed ones that are not the case's own text. */
export const toCheck = (drafts: DraftBullet[]) =>
    drafts
        .filter(draft => !draft.sourced)
        .map(({ caseId, full, compact, minimal }) => ({
            caseId,
            full,
            compact,
            minimal,
        }))

const rewriteOf = (entry: BulletCheck['bullets'][number] | undefined): Variants | null =>
    entry?.rewrite?.full.trim() ? entry.rewrite : null

/** Bullets round 2 checks: the rewrites of the bullets round 1 flagged. */
export function toRecheck(first: BulletCheck, drafts: DraftBullet[]) {
    const checked = new Set(toCheck(drafts).map(draft => draft.caseId))
    return first.bullets
        .filter(entry => checked.has(entry.caseId) && !entry.supported)
        .flatMap(entry => {
            const rewrite = rewriteOf(entry)
            return rewrite
                ? [
                      {
                          caseId: entry.caseId,
                          ...rewrite,
                      },
                  ]
                : []
        })
}

/**
 * What the check leaves: per flagged bullet its rewrite (it held in round 2)
 * or null (the case's own text), and the record stored with the CV. A bullet
 * the model did not answer counts as supported: the code's figure check still
 * holds for it.
 */
export function checkOutcome(
    drafts: DraftBullet[],
    answers: BulletCheck[],
): {
    overrides: BulletOverrides
    check: CvReport['check']
} {
    const [first, second] = answers
    const overrides: BulletOverrides = {}
    const flagged: CvReport['check']['flagged'] = []
    const checked = toCheck(drafts)
    if (first) {
        const ids = new Set(checked.map(draft => draft.caseId))
        const seen = new Set<string>()
        for (const entry of first.bullets) {
            if (!ids.has(entry.caseId) || seen.has(entry.caseId) || entry.supported) continue
            seen.add(entry.caseId)
            const rewrite = rewriteOf(entry)
            const again = second?.bullets.find(item => item.caseId === entry.caseId)
            const holds = rewrite !== null && again?.supported === true
            overrides[entry.caseId] = holds ? rewrite : null
            flagged.push({
                caseId: entry.caseId,
                problems: entry.problems.map(problem => problem.slice(0, 300)).slice(0, 10),
                outcome: holds ? 'rewritten' : 'case_text',
            })
        }
    }
    return {
        overrides,
        check: {
            rounds: answers.length,
            checked: checked.length,
            flagged,
            answers,
        },
    }
}
