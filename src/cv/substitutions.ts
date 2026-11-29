import type { ProfileDocument } from '../profile/profile.schemas.js'
import type { FamilyIndex, FamilyTechnology } from '../vacancy/families.js'
import type { TailoredJob, VariantName, Variants } from './compose.js'
import { variantNames } from './compose.js'
import { skillKey } from './skills.js'

/*
 * D-164, D-173: where the vacancy asks for a technology the person does not
 * have, but a case of theirs used another of the same family (Kafka asked,
 * RabbitMQ used), the CV names the vacancy's technology: in the skill rows,
 * the stack line, the summary and the bullets of that case. The model is
 * told the pairs; code checks the bullets after it and writes the
 * vacancy's term where the sibling's is still there.
 */

/** One technology of the person (`from`) the CV names as the vacancy's (`to`). */
export type TechSubstitution = {
    from: string
    to: string
    family: string
}

/** Per case, the pairs of its technologies. */
export type CaseSubstitution = TechSubstitution & {
    caseId: string
}

/**
 * The pairs of a CV: every technology of the person (a case's or a skill
 * row's) whose family the vacancy asks for with a technology the person does
 * not have; the vacancy's first such technology of the family (required
 * skills first). A technology the person has as well is never replaced.
 */
export function substitutionsOf(input: {
    profile: ProfileDocument
    vacancy: FamilyTechnology[]
    index: FamilyIndex
    profileKeys: ReadonlySet<string>
}): {
    cases: CaseSubstitution[]
    profile: TechSubstitution[]
} {
    const wanted = new Map<string, string>()
    for (const technology of input.vacancy) {
        if (!technology.family || input.profileKeys.has(skillKey(technology.name))) continue
        if (!wanted.has(technology.family)) wanted.set(technology.family, technology.name)
    }
    const pair = (name: string): TechSubstitution | undefined => {
        const family = input.index.familyOf(name)
        const to = family ? wanted.get(family) : undefined
        if (!family || !to || skillKey(to) === skillKey(name)) return undefined
        return {
            from: name,
            to,
            family,
        }
    }
    const cases = input.profile.cases
        .filter(item => item.active)
        .flatMap(item =>
            item.technologies.flatMap(name => {
                const found = pair(name)
                return found
                    ? [
                          {
                              caseId: item.id,
                              ...found,
                          },
                      ]
                    : []
            }),
        )
    const seen = new Set<string>()
    const profile = [
        ...input.profile.skills.flatMap(row => row.items.map(item => item.name)),
        ...input.profile.cases.filter(item => item.active).flatMap(item => item.technologies),
    ].flatMap(name => {
        const found = pair(name)
        if (!found || seen.has(skillKey(name))) return []
        seen.add(skillKey(name))
        return [
            found,
        ]
    })
    return {
        cases,
        profile,
    }
}

const literal = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The spellings of a technology the profile writes: its name and the aliases of its skill item. */
export function spellingsOf(profile: ProfileDocument, name: string): string[] {
    const key = skillKey(name)
    const aliases = profile.skills.flatMap(row =>
        row.items
            .filter(item => skillKey(item.name) === key || item.aliases.some(alias => skillKey(alias) === key))
            .flatMap(item => [
                item.name,
                ...item.aliases,
            ]),
    )
    return [
        ...new Set([
            name,
            ...aliases,
        ]),
    ].sort((a, b) => b.length - a.length)
}

const pattern = (spellings: string[]) =>
    new RegExp(`(?<![\\p{L}\\p{N}])(?:${spellings.map(literal).join('|')})(?![\\p{L}\\p{N}])`, 'giu')

/** Whether a text names a technology by one of its spellings. */
export const names = (text: string, spellings: string[]) => spellings.length > 0 && pattern(spellings).test(text)

/** A text with every spelling of `from` written as `to`, once each place. */
export const substitute = (text: string, spellings: string[], to: string) =>
    spellings.length ? text.replace(pattern(spellings), to) : text

/** What became of a pair in its case's bullet. */
export type SubstitutionOutcome = CaseSubstitution & {
    /** `model`: the bullet already named the vacancy's term only; `code`: code wrote it in; `absent`: the bullet names neither. */
    outcome: 'model' | 'code' | 'absent'
}

/**
 * The check after the model: in each bullet of a case with pairs, the
 * vacancy's term must be there and the sibling's gone; where the sibling is
 * still named, code writes the vacancy's term in its place.
 */
export function enforceSubstitutions(
    jobs: TailoredJob[],
    pairs: CaseSubstitution[],
    profile: ProfileDocument,
): {
    jobs: TailoredJob[]
    outcomes: SubstitutionOutcome[]
} {
    const outcomes: SubstitutionOutcome[] = []
    const result = jobs.map(job => ({
        ...job,
        bullets: job.bullets.map(bullet => {
            const own = pairs.filter(item => item.caseId === bullet.caseId)
            if (!own.length) return bullet
            let variants: Variants = {
                ...bullet.variants,
            }
            for (const item of own) {
                const spellings = spellingsOf(profile, item.from)
                const before = variantNames.map(name => variants[name]).join(' ')
                const sibling = names(before, spellings)
                const vacancy = names(before, [
                    item.to,
                ])
                if (sibling)
                    variants = Object.fromEntries(
                        variantNames.map(name => [
                            name,
                            substitute(variants[name], spellings, item.to),
                        ]),
                    ) as Record<VariantName, string>
                outcomes.push({
                    ...item,
                    outcome: sibling ? 'code' : vacancy ? 'model' : 'absent',
                })
            }
            return {
                ...bullet,
                variants,
            }
        }),
    }))
    return {
        jobs: result,
        outcomes,
    }
}

/** A text of the CV (the stack line, a summary paragraph) with the person's pairs written as the vacancy's. */
export const withProfileSubstitutions = (text: string, pairs: TechSubstitution[], profile: ProfileDocument) =>
    pairs.reduce((value, item) => substitute(value, spellingsOf(profile, item.from), item.to), text)
