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
    seniority: string | null
    role: string
    primaryTech: string | null
    location: string | null
    regions: string[]
}

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The CV's title by rule, in place of the model's (D-146 step 1.4): the
 * posting's title in plain English without the job's terms (location, remote,
 * contract) and with `Senior` in front unless it states a level or the
 * vacancy is middle; a title that is not English, is entry-level or too long
 * becomes a standard name from the vacancy's role and main technology
 * (`Senior Backend Engineer (Python)`).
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
    title = title
        .replace(/\bSr\.?(?=\s)/i, 'Senior')
        // `Engineer - Payments` and `Engineer | Payments` read as `Engineer, Payments`.
        .replace(/\s+[-|]\s+/g, ', ')
        .replace(/\s+/g, ' ')
        .trim()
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
    if (title.length > CV_TITLE_MAX) {
        const head = title.split(',')[0]?.trim() ?? ''
        title = head.length <= CV_TITLE_MAX ? head : ''
    }
    return validCvTitle(title) ?? standard()
}
