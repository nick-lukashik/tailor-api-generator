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

export const catalogConfig = registerAs('catalog', () => ({
    url: base(env().CATALOG_URL),
    token: env().CATALOG_TOKEN,
}))

export const profileConfig = registerAs('profile', () => ({
    url: base(env().PROFILE_URL),
    token: env().PROFILE_TOKEN,
}))

export const llmConfig = registerAs('llm', () => ({
    url: base(env().LLM_GATEWAY_URL),
    key: env().LLM_GATEWAY_KEY,
    model: env().LLM_MATCH_MODEL,
    effort: env().LLM_MATCH_EFFORT,
}))

export const matchConfig = registerAs('match', () => ({
    onApplicationCreated: env().MATCH_ON_APPLICATION_CREATED,
}))
