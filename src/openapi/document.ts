import 'reflect-metadata'
import { readFileSync } from 'node:fs'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { configureRoutes } from '../app.setup.js'
import { createOpenApiDocument } from '../common/openapi/openapi.js'
import { SERVICE_NAME } from '../config/config.js'
import { env } from '../config/env.js'

/** `openapi.json` at the repository root, from src/openapi or dist/openapi alike. */
export const OPENAPI_FILE = new URL('../../openapi.json', import.meta.url)

const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
    version: string
}

/**
 * Placeholders for the env schema: the app is built in preview mode (the
 * module graph and its routes, no provider made, so nothing connects to
 * Postgres, RabbitMQ or another service). The version is the package's, so
 * the file does not change with the build.
 */
const PLACEHOLDERS = {
    DATABASE_URL: 'postgres://openapi:openapi@127.0.0.1:1/openapi',
    RABBITMQ_URL: 'amqp://openapi:openapi@127.0.0.1:1',
    CATALOG_TOKEN: 'openapi-placeholder-token-0123456789abcdef',
    PROFILE_TOKEN: 'openapi-placeholder-token-0123456789abcdef',
    PARSER_TOKEN: 'openapi-placeholder-token-0123456789abcdef',
    LLM_GATEWAY_KEY: 'openapi-placeholder-token-0123456789abcdef',
    TEX_TOKEN: 'openapi-placeholder-token-0123456789abcdef',
    INTERNAL_API_TOKEN: 'openapi-placeholder-token-0123456789abcdef',
    STORAGE_DRIVER: 'local',
}

/** The service's OpenAPI document, as `/openapi.json` serves it but for `info.version`. */
export async function buildOpenApiDocument() {
    for (const [name, value] of Object.entries(PLACEHOLDERS)) process.env[name] ??= value
    Object.assign(process.env, {
        APP_VERSION: version,
        METRICS_PORT: '0',
        LOG_LEVEL: 'silent',
    })
    env.reset()
    const { AppModule } = await import('../app.module.js')
    const app = await NestFactory.create<NestExpressApplication>(AppModule, {
        preview: true,
        logger: false,
        abortOnError: false,
    })
    try {
        configureRoutes(app)
        return createOpenApiDocument(app, {
            title: SERVICE_NAME,
            version,
        })
    } finally {
        await app.close()
    }
}

/** The document as the committed file holds it: two-space JSON and a final newline. */
export const openApiText = (document: unknown) => `${JSON.stringify(document, null, 2)}\n`
