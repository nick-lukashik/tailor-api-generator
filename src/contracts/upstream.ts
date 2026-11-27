import { readFileSync } from 'node:fs'
import type { components as Catalog } from './catalog.js'
import type { components as Parser } from './parser.js'
import type { components as Profile } from './profile.js'

/*
 * What this service knows of the services it calls: the types generated
 * from their OpenAPI snapshots (`contracts/<service>.openapi.json`, `pnpm
 * contracts:pull`, D-180) and, at run time, the snapshots for an enum this
 * service's own contract repeats. No copy of another service's schemas.
 */

/** Everything matching, the CV and the materials read of a person (tailor-api-profile's `CvInput`). */
export type CvInput = Profile['schemas']['CvInput']
/** The profile as this service reads it: the CV input. */
export type ProfileDocument = CvInput
export type ProfileCase = Profile['schemas']['ProfileCase']

/** The vacancy in the single format (tailor-api-parser's, served by tailor-api-catalog). */
export type Vacancy = Catalog['schemas']['Vacancy']
export type VacancyCard = Catalog['schemas']['VacancyCard']
export type ApplyField = Catalog['schemas']['ApplyField']
export type ApplyForm = Pick<Catalog['schemas']['CatalogApplyForm'], 'source' | 'url'> & {
    fields: ApplyField[]
}

/** The families of technologies (D-164) of tailor-api-parser's dictionary. */
export type SkillFamilies = Parser['schemas']['SkillFamilies']['families']

type JsonSchema = {
    enum?: unknown[]
    properties?: Record<string, JsonSchema>
}

/** An upstream's snapshot, from src/contracts or dist/contracts alike. */
const contractOf = (
    service: string,
): {
    components?: {
        schemas?: Record<string, JsonSchema>
    }
} => JSON.parse(readFileSync(new URL(`../../contracts/${service}.openapi.json`, import.meta.url), 'utf8'))

function enumOf<T extends string>(
    service: string,
    schema: string,
    property: string,
): [
    T,
    ...T[],
] {
    const values = contractOf(service).components?.schemas?.[schema]?.properties?.[property]?.enum
    if (!values?.length) throw new Error(`no enum ${schema}.${property} in the contract of ${service}`)
    return values as [
        T,
        ...T[],
    ]
}

/** The types of an apply-form field, as the pack's answers repeat them. */
export const applyFieldTypes = enumOf<ApplyField['type']>('catalog', 'ApplyField', 'type')
