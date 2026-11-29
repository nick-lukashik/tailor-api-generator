import { CV_PROMPT_VERSION } from '../cv/cv.prompts.js'
import { MATCH_PROMPT_VERSION } from '../match/match.prompt.js'
import { MATCH_FORMAT_VERSION } from '../match/match-format.js'
import { PACK_PROMPT_VERSION } from '../pack/pack.prompt.js'

/*
 * "Built by older rules" (D-175): a match, a CV or a pack records the versions
 * it was built with (its own prompt and format, the vacancy's version and the
 * prompt and format of the vacancy's parse). It is stale when any of them is
 * older than current. Nothing is rebuilt by itself; the person rebuilds with
 * the create routes, which always build anew with the current rules.
 */

/** The parser's current versions (`GET /internal/versions`); unknown while the parser does not answer. */
export type ParserVersions = {
    promptVersion: number
    formatVersion: number
}

/** What a built part recorded of its vacancy. */
export type VacancyBuild = {
    vacancyVersion: number | null
    vacancyPromptVersion: number | null
    vacancyFormatVersion: number | null
}

/** The vacancy now: its current version and whether its parse is stale (the catalog's card). */
export type VacancyNow = {
    version: number
    parseStale: boolean
}

const older = (value: number | null, current: number | undefined) =>
    value !== null && current !== undefined && value < current

/** The vacancy as a part used it is older than now: a newer parse exists, or its parse is of older versions. */
export const vacancyStale = (build: VacancyBuild, parser?: ParserVersions, now?: VacancyNow) =>
    older(build.vacancyVersion, now?.version)
    || older(build.vacancyPromptVersion, parser?.promptVersion)
    || older(build.vacancyFormatVersion, parser?.formatVersion)

export const matchStale = (
    row: VacancyBuild & {
        promptVersion: number
        formatVersion: number
    },
    parser?: ParserVersions,
    now?: VacancyNow,
) =>
    row.promptVersion < MATCH_PROMPT_VERSION
    || row.formatVersion < MATCH_FORMAT_VERSION
    || vacancyStale(row, parser, now)

export const cvStale = (
    row: VacancyBuild & {
        promptVersion: number
    },
    parser?: ParserVersions,
    now?: VacancyNow,
) => row.promptVersion < CV_PROMPT_VERSION || vacancyStale(row, parser, now)

export const packStale = (
    row: VacancyBuild & {
        promptVersion: number
    },
    parser?: ParserVersions,
    now?: VacancyNow,
) => row.promptVersion < PACK_PROMPT_VERSION || vacancyStale(row, parser, now)
