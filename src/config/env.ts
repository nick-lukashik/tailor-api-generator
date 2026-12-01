import { z } from 'zod'
import {
    baseEnvSchema,
    defineEnv,
    metricsEnvSchema,
    postgresEnvSchema,
    rabbitEnvSchema,
} from '../common/config/define-env.js'

/** `token`: access tokens of id-api; `open`: no accounts, everyone is one local person. */
export const accessModes = [
    'token',
    'open',
] as const

/** `s3`: Cloudflare R2 through its S3 API; `local`: a folder on disk (stands and tests). */
export const storageDrivers = [
    's3',
    'local',
] as const

/** Every variable this service reads. Nothing else touches process.env. */
export const envSchema = baseEnvSchema
    .extend(postgresEnvSchema.shape)
    .extend(rabbitEnvSchema.shape)
    .extend(metricsEnvSchema.shape)
    .extend({
        /** `open` is for local stands and e2e only: no token is asked for. Refused in production. */
        ACCESS_MODE: z.enum(accessModes).default('token'),
        /** Access tokens of id-api (JWKS, issuer, audience). */
        ID_JWKS_URL: z.url().default('http://id-api.prod.svc/.well-known/jwks.json'),
        TOKEN_ISSUER: z.url().default('https://id.nick-lukashik.com'),
        TOKEN_AUDIENCE: z.string().min(1).default('nick-lukashik'),
        /** The token other services call `/api/v1/internal/*` with (tailor-api-gateway). */
        INTERNAL_API_TOKEN: z.string().min(32, {
            error: 'at least 32 characters',
        }),
        /** tailor-api-catalog: the vacancy, with its INTERNAL_API_TOKEN. */
        CATALOG_URL: z.url().default('http://tailor-api-catalog.prod.svc'),
        CATALOG_TOKEN: z.string().min(32, {
            error: 'at least 32 characters (the INTERNAL_API_TOKEN of tailor-api-catalog)',
        }),
        /** tailor-api-profile: the person's profile and base CV, with its INTERNAL_API_TOKEN. */
        PROFILE_URL: z.url().default('http://tailor-api-profile.prod.svc'),
        PROFILE_TOKEN: z.string().min(32, {
            error: 'at least 32 characters (the INTERNAL_API_TOKEN of tailor-api-profile)',
        }),
        /** tailor-api-parser: the families of technologies (D-164), with its INTERNAL_API_TOKEN. */
        PARSER_URL: z.url().default('http://tailor-api-parser.prod.svc'),
        PARSER_TOKEN: z.string().min(32, {
            error: 'at least 32 characters (the INTERNAL_API_TOKEN of tailor-api-parser)',
        }),
        /** The platform model gateway (OpenAI-compatible) and this service's client key in it. */
        LLM_GATEWAY_URL: z.url().default('http://llm-gateway.prod.svc'),
        LLM_GATEWAY_KEY: z.string().min(32, {
            error: 'at least 32 characters (the client key of tailor-api-generator in llm-gateway)',
        }),
        /** The model that matches and its reasoning effort (`GET /api/v1/models` of the gateway). */
        LLM_MATCH_MODEL: z.string().min(1).max(100).default('claude-sonnet-5-5'),
        LLM_MATCH_EFFORT: z.string().min(1).max(20).default('medium'),
        /** Whether a new application (`tracker.application.created.v1`) is matched at once. */
        MATCH_ON_APPLICATION_CREATED: z.stringbool().default(true),
        /** Whether a succeeded match of an application with no CV yet starts its first CV (`generator.cv-for-application`). */
        CV_ON_APPLICATION_MATCH: z.stringbool().default(false),
        /** The model that writes a tailored CV (bullets and summary) and its effort. */
        LLM_CV_MODEL: z.string().min(1).max(100).default('claude-sonnet-5-5'),
        LLM_CV_EFFORT: z.string().min(1).max(20).default('low'),
        /** The model that writes a pack (the texts and the form answers) and its effort. */
        LLM_PACK_MODEL: z.string().min(1).max(100).default('claude-sonnet-5-5'),
        LLM_PACK_EFFORT: z.string().min(1).max(20).default('low'),
        /** tailor-api-tex, the PDF tool, with its INTERNAL_API_TOKEN. */
        TEX_URL: z.url().default('http://tailor-api-tex.prod.svc'),
        TEX_TOKEN: z.string().min(32, {
            error: 'at least 32 characters (the INTERNAL_API_TOKEN of tailor-api-tex)',
        }),
        /** Builds this pod sends tailor-api-tex at once: tailor-api-tex has 2 slots and answers 429 to a third (D-133). */
        TEX_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
        /** Where CV files live: `s3` (Cloudflare R2 in prod) or `local` (a folder; stands and tests only). */
        STORAGE_DRIVER: z.enum(storageDrivers).default('s3'),
        /** The folder of the `local` driver. */
        STORAGE_DIR: z.string().min(1).default('./var/files'),
        /** R2's S3 API: endpoint and keys (secrets), set together for the `s3` driver. */
        R2_ENDPOINT: z.url().optional(),
        R2_ACCESS_KEY_ID: z.string().min(1).optional(),
        R2_SECRET_ACCESS_KEY: z.string().min(1).optional(),
        R2_BUCKET: z
            .string()
            .regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/, {
                error: 'an R2 bucket name: lowercase letters, digits and -',
            })
            .default('nl-files-prod'),
        /** Every key of this service starts with it (one bucket for the platform). */
        R2_PREFIX: z
            .string()
            .regex(/^([a-z0-9-]+\/)*$/, {
                error: 'empty, or lowercase path segments each ending with /',
            })
            .default('tailor/'),
        /** poppler's pdftoppm, for the CV preview PNG (in the image; D-154). */
        PDFTOPPM_PATH: z.string().min(1).default('pdftoppm'),
        /** Where public CV links point: `<CV_PUBLIC_URL>/<application id>/<file name>`. */
        CV_PUBLIC_URL: z.url().default('https://cv.nick-lukashik.com'),
    })
    .refine(value => !(value.ACCESS_MODE === 'open' && value.NODE_ENV === 'production'), {
        error: 'ACCESS_MODE=open is for local stands and tests only, never in production',
        path: [
            'ACCESS_MODE',
        ],
    })
    .refine(value => !(value.STORAGE_DRIVER === 'local' && value.NODE_ENV === 'production'), {
        error: 'STORAGE_DRIVER=local is for local stands and tests only, never in production',
        path: [
            'STORAGE_DRIVER',
        ],
    })
    .refine(
        value =>
            value.STORAGE_DRIVER !== 's3'
            || [
                value.R2_ENDPOINT,
                value.R2_ACCESS_KEY_ID,
                value.R2_SECRET_ACCESS_KEY,
            ].every(item => item !== undefined),
        {
            error: 'STORAGE_DRIVER=s3 needs R2_ENDPOINT, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY',
            path: [
                'R2_ENDPOINT',
            ],
        },
    )

export type Env = z.output<typeof envSchema>

export const env = defineEnv(envSchema)
