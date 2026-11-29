import { registerAs } from '@nestjs/config'
import { env } from './env.js'

/** Service name: logs, metrics, connection names. */
export const SERVICE_NAME = 'tailor-api-generator'

const base = (url: string) => url.replace(/\/+$/, '')

export const appConfig = registerAs('app', () => ({
    service: SERVICE_NAME,
    nodeEnv: env().NODE_ENV,
    production: env().NODE_ENV === 'production',
    port: env().PORT,
    version: env().APP_VERSION,
    logLevel: env().LOG_LEVEL,
    trustProxyHops: env().TRUST_PROXY_HOPS,
    shutdownDelayMs: env().SHUTDOWN_DELAY_MS,
    metricsPort: env().METRICS_PORT,
}))

export const dbConfig = registerAs('db', () => ({
    url: env().DATABASE_URL,
    max: env().DATABASE_POOL_MAX,
}))

export const rabbitConfig = registerAs('rabbit', () => ({
    url: env().RABBITMQ_URL,
}))

export const accessConfig = registerAs('access', () => ({
    mode: env().ACCESS_MODE,
    jwksUrl: env().ID_JWKS_URL,
    issuer: env().TOKEN_ISSUER,
    audience: env().TOKEN_AUDIENCE,
}))

export const internalConfig = registerAs('internal', () => ({
    token: env().INTERNAL_API_TOKEN,
}))

export const catalogConfig = registerAs('catalog', () => ({
    url: base(env().CATALOG_URL),
    token: env().CATALOG_TOKEN,
}))

export const profileConfig = registerAs('profile', () => ({
    url: base(env().PROFILE_URL),
    token: env().PROFILE_TOKEN,
}))

export const parserConfig = registerAs('parser', () => ({
    url: base(env().PARSER_URL),
    token: env().PARSER_TOKEN,
}))

export const llmConfig = registerAs('llm', () => ({
    url: base(env().LLM_GATEWAY_URL),
    key: env().LLM_GATEWAY_KEY,
    model: env().LLM_MATCH_MODEL,
    effort: env().LLM_MATCH_EFFORT,
}))

export const matchConfig = registerAs('match', () => ({
    onApplicationCreated: env().MATCH_ON_APPLICATION_CREATED,
    cvOnApplicationMatch: env().CV_ON_APPLICATION_MATCH,
}))

export const cvConfig = registerAs('cv', () => ({
    model: env().LLM_CV_MODEL,
    effort: env().LLM_CV_EFFORT,
    publicUrl: base(env().CV_PUBLIC_URL),
    pdftoppm: env().PDFTOPPM_PATH,
}))

export const texConfig = registerAs('tex', () => ({
    url: base(env().TEX_URL),
    token: env().TEX_TOKEN,
    concurrency: env().TEX_CONCURRENCY,
}))

export const storageConfig = registerAs('storage', () => ({
    driver: env().STORAGE_DRIVER,
    dir: env().STORAGE_DIR,
    endpoint: env().R2_ENDPOINT,
    accessKeyId: env().R2_ACCESS_KEY_ID,
    secretAccessKey: env().R2_SECRET_ACCESS_KEY,
    bucket: env().R2_BUCKET,
    prefix: env().R2_PREFIX,
}))

export const packConfig = registerAs('pack', () => ({
    model: env().LLM_PACK_MODEL,
    effort: env().LLM_PACK_EFFORT,
}))
