/*
 * Families of technologies doing the same job (D-164, D-173), as
 * tailor-api-parser's dictionary has them: a vacancy that asks for one of a
 * family is met by a person who has another (Kafka for RabbitMQ, Vue for
 * React), and the CV names the vacancy's technology where the person's case
 * used its sibling. Pure: the families are asked from the parser.
 */

export type SkillFamily = {
    id: string
    terms: string[]
}

/** The families by the key of each term, with a key function of the caller (spellings differ per module). */
export class FamilyIndex {
    private readonly byKey = new Map<string, string>()
    private readonly keysOf = new Map<string, Set<string>>()

    constructor(
        families: SkillFamily[],
        private readonly key: (name: string) => string,
    ) {
        for (const family of families) {
            const keys = new Set<string>()
            for (const term of family.terms) {
                const value = key(term)
                if (!value) continue
                keys.add(value)
                if (!this.byKey.has(value)) this.byKey.set(value, family.id)
            }
            this.keysOf.set(family.id, keys)
        }
    }

    /** The family of a technology by any spelling the key function joins, if it has one. */
    familyOf(name: string): string | undefined {
        return this.byKey.get(this.key(name))
    }

    /** Whether `keys` (what a person has) hold a technology of `family`. */
    covers(family: string | null | undefined, keys: ReadonlySet<string>): boolean {
        if (!family) return false
        for (const value of this.keysOf.get(family) ?? []) if (keys.has(value)) return true
        return false
    }

    static empty(key: (name: string) => string) {
        return new FamilyIndex([], key)
    }
}

/** A vacancy's technology with its family, from the format (D-164) or the index. */
export type FamilyTechnology = {
    name: string
    family: string | null
}

/** The vacancy's technologies that have a family: its technology skills, then its requirements' technologies. */
export function vacancyFamilyTechnologies(
    vacancy: {
        skills: {
            name: string
            canonical: string
            kind: string
            required: boolean
            oneOf: string | null
            family?: string | null
        }[]
        requirementItems: {
            technologies: string[]
            families?: {
                technology: string
                family: string
            }[]
        }[]
    },
    index: FamilyIndex,
): FamilyTechnology[] {
    const out: FamilyTechnology[] = []
    const seen = new Set<string>()
    const push = (name: string, family: string | null | undefined) => {
        const value = family ?? index.familyOf(name) ?? null
        if (!value || seen.has(name.toLowerCase())) return
        seen.add(name.toLowerCase())
        out.push({
            name,
            family: value,
        })
    }
    const skills = vacancy.skills.filter(skill => skill.kind === 'technology')
    for (const skill of [
        ...skills.filter(item => item.required),
        ...skills.filter(item => !item.required),
    ])
        push(skill.name, skill.family ?? index.familyOf(skill.canonical))
    for (const item of vacancy.requirementItems)
        for (const technology of item.technologies)
            push(technology, item.families?.find(entry => entry.technology === technology)?.family)
    return out
}
