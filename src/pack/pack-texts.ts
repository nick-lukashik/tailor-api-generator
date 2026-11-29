import type { ProfileDocument } from '../profile/profile.schemas.js'
import { LINKEDIN_MAX, NAME_SLOT, SIGNATURE_SLOT, TELEGRAM_MAX } from './pack.prompt.js'
import {
    CV_LINK,
    type PackAnswer,
    type PackCheck,
    type PackContent,
    type PackFormAnswer,
    type PackLanguage,
} from './pack-format.js'

const SUBJECT_MAX = 150

/** No long dash in any text: a spaced one becomes a comma, a bare one a hyphen. */
const plain = (value: string) =>
    value
        .replace(/\s+[—–]\s+/g, ', ')
        .replace(/[—–]/g, '-')
        .trim()

/** At most `max` characters: the last whole sentence that keeps half of them, else the last whole word and `…`. */
export function clip(value: string, max: number): string {
    if (value.length <= max) return value
    const cut = value.slice(0, max)
    const sentenceEnd = Math.max(
        ...[
            ...cut.matchAll(/[.!?)](?=\s|$)/g),
        ].map(match => match.index + 1),
        -1,
    )
    if (sentenceEnd >= max / 2) return cut.slice(0, sentenceEnd).trimEnd()
    const word = value.slice(0, max - 1).replace(/\s+\S*$/, '')
    return `${word.trimEnd()}…`
}

/**
 * The text with the CV link in place of `{cvUrl}`, at most `max` characters:
 * when longer, the text without the link is clipped and the link goes on its
 * own line, so it is never cut. Without a CV the slot and its line go.
 * `required`: the link is added when the model left it out.
 */
export function withLink(template: string, url: string | null, max: number, required: boolean): string {
    if (!url)
        return clip(
            template
                .split('\n')
                .filter(line => !line.includes(CV_LINK))
                .join('\n')
                .replace(/\n{3,}/g, '\n\n')
                .trim(),
            max,
        )
    const source = required && !template.includes(CV_LINK) ? `${template}\n\n${CV_LINK}` : template
    const full = source.split(CV_LINK).join(url)
    if (full.length <= max) return full
    if (!source.includes(CV_LINK)) return clip(full, max)
    const rest = source
        .split(CV_LINK)
        .join('')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    if (url.length + 2 >= max) return clip(rest, max)
    return `${clip(rest, max - url.length - 2)}\n\n${url}`
}

/** How the person signs in a language: their signature, else their name, else the English ones. */
export function signatureOf(profile: ProfileDocument, language: PackLanguage): string {
    const signature =
        profile.person.signatures.find(item => item.locale === language)
        ?? profile.person.signatures.find(item => item.locale === 'en')
    if (signature) return signature.text
    const name = profile.person.names.find(item => item.locale === language) ?? profile.person.names[0]
    return name ? `${name.firstName} ${name.lastName}`.trim() : ''
}

export const firstNameOf = (profile: ProfileDocument, language: PackLanguage) =>
    (profile.person.names.find(item => item.locale === language) ?? profile.person.names[0])?.firstName ?? ''

/** The texts the model wrote and the claim check reads: the four messages and the generated answers. */
export function checkItems(answer: PackAnswer, generated: Set<string>) {
    return [
        {
            target: 'coverLetter',
            text: answer.coverLetter,
        },
        {
            target: 'emailBody',
            text: answer.emailBody,
        },
        {
            target: 'telegram',
            text: answer.telegram,
        },
        {
            target: 'linkedin',
            text: answer.linkedin,
        },
        ...answer.answers
            .filter(item => generated.has(item.key) && item.answer.trim())
            .map(item => ({
                target: `answer:${item.key}`,
                text: item.answer,
            })),
    ]
}

export type PackCheckRecord = {
    rounds: number
    checked: number
    flagged: {
        target: string
        problems: string[]
        /** `rewritten`: the rewrite held; `kept_with_warning`: a text still flagged, shown with its problems; `emptied`: an answer left for the person. */
        outcome: 'rewritten' | 'kept_with_warning' | 'emptied'
    }[]
    answers: PackCheck[]
}

/** Items round 2 checks: the rewrites of what round 1 flagged. */
export const recheckItems = (first: PackCheck) =>
    first.items
        .filter(item => !item.supported && item.rewrite?.trim())
        .map(item => ({
            target: item.target,
            text: item.rewrite ?? '',
        }))

/**
 * The model's answer after the claim check (as D-153): a flagged item takes
 * its rewrite; flagged again (or without a rewrite), a text keeps the rewrite
 * with a warning for the person, a form answer is emptied for the person to
 * fill.
 */
export function applyCheck(
    answer: PackAnswer,
    checks: PackCheck[],
    checked: number,
): {
    answer: PackAnswer
    record: PackCheckRecord
    warnings: PackContent['warnings']
} {
    const [first, second] = checks
    const flagged: PackCheckRecord['flagged'] = []
    const warnings: PackContent['warnings'] = []
    let out: PackAnswer = {
        ...answer,
        answers: answer.answers.map(item => ({
            ...item,
        })),
    }
    const set = (target: string, text: string) => {
        if (target.startsWith('answer:')) {
            const key = target.slice('answer:'.length)
            out.answers = out.answers.map(item =>
                item.key === key
                    ? {
                          ...item,
                          answer: text,
                          bankAnswerId: null,
                      }
                    : item,
            )
        } else if (target === 'coverLetter' || target === 'emailBody' || target === 'telegram' || target === 'linkedin')
            out = {
                ...out,
                [target]: text,
            }
    }
    const seen = new Set<string>()
    for (const item of first?.items ?? []) {
        if (item.supported || seen.has(item.target)) continue
        seen.add(item.target)
        const rewrite = item.rewrite?.trim() ? item.rewrite : null
        const again = second?.items.find(entry => entry.target === item.target)
        const holds = rewrite !== null && again?.supported === true
        const problems = item.problems.map(problem => problem.slice(0, 300)).slice(0, 10)
        if (holds) {
            set(item.target, rewrite)
            flagged.push({
                target: item.target,
                problems,
                outcome: 'rewritten',
            })
        } else if (item.target.startsWith('answer:')) {
            set(item.target, '')
            flagged.push({
                target: item.target,
                problems,
                outcome: 'emptied',
            })
        } else {
            if (rewrite) set(item.target, rewrite)
            warnings.push({
                target: item.target,
                problems: again?.problems.length ? again.problems : problems,
            })
            flagged.push({
                target: item.target,
                problems,
                outcome: 'kept_with_warning',
            })
        }
    }
    return {
        answer: out,
        record: {
            rounds: checks.length,
            checked,
            flagged,
            answers: checks,
        },
        warnings,
    }
}

/** The texts as stored: plain, the name, signature and CV link written in, the limits kept. */
export function finishTexts(
    answer: PackAnswer,
    context: {
        cvUrl: string | null
        name: string
        signature: string
    },
): PackContent['texts'] {
    const slots = (value: string) =>
        plain(value).split(NAME_SLOT).join(context.name).split(SIGNATURE_SLOT).join(context.signature)
    const text = (value: string) => ({
        text: value,
        edited: false,
    })
    return {
        coverLetter: text(withLink(slots(answer.coverLetter), context.cvUrl, Number.POSITIVE_INFINITY, false)),
        emailSubject: text(clip(slots(answer.emailSubject).replace(/\s+/g, ' '), SUBJECT_MAX)),
        emailBody: text(withLink(slots(answer.emailBody), context.cvUrl, Number.POSITIVE_INFINITY, true)),
        telegram: text(
            withLink(slots(answer.telegram), context.cvUrl, TELEGRAM_MAX + (context.cvUrl?.length ?? 0) + 2, true),
        ),
        linkedin: text(withLink(slots(answer.linkedin), context.cvUrl, LINKEDIN_MAX, false)),
    }
}

/** The form answers with the person's name written in where a model answer has the slot. */
export const finishAnswers = (answers: PackFormAnswer[], name: string) =>
    answers.map(item => ({
        ...item,
        answer: item.answer.split(NAME_SLOT).join(name).split(SIGNATURE_SLOT).join(name),
    }))
