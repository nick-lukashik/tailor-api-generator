import type { ProfileDocument } from '../profile/profile.schemas.js'
import type { ApplyField, ApplyForm } from '../vacancy/apply-form.js'
import type { AnswerSource, PackFormAnswer, PackLanguage } from './pack-format.js'

/*
 * The apply form by code, ported from the old tailor-api (materials/
 * form-answers.ts) and extended for step 1.5: contacts and links from the
 * person, facts (salary, notice, visas, work format, relocation, start) only
 * from `applicationFacts` and never invented, a question the answers bank
 * already has an answer to from the bank, and only the rest for the model.
 */

const ANSWER_MAX = 4_000

const DECLINE = /decline|prefer not|don.?t wish|do not wish|not to (say|answer|disclose|self.?identify)|rather not/i

/** `cards[x][field0]`, `first_name`, `What is your LinkedIn URL?` → lowercase words. */
const words = (value: string) =>
    value
        .toLowerCase()
        .replace(/[_\-[\]().:?/]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()

export const hasOptions = (field: ApplyField) =>
    field.type === 'select' || field.type === 'multiselect' || field.type === 'boolean'

/** The form's own wording of an answer among its options: exact, else the option that starts with it; else none. */
export function pickOption(options: string[], value: string): string | undefined {
    const wanted = value.trim().toLowerCase()
    if (!wanted) return undefined
    return (
        options.find(option => option.trim().toLowerCase() === wanted)
        ?? options.find(option => option.trim().toLowerCase().startsWith(wanted))
    )
}

const yesNo = (field: ApplyField, yes: boolean) => {
    const options = field.options ?? []
    if (options.length === 0) return yes ? 'Yes' : 'No'
    return pickOption(options, yes ? 'yes' : 'no') ?? ''
}

const nameOf = (profile: ProfileDocument) =>
    profile.person.names.find(name => name.locale === 'en') ?? profile.person.names[0]

const linkOf = (profile: ProfileDocument, ...kinds: string[]) =>
    profile.person.links.find(link => kinds.includes(link.kind))?.url ?? ''

/** `https://github.com/alex-example/` → `alex-example`; `linkedin.com/in/alex` → `alex`; else the link. */
export function handleOf(url: string): string {
    if (!url) return ''
    let parsed: URL
    try {
        parsed = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`)
    } catch {
        return url
    }
    const parts = parsed.pathname.split('/').filter(Boolean)
    const handle = /(^|\.)linkedin\.com$/i.test(parsed.hostname) && parts[0] === 'in' ? parts[1] : parts[0]
    return handle ? decodeURIComponent(handle) : url
}

/** "GitHub handle?", "LinkedIn username": the handle, not the link; a URL, link or profile wins when both are named. */
const asksHandle = (text: string) =>
    /\b(handle|username|user name|login|nickname|nick)\b/.test(text) && !/\b(url|link|profile|page)\b/.test(text)

const linkOrHandle = (text: string, profile: ProfileDocument, kind: string) => {
    const url = linkOf(profile, kind)
    return asksHandle(text) ? handleOf(url) : url
}

function salaryOf(profile: ProfileDocument): string {
    const salary = profile.applicationFacts.salary[0]
    if (!salary) return ''
    const amount = `${salary.amount.toLocaleString('en-US')} ${salary.currency} per ${salary.period}`
    return [
        salary.basis ? `${amount}, ${salary.basis}` : amount,
        salary.contract ? `(${salary.contract})` : '',
    ]
        .filter(Boolean)
        .join(' ')
}

function noticeOf(profile: ProfileDocument): string {
    const weeks = profile.applicationFacts.noticePeriodWeeks
    if (weeks === undefined) return ''
    if (weeks === 0) return 'Available immediately'
    return `${weeks} ${weeks === 1 ? 'week' : 'weeks'}`
}

/** Country names and codes a work-authorization question may name, for `byCountry`. */
const COUNTRIES: [
    RegExp,
    string,
][] = [
    [
        /\b(united states|u\.?s\.?a?|america)\b/,
        'US',
    ],
    [
        /\b(united kingdom|u\.?k\.?|britain|england)\b/,
        'GB',
    ],
    [
        /\bcanada\b/,
        'CA',
    ],
    [
        /\bgermany\b/,
        'DE',
    ],
    [
        /\b(netherlands|holland)\b/,
        'NL',
    ],
    [
        /\b(european union|eu|eea|europe)\b/,
        'EU',
    ],
]

type Resolved = {
    answer: string
    source: AnswerSource
    questionClass: string | null
}

const resolved = (answer: string, source: AnswerSource, questionClass: string | null = null): Resolved => ({
    answer,
    source,
    questionClass,
})

/** A fact the form asks for: the profile's answer, else `missing` (the person fills it; never guessed). */
const fact = (value: string | undefined, questionClass: string) =>
    value ? resolved(value, 'facts', questionClass) : resolved('', 'missing', questionClass)

/**
 * The answer of a question code knows: contacts and links (`profile`), the
 * EEO ones (always declined), and the facts of `applicationFacts`. Undefined
 * when the question is not one of them.
 */
export function standardAnswer(field: ApplyField, profile: ProfileDocument): Resolved | undefined {
    const text = words(`${field.key} ${field.label}`)
    const label = words(field.label)
    const key = words(field.key)
    const { person, applicationFacts } = profile
    const name = nameOf(profile)
    const options = hasOptions(field)

    if (field.type === 'file') return resolved('', 'file')
    // A consent or an acknowledgement is the person's to give, never Tailor's.
    if (
        /\b(privacy (policy|notice)|data (transfer|processing)|consent|acknowledge|i have read|i agree|terms and conditions)\b/.test(
            text,
        )
    )
        return resolved('', 'missing', 'consent')
    if (/\b(mailing|postal|home|street|shipping) address\b|\baddress (line|1|2)\b/.test(text))
        return resolved('', 'missing', 'address')
    if (/\blegal (birth )?name\b|\bname (as|on) (seen|shown|it appears)/.test(text))
        return resolved(name ? `${name.firstName} ${name.lastName}`.trim() : '', 'profile')
    if (/\blanguages? (do )?you speak\b|\bwhich languages\b|\blanguages you (speak|know)\b/.test(text)) {
        const spoken = profile.languages.filter(language => language.level !== 'none').map(language => language.name)
        if (field.type === 'multiselect')
            return fact(
                spoken
                    .map(language => pickOption(field.options ?? [], language))
                    .filter(option => option !== undefined)
                    .join('; ') || undefined,
                'languages',
            )
        if (!options)
            return fact(
                profile.languages.map(language => `${language.name} (${language.note || language.level})`).join(', ')
                    || undefined,
                'languages',
            )
    }
    if (/\bcurrent (company|employer)\b/.test(text) && !options)
        // The current employment the CV prints first (by `order`); every employment is in every CV (D-161).
        return resolved(
            profile.employments.filter(employment => employment.end === null).sort((a, b) => a.order - b.order)[0]
                ?.company.name ?? '',
            'profile',
        )
    if (/\b(gender|race|ethnicity|ethnic|veteran|disability|hispanic|latino|sexual orientation|pronouns?)\b/.test(text))
        return resolved(
            field.options?.find(option => DECLINE.test(option)) ?? (options ? '' : 'Prefer not to say'),
            'facts',
            'eeo',
        )
    // A yes/no question that mentions a word of a contact field (`mobile apps`, `email campaigns`) is not that field.
    const asks = /^(do|does|did|are|is|have|has|will|would|can|could)\b/.test(label)
    if (!asks) {
        if (/\b(first ?name|given name|fname)\b/.test(text)) return resolved(name?.firstName ?? '', 'profile')
        if (/\b(last ?name|surname|family name|lname)\b/.test(text)) return resolved(name?.lastName ?? '', 'profile')
        if (
            key === 'name'
            || [
                'name',
                'full name',
                'your name',
                'legal name',
                'full legal name',
            ].includes(label)
        )
            return resolved(name ? `${name.firstName} ${name.lastName}`.trim() : '', 'profile')
        if (/\be ?mail\b/.test(text)) return resolved(person.email ?? '', 'profile')
        if (/\b(phone|telephone)\b|\bmobile( number)?$/.test(text))
            return resolved(person.phone?.display ?? '', 'profile')
        if (/linkedin/.test(text)) return resolved(linkOrHandle(text, profile, 'linkedin'), 'profile')
        if (/github/.test(text)) return resolved(linkOrHandle(text, profile, 'github'), 'profile')
        if (/telegram/.test(text)) return resolved(person.telegram ? `@${person.telegram}` : '', 'profile')
        if (/\b(website|portfolio|personal site|homepage)\b/.test(text))
            return resolved(linkOf(profile, 'website', 'portfolio'), 'profile')
    }

    if (/\bsponsor/.test(text)) {
        const needs = applicationFacts.workAuthorization.needsSponsorship
        return fact(needs === undefined ? undefined : yesNo(field, needs), 'work_authorization.sponsorship')
    }
    if (/\b(authori[sz]ed|authori[sz]ation|right to work|eligible to work|legally (able|allowed))\b/.test(text)) {
        const country = COUNTRIES.find(([pattern]) => pattern.test(text))?.[1]
        const entry = applicationFacts.workAuthorization.byCountry.find(item => item.country === country)
        return fact(entry ? yesNo(field, entry.authorized) : undefined, 'work_authorization')
    }
    if (/\breloca/.test(text)) {
        const willing = applicationFacts.relocation.willing
        return fact(willing === undefined ? undefined : yesNo(field, willing), 'relocation')
    }
    if (
        /\bsalary\b|\b(expected|desired) (pay|rate|compensation)\b|\bcompensation expectations?\b|\b(usd|eur|gbp) ?\/ ?(month|monthly|year|yearly|annual)|\bgross or net\b/.test(
            text,
        )
    )
        return options ? resolved('', 'missing', 'salary') : fact(salaryOf(profile), 'salary')
    if (/\bnotice\b/.test(text)) return options ? resolved('', 'missing', 'notice') : fact(noticeOf(profile), 'notice')
    if (/\b(start date|when can you start|earliest (start|date)|available to start)\b/.test(text))
        return fact(
            applicationFacts.availableFrom
                ?? (applicationFacts.noticePeriodWeeks !== undefined ? noticeOf(profile) : undefined),
            'start_date',
        )
    if (/\b(on.?site|in.?office|in the office|hybrid|commute)\b/.test(text) && options) {
        const formats = applicationFacts.workFormats
        if (!formats.length) return resolved('', 'missing', 'work_format')
        const yes = /hybrid/.test(text) ? formats.includes('hybrid') : formats.includes('office')
        return fact(yesNo(field, yes), 'work_format')
    }
    if (/\bremote\b/.test(text) && options) {
        const formats = applicationFacts.workFormats
        return formats.length ? fact(yesNo(field, formats.includes('remote')), 'work_format') : resolved('', 'missing')
    }
    if (options) return undefined
    if (/\bcountry\b/.test(text) && !/\bauthori[sz]/.test(text))
        return resolved(
            /\bresiden/.test(text) ? (person.residence[0] ?? person.location.country) : person.location.country,
            'profile',
        )
    if (/\b(time ?zone)\b/.test(label) && /\b(location|where|work(ing)? from)\b/.test(label))
        return resolved(
            [
                [
                    person.location.city,
                    person.location.country,
                ]
                    .filter(Boolean)
                    .join(', '),
                person.location.timezone,
            ]
                .filter(Boolean)
                .join(', '),
            'profile',
        )
    if (/^(current )?(location|city)\b|\bwhere are you (based|located)\b|\bcurrent location\b/.test(label))
        return resolved(
            [
                person.location.city,
                person.location.country,
            ]
                .filter(Boolean)
                .join(', '),
            'profile',
        )
    return undefined
}

/** Kinds of open questions, for the answers bank (`questionClass`). */
const CLASSES: [
    RegExp,
    string,
][] = [
    [
        /\bwhy (do you want to|would you like to|are you interested in) (work|join)|\bwhy (us|this company|[a-z]+ as a company)\b|what (excites|attracts|draws) you (about|to) (us|this company|working)|why are you interested in (us|joining|working)/,
        'motivation.company',
    ],
    [
        /\bwhy (this|the) (role|position)\b|interest(ed)? in (this|the) (role|position)|what (excites|attracts|draws) you (about|to) (this|the) (role|position)/,
        'motivation.role',
    ],
    [
        /\b(tell us|tell me) about yourself\b|\bintroduce yourself\b|\babout you\b/,
        'about.self',
    ],
    [
        /\bhow did you (hear|find|learn) about\b|\breferr(ed|al) (by|source)\b/,
        'source',
    ],
    [
        /\b(proud|most (impressive|significant|challenging)|hardest (problem|thing))\b/,
        'experience.proud',
    ],
    [
        /\bcover letter\b/,
        'cover_letter',
    ],
]

/** The kind of an open question, when it is one code knows. */
export const questionClassOf = (field: ApplyField) =>
    CLASSES.find(([pattern]) => pattern.test(words(field.label)))?.[1] ?? null

/** An answer the person kept for this kind of question, in this language. */
export function bankAnswer(profile: ProfileDocument, questionClass: string | null, language: PackLanguage) {
    if (!questionClass) return undefined
    return profile.answers.find(answer => answer.questionClass === questionClass && answer.locale === language)
}

/** What code answers of the form before the model, and the questions left for it. */
export function planForm(form: ApplyForm | null, profile: ProfileDocument, language: PackLanguage) {
    const fields = form?.fields ?? []
    const known = new Map<
        string,
        Resolved & {
            bankAnswerId: string | null
        }
    >()
    const questions: (ApplyField & {
        questionClass: string | null
    })[] = []
    for (const field of fields) {
        const standard = standardAnswer(field, profile)
        if (standard) {
            known.set(field.key, {
                ...standard,
                bankAnswerId: null,
            })
            continue
        }
        const questionClass = questionClassOf(field)
        const kept = hasOptions(field) ? undefined : bankAnswer(profile, questionClass, language)
        if (kept) {
            known.set(field.key, {
                answer: kept.text.slice(0, ANSWER_MAX),
                source: 'bank',
                questionClass,
                bankAnswerId: kept.id,
            })
            continue
        }
        questions.push({
            ...field,
            questionClass,
        })
    }
    return {
        known,
        questions,
    }
}

/** A model's answer as stored: plain, clipped, and for a field with options only its options. */
export function cleanAnswer(field: ApplyField, answer: string): string {
    const plain = answer
        .replace(/\s+[—–]\s+/g, ', ')
        .replace(/[—–]/g, '-')
        .trim()
        .slice(0, ANSWER_MAX)
    if (!hasOptions(field)) return plain
    const options =
        field.options
        ?? (field.type === 'boolean'
            ? [
                  'Yes',
                  'No',
              ]
            : [])
    if (field.type !== 'multiselect') return pickOption(options, plain) ?? ''
    return [
        ...new Set(
            plain
                .split(/[;\n]/)
                .map(part => pickOption(options, part))
                .filter(part => part !== undefined),
        ),
    ].join('; ')
}

/**
 * Every field of the form, in its order: code's answers, then the model's for
 * the rest (a reused bank answer kept as `bank` when the model took it as
 * is); an empty model answer stays empty for the person to fill.
 */
export function formAnswers(
    form: ApplyForm | null,
    profile: ProfileDocument,
    plan: ReturnType<typeof planForm>,
    written: {
        key: string
        answer: string
        bankAnswerId: string | null
    }[],
): PackFormAnswer[] {
    const byKey = new Map(
        written.map(item => [
            item.key,
            item,
        ]),
    )
    return (form?.fields ?? []).map(field => {
        const base = {
            key: field.key,
            label: field.label,
            type: field.type,
            required: field.required,
            ...(field.options
                ? {
                      options: field.options,
                  }
                : {}),
            edited: false,
        }
        const known = plan.known.get(field.key)
        if (known)
            return {
                ...base,
                answer: known.answer,
                source: known.source,
                bankAnswerId: known.bankAnswerId,
                questionClass: known.questionClass,
            }
        const question = plan.questions.find(item => item.key === field.key)
        const own = byKey.get(field.key)
        const answer = cleanAnswer(field, own?.answer ?? '')
        const kept = own?.bankAnswerId ? profile.answers.find(item => item.id === own.bankAnswerId) : undefined
        return {
            ...base,
            answer,
            source: !answer ? 'missing' : kept && kept.text.trim() === answer ? 'bank' : 'generated',
            bankAnswerId: kept?.id ?? null,
            questionClass: question?.questionClass ?? null,
        }
    })
}
