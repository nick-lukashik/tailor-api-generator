import { z } from 'zod'

/**
 * The single vacancy format, version 1 (D-132): what the parser makes once per
 * vacancy, without any profile, and what the catalog stores and the generator
 * takes as is. A change of a field's meaning is a new `VACANCY_FORMAT_VERSION`.
 */
export const VACANCY_FORMAT_VERSION = 4

/*
 * Version 2 (D-140): a skill keeps the posting's own spelling in `name` and
 * gets `canonical`, the dictionary's name, for search, filters and matching.
 * In version 1 `name` was the dictionary's spelling.
 * Version 3 (D-145): skills the posting names as alternatives ("Kafka, RabbitMQ
 * or SQS") share a `oneOf` label; any one of the group is enough.
 * Version 4 (D-164): a skill and a requirement's technologies carry their
 * family of the dictionary (`message-broker`): a person with another
 * technology of the family meets it.
 */

const text = z.string()
const maybe = z.string().nullable()

export const vacancyKinds = [
    /** A talent pool or an open application: nothing to tailor to. */
    'general',
    'specific',
] as const

export const roles = [
    'frontend',
    'backend',
    'fullstack',
    'ai',
    'mobile',
    'devops',
    'data',
    'qa',
    'management',
    'other',
] as const

export const remoteModes = [
    'remote',
    'hybrid',
    'onsite',
    'unknown',
] as const

export const employmentTypes = [
    'full-time',
    'part-time',
    'contract',
    'freelance',
    'internship',
    'temporary',
] as const

export const salaryPeriods = [
    'hour',
    'day',
    'week',
    'month',
    'year',
] as const

export const applyChannelKinds = [
    'form',
    'email',
    'telegram',
    'link',
    'other',
] as const

export const requirementImportances = [
    /** Explicitly required of the candidate. */
    'must',
    /** The work itself. */
    'responsibility',
    /** Optional, a plus. */
    'preferred',
] as const

/**
 * What a requirement is about: FE frontend, BE backend, AR architecture, RE
 * reliability, PF performance, QA testing and quality, SE security, OW
 * ownership, EE delivery across frontend and backend, CO collaboration, UX
 * user interaction and accessibility, AI anything about AI, LLMs, agents or
 * models, a light requirement too, but not the use of AI coding tools (D-143).
 */
export const requirementCategories = [
    'FE',
    'BE',
    'AR',
    'RE',
    'PF',
    'QA',
    'SE',
    'OW',
    'EE',
    'CO',
    'UX',
    'AI',
] as const

export const skillKinds = [
    /** A named language, framework, library, database, tool, platform, protocol or service. */
    'technology',
    /** Anything else a posting lists as a skill: a practice, a domain, a generic phrase (D-136). */
    'keyword',
] as const
export type SkillKind = (typeof skillKinds)[number]

/** One atomic requirement: what the generator matches against a person's cases. */
export const requirementItemSchema = z.strictObject({
    id: text,
    text,
    importance: z.enum(requirementImportances),
    categories: z.array(z.enum(requirementCategories)),
    technologies: z.array(text),
    /** The words of the posting this requirement comes from, copied exactly: code checks that they are there. */
    quote: text,
})
export type RequirementItem = z.output<typeof requirementItemSchema>

/** A skill as the model gives it: the posting's spelling. */
export const modelSkillSchema = z.strictObject({
    name: text,
    required: z.boolean(),
    kind: z.enum(skillKinds),
    /** A short label shared by skills the posting names as alternatives (any one is enough); null for the others. */
    oneOf: z.string().nullable(),
})

/** A skill of the format: as written, and the dictionary's name for search, filters and matching. */
export const vacancySkillSchema = z.strictObject({
    /** As the posting spells it; what a card and a CV show. */
    name: text,
    /** The dictionary's name of the same skill (`Node` → `Node.js`); `name` itself when the dictionary does not know it. */
    canonical: text,
    required: z.boolean(),
    kind: z.enum(skillKinds),
    /** Skills with the same label are alternatives: the posting asks for any one of them. Null: asked by itself. */
    oneOf: z.string().nullable(),
    /** The dictionary's family of technologies doing the same job (`message-broker`, D-164); null for none. */
    family: z.string().nullable(),
})
export type VacancySkill = z.output<typeof vacancySkillSchema>

/**
 * What the model fills, sent to the gateway as JSON Schema: every key is
 * required, unknown scalars are null and unknown lists are empty, so the
 * answer has one shape.
 */
export const modelVacancySchema = z.strictObject({
    kind: z.enum(vacancyKinds),
    kindReason: text,
    title: maybe,
    company: maybe,
    companyDescription: maybe,
    /** Lowercase as stated: `junior`, `middle`, `senior`, `lead`, … */
    seniority: maybe,
    /** ISO 639-1 code of the language the posting is written in. */
    language: maybe,
    /** Normalised role, for filters. */
    role: z.enum(roles),
    /** The one language or technology the role is built on, canonical English name, or null. */
    primaryTech: maybe,
    aiRole: z.boolean(),
    aiRoleReason: text,
    location: maybe,
    remote: z.enum(remoteModes),
    /** Countries, regions or time zones a candidate may work from, as stated. */
    regions: z.array(text),
    employmentType: z.enum(employmentTypes).nullable(),
    salary: z
        .strictObject({
            min: z.number().nullable(),
            max: z.number().nullable(),
            currency: maybe,
            period: z.enum(salaryPeriods).nullable(),
        })
        .nullable(),
    requirementItems: z.array(requirementItemSchema),
    skills: z.array(modelSkillSchema),
    requirements: z.array(text),
    responsibilities: z.array(text),
    niceToHave: z.array(text),
    tags: z.array(text),
    applyChannels: z.array(
        z.strictObject({
            kind: z.enum(applyChannelKinds),
            value: text,
        }),
    ),
    summary: text,
    /** What was unclear or contradictory, instead of a guess. */
    warnings: z.array(text),
})
export type ModelVacancy = z.output<typeof modelVacancySchema>

/** A requirement of the format: the model's, with the family of each technology that has one (D-164). */
export const vacancyRequirementItemSchema = z.strictObject({
    ...requirementItemSchema.shape,
    /** The technologies of `technologies` that belong to a family of the dictionary, with it. */
    families: z.array(
        z.strictObject({
            technology: text,
            family: text,
        }),
    ),
})
export type VacancyRequirementItem = z.output<typeof vacancyRequirementItemSchema>

/** The vacancy in the single format: the model's answer after the code's checks, plus what only code decides. */
export const vacancySchema = z
    .strictObject({
        formatVersion: z.literal(VACANCY_FORMAT_VERSION),
        promptVersion: z.number().int().min(1),
        ...modelVacancySchema.shape,
        requirementItems: z.array(vacancyRequirementItemSchema),
        skills: z.array(vacancySkillSchema),
        /** True when at least one requirement has the category `AI` (D-137). Counted by code. */
        aiRequirements: z.boolean(),
    })
    .meta({
        id: 'Vacancy',
    })
export type Vacancy = z.output<typeof vacancySchema>
