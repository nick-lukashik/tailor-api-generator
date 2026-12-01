import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { Test } from '@nestjs/testing'
import { sql } from 'drizzle-orm'
import { Logger } from 'nestjs-pino'
import request from 'supertest'
import { inject } from 'vitest'
import { TAILOR_ROLE } from '../src/access/access.guard.js'
import { configureApp } from '../src/app.setup.js'
import { DB } from '../src/common/database/database.js'
import { Metrics } from '../src/common/metrics/metrics.js'
import { env } from '../src/config/env.js'
import type { Db } from '../src/db/types.js'
import { applicationCreatedQueue } from '../src/match/application-created.consumer.js'
import { GENERATOR_PRODUCER } from '../src/match/match.events.js'
import { connectBus } from './bus.js'
import { AUDIENCE, ISSUER, startIdentity } from './identity.js'
import {
    CATALOG_TEST_TOKEN,
    LLM_TEST_KEY,
    PARSER_TEST_TOKEN,
    PROFILE_TEST_TOKEN,
    startInternal,
    startLlmGateway,
    startTex,
    TEST_FAMILIES,
    TEX_TEST_TOKEN,
} from './stand-ins.js'

/** The person every test acts as unless it says otherwise. */
export const OWNER = '019a5f00-0000-7000-8000-00000000a001'

/** The service token of `/api/v1/internal/*` in tests (the gateway's). */
export const INTERNAL_TOKEN = 'test-internal-token-0123456789abcdef'

export type TestApp = Awaited<ReturnType<typeof startApp>>

/**
 * The real AppModule against the shared Postgres and RabbitMQ and stand-ins
 * for id-api, the internal routes of tailor-api-catalog and tailor-api-profile, the model gateway and tailor-api-tex
 * (files in a temporary folder), listening on a random
 * port, in the `token` access mode. Every file starts from empty tables. An override that is undefined unsets the
 * variable. `http()` calls as nobody; `as(userId)` with that person's token;
 * `events` is what the service published since the start; `bus` publishes
 * what another service would.
 */
export async function startApp(overrides: Record<string, string | undefined> = {}) {
    const identity = await startIdentity()
    const catalog = await startInternal(CATALOG_TEST_TOKEN)
    const profile = await startInternal(PROFILE_TEST_TOKEN)
    const parser = await startInternal(PARSER_TEST_TOKEN)
    parser.put('/skill-families', TEST_FAMILIES)
    parser.put('/versions', {
        promptVersion: 4,
        formatVersion: 4,
    })
    const llm = await startLlmGateway()
    const tex = await startTex()
    const files = await mkdtemp(join(tmpdir(), 'generator-files-'))
    const bus = await connectBus(inject('rabbitmqUrl'))
    await bus.purge([
        applicationCreatedQueue.name,
    ])
    const events = await bus.listen(GENERATOR_PRODUCER)
    Object.assign(process.env, {
        NODE_ENV: 'test',
        LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? 'silent',
        APP_VERSION: 'test',
        METRICS_PORT: '0',
        DATABASE_URL: inject('databaseUrl'),
        RABBITMQ_URL: inject('rabbitmqUrl'),
        ACCESS_MODE: 'token',
        ID_JWKS_URL: identity.jwksUrl,
        TOKEN_ISSUER: ISSUER,
        TOKEN_AUDIENCE: AUDIENCE,
        CATALOG_URL: catalog.url,
        CATALOG_TOKEN: CATALOG_TEST_TOKEN,
        PROFILE_URL: profile.url,
        PROFILE_TOKEN: PROFILE_TEST_TOKEN,
        PARSER_URL: parser.url,
        PARSER_TOKEN: PARSER_TEST_TOKEN,
        INTERNAL_API_TOKEN: INTERNAL_TOKEN,
        LLM_GATEWAY_URL: llm.url,
        LLM_GATEWAY_KEY: LLM_TEST_KEY,
        LLM_MATCH_MODEL: 'test-model',
        LLM_MATCH_EFFORT: 'medium',
        LLM_CV_MODEL: 'test-cv-model',
        LLM_CV_EFFORT: 'low',
        TEX_URL: tex.url,
        TEX_TOKEN: TEX_TEST_TOKEN,
        TEX_CONCURRENCY: '2',
        STORAGE_DRIVER: 'local',
        STORAGE_DIR: files,
        CV_PUBLIC_URL: 'https://cv.example.com',
        PDFTOPPM_PATH: fileURLToPath(new URL('./fake-pdftoppm.mjs', import.meta.url)),
    })
    for (const [name, value] of Object.entries(overrides)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
    }
    env.reset()

    const { AppModule } = await import('../src/app.module.js')
    const moduleRef = await Test.createTestingModule({
        imports: [
            AppModule,
        ],
    }).compile()
    const app = moduleRef.createNestApplication<NestExpressApplication>({
        bufferLogs: true,
    })
    app.useLogger(app.get(Logger))
    configureApp(app)
    await app.init()

    const db = app.get<Db>(DB)
    await db.execute(sql`truncate match_runs, cvs, packs, outbox, inbox`)
    await db.execute(sql`delete from pgboss.job`)
    await app.listen(0, '127.0.0.1')
    const { registry } = app.get(Metrics)

    const http = () => request(app.getHttpServer())
    const tokens = new Map<string, string>()
    const bearer = async (userId: string, roles: string[]) => {
        const key = `${userId} ${roles.join(',')}`
        const cached =
            tokens.get(key)
            ?? (await identity.bearer(userId, {
                roles,
            }))
        tokens.set(key, cached)
        return cached
    }

    return {
        app,
        db,
        identity,
        catalog,
        profile,
        parser,
        llm,
        tex,
        files,
        bus,
        events,
        http,
        /** Requests with the access token of `userId` (the owner by default), with the `tailor` role unless `roles` says otherwise. */
        as: async (
            userId = OWNER,
            roles = [
                TAILOR_ROLE,
            ],
        ) => {
            const authorization = await bearer(userId, roles)
            return {
                get: (path: string) => http().get(path).set('authorization', authorization),
                post: (path: string) => http().post(path).set('authorization', authorization),
                put: (path: string) => http().put(path).set('authorization', authorization),
                patch: (path: string) => http().patch(path).set('authorization', authorization),
            }
        },
        /** Sum of a metric's series that carry `labels` (0 when none). */
        metric: async (name: string, labels: Record<string, string> = {}) => {
            const metric = registry.getSingleMetric(name)
            if (!metric) throw new Error(`no metric ${name}`)
            const { values } = await metric.get()
            return values
                .filter(value => Object.entries(labels).every(([key, label]) => value.labels[key] === label))
                .reduce((sum, value) => sum + value.value, 0)
        },
        close: async () => {
            await app.close()
            await bus.close()
            await identity.close()
            await catalog.close()
            await profile.close()
            await parser.close()
            await llm.close()
            await tex.close()
        },
    }
}

/** Polls until `check` returns a value (not undefined), or fails after `timeoutMs`. */
export async function eventually<T>(check: () => Promise<T | undefined>, timeoutMs = 15_000): Promise<T> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
        const value = await check()
        if (value !== undefined) return value
        if (Date.now() > deadline) throw new Error('condition not met within the timeout')
        await new Promise(resolve => setTimeout(resolve, 50))
    }
}
