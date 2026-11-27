/*
 * The title of a tailored CV (its headline and file name): the model chooses
 * it by the person's rule (`cvRules.title`, D-163); code only checks that it
 * can be printed and named, else the base CV's title stands.
 */

export const CV_TITLE_MAX = 60

const PRINTABLE_ASCII = /^[\x20-\x7E]+$/

const clean = (value: string) =>
    value
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^["'`]+|["'`]+$/g, '')
        .trim()

/** The title when it can be printed: plain English with a letter, at most 60 characters. */
export function validCvTitle(value: string | null | undefined): string | undefined {
    const title = clean(value ?? '')
    if (!title || title.length > CV_TITLE_MAX || !PRINTABLE_ASCII.test(title) || !/[A-Za-z]/.test(title))
        return undefined
    return title
}

/** The CV's title: the model's by the person's rule, else the base CV's. */
export const cvTitle = (input: { proposed: string | null | undefined; base: string }) =>
    validCvTitle(input.proposed) ?? clean(input.base).slice(0, 120).trim()
