import { skillKey } from './skills.js'
/*
 * The title of a tailored CV (its headline and file name): the model's
 * English role name for the vacancy where it holds, else the vacancy's own
 * title where it already is one, else the profile's headline. The candidate
 * is senior, so a title never carries an entry-level word.
 */

export const CV_TITLE_MAX = 60

/** Entry-level wording, English and Russian (`начинающий`, `джуниор`, `стажёр`). */
const ENTRY_LEVEL = /\b(junior|entry|beginners?|trainees?|interns?)\b|начинающ|джун|стаж[её]р/i

const PRINTABLE_ASCII = /^[\x20-\x7E]+$/

const clean = (value: string) =>
    value
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^["'`]+|["'`]+$/g, '')
        .trim()

/** The title when it holds: printable ASCII with a letter, at most 60 characters, no entry-level word. */
export function validCvTitle(value: string | null | undefined): string | undefined {
    const title = clean(value ?? '')
    if (!title || title.length > CV_TITLE_MAX || !PRINTABLE_ASCII.test(title) || !/[A-Za-z]/.test(title))
        return undefined
    if (ENTRY_LEVEL.test(title)) return undefined
    return title
}

/** A vacancy title in plain ASCII when it is English already: accents, typographic dashes and quotes made plain. */
export const normalizedVacancyTitle = (value: string | null | undefined) =>
    clean(
        (value ?? '')
            .normalize('NFKD')
            .replace(/[̀-ͯ]/g, '')
            .replace(/[‐-―]/g, '-')
            .replace(/[‘’]/g, "'")
            .replace(/[“”]/g, '"'),
    )

/** The CV's title: the model's proposal, else the vacancy's title in English, else the profile's headline. */
export const cvTitle = (input: { proposed: string; vacancyTitle: string | null | undefined; headline: string }) =>
    validCvTitle(input.proposed)
    ?? validCvTitle(normalizedVacancyTitle(input.vacancyTitle))
    ?? clean(input.headline).slice(0, 120).trim()

/** A level the title states itself: kept as the posting has it. */
const STATED_LEVEL =
    /\b(senior|sr|lead|staff|principal|head|chief|director|vp|architect|manager|founding|middle|mid|cto|distinguished)\b/i

/** A part of a posting title that is about the job's terms, not its role. */
const TERMS =
    /\b(remote|hybrid|on-?site|in-?office|office|relocation|contract|contractor|freelance|full-?time|part-?time|temporary|m\/f\/d|f\/m\/d|w\/m\/d|all genders|emea|apac|latam|europe|eu|us|usa|uk|americas|worldwide|anywhere|timezone|utc|gmt|cet|est|pst)\b/i

const ROLE_NAMES: Record<string, string> = {
    frontend: 'Frontend Engineer',
    backend: 'Backend Engineer',
    fullstack: 'Full-Stack Engineer',
    ai: 'AI Engineer',
    mobile: 'Mobile Engineer',
    devops: 'DevOps Engineer',
    data: 'Data Engineer',
    qa: 'QA Engineer',
}

export type TitleSource = {
    title: string | null
    /** The vacancy's skills and what the profile has (D-154): a parenthesis that names a skill the profile lacks goes. */
    skills?: {
        name: string
        canonical: string
    }[]
    profileKeys?: ReadonlySet<string>
    seniority: string | null
    role: string
    primaryTech: string | null
    location: string | null
    regions: string[]
}

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The CV's title by rule, in place of the model's (step 1.4): the posting's
 * title in plain English without the job's terms (location, remote, contract)
 * and without a product or team after a comma or dash (D-152), with `Senior`
 * in front unless it states a level or the vacancy is middle; a title that is
 * not English, is entry-level or too long becomes a standard name from the
 * vacancy's role and main technology (`Senior Backend Engineer (Python)`).
 */
export function ruleTitle(vacancy: TitleSource): string {
    const places = [
        vacancy.location ?? '',
        ...vacancy.regions,
    ]
        .flatMap(value => value.split(/[,;/]/))
        .map(value => normalizedVacancyTitle(value))
        .filter(value => value.length >= 2)
    const place = places.length ? new RegExp(`\\b(${places.map(escapeRegex).join('|')})\\b`, 'i') : undefined
    const aboutTerms = (part: string) => TERMS.test(part) || (place?.test(part) ?? false)
    let title = normalizedVacancyTitle(vacancy.title)
        // Brackets that hold the job's terms go: `(Remote, EU)`; `(Python)` stays.
        .replace(/\s*[([]([^)\]]*)[)\]]/g, (whole, inner: string) => (aboutTerms(inner) ? '' : whole))
    // A trailing part after a dash, a bar or a comma that holds the terms goes too: `- Remote`, `| Berlin`.
    for (;;) {
        const match = title.match(/^(.*\S)\s*(?:\s[-|@]\s|\s[-|]|,)\s*([^,|]+)$/)
        if (!match?.[1] || !match[2] || !aboutTerms(match[2])) break
        title = match[1].trim()
    }
    title =
        title
            .replace(/\bSr\.?(?=\s)/i, 'Senior')
            // D-152: level, role and an optional parenthesis; a product or team after a comma, dash or bar goes.
            .split(/\s+[-|]\s+|,\s*|:\s+/)[0]
            ?.replace(/\s+/g, ' ')
            .trim() ?? ''
    // D-154: `(Node.js & Vue)` goes when the profile lacks one of the technologies it names.
    const profileKeys = vacancy.profileKeys
    if (profileKeys) {
        const skillKeys = new Set(
            (vacancy.skills ?? []).flatMap(skill => [
                skillKey(skill.name),
                skillKey(skill.canonical),
            ]),
        )
        title = title
            .replace(/\s*\(([^)]*)\)/g, (whole, inner: string) => {
                const parts = inner
                    .split(/[,&/+]|\band\b/)
                    .map(part => skillKey(part.trim()))
                    .filter(Boolean)
                const lacking = parts.some(key => skillKeys.has(key) && !profileKeys.has(key))
                return lacking ? '' : whole
            })
            .trim()
    }
    const seniority = (vacancy.seniority ?? '').toLowerCase()
    const level = seniority === 'lead' || seniority === 'principal' || seniority === 'staff' ? 'Lead' : 'Senior'
    const standard = () => {
        const name = ROLE_NAMES[vacancy.role] ?? 'Software Engineer'
        const tech = vacancy.primaryTech && PRINTABLE_ASCII.test(vacancy.primaryTech) ? vacancy.primaryTech : ''
        const full = `${level} ${name}${tech && !name.includes(tech) ? ` (${tech})` : ''}`
        return full.length <= CV_TITLE_MAX ? full : `${level} ${name}`
    }
    if (!title || !PRINTABLE_ASCII.test(title) || !/[A-Za-z]/.test(title) || ENTRY_LEVEL.test(title)) return standard()
    if (!STATED_LEVEL.test(title) && !seniority.startsWith('mid')) title = `Senior ${title}`
    return validCvTitle(title) ?? standard()
}
