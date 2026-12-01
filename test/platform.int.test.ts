import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { HealthRegistry } from '../src/common/health/health.registry.js'
import { Metrics } from '../src/common/metrics/metrics.js'
import { startApp, type TestApp } from './harness.js'

describe('health, OpenAPI, metrics', () => {
    let t: TestApp

    beforeAll(async () => {
        t = await startApp()
    })
    afterAll(async () => {
        await t?.close()
    })

    it('live answers without checking dependencies', async () => {
        const res = await t.http().get('/health/live')
        expect(res.status).toBe(200)
        expect(res.headers['x-app-version']).toBe('test')
    })

    it('ready reports Postgres, RabbitMQ, tailor-api-catalog, tailor-api-profile and tailor-api-tex', async () => {
        const res = await t.http().get('/health/ready')
        expect(res.status).toBe(200)
        expect(res.body.status).toBe('ok')
        expect(Object.keys(res.body.info).sort()).toEqual([
            'catalog',
            'postgres',
            'profile',
            'rabbitmq',
            'tex',
        ])
    })

    it('ready answers 503 while a dependency is down', async () => {
        t.app.get(HealthRegistry).register('broken', async () => {
            throw new Error('connection refused')
        })
        const res = await t.http().get('/health/ready')
        expect(res.status).toBe(503)
        expect(res.body.status).toBe('error')
        expect(res.body.error.broken).toMatchObject({
            status: 'down',
        })
    })

    it('serves the OpenAPI document generated from the Zod schemas', async () => {
        const res = await t.http().get('/openapi.json')
        expect(res.status).toBe(200)
        // The committed openapi.json is the same document, but for the version of the build.
        const committed = JSON.parse(readFileSync(new URL('../openapi.json', import.meta.url), 'utf8'))
        expect({
            ...res.body,
            info: committed.info,
        }).toEqual(committed)
        expect(res.body.info.title).toBe('tailor-api-generator')
        expect(Object.keys(res.body.paths).sort()).toEqual([
            '/api/v1/cv',
            '/api/v1/cv/{applicationId}',
            '/api/v1/cv/{applicationId}/{fileName}',
            '/api/v1/cvs',
            '/api/v1/cvs/latest',
            '/api/v1/cvs/newest',
            '/api/v1/cvs/{id}',
            '/api/v1/cvs/{id}/file',
            '/api/v1/cvs/{id}/preview.png',
            '/api/v1/cvs/{id}/text',
            '/api/v1/internal/applications/readiness',
            '/api/v1/matches',
            '/api/v1/matches/latest',
            '/api/v1/matches/{id}',
            '/api/v1/me',
            '/api/v1/packs',
            '/api/v1/packs/latest',
            '/api/v1/packs/{id}',
            '/api/v1/packs/{id}/cover-letter.pdf',
        ])
        const { schemas } = res.body.components
        expect(schemas.MatchResult.required).toEqual(
            expect.arrayContaining([
                'requirements',
                'missingSkills',
                'baseCv',
                'redFlags',
                'group',
            ]),
        )
        expect(schemas.Cv.properties.inputs).toBeTruthy()
        // The public CV link asks for nothing; every other route for a bearer token.
        expect(res.body.paths['/api/v1/cv/{applicationId}/{fileName}'].get.security).toBeUndefined()
        expect(res.body.paths['/api/v1/cvs'].post.security).toEqual([
            {
                bearer: [],
            },
        ])
        const { post } = res.body.paths['/api/v1/matches']
        expect(post.requestBody.content['application/json'].schema).toEqual({
            $ref: '#/components/schemas/RequestMatch',
        })
        expect(post.security).toEqual([
            {
                bearer: [],
            },
        ])
    })

    it('counts requests by route template', async () => {
        await t.http().get('/api/v1/matches/7')
        const scrape = await t.app.get(Metrics).scrape()
        expect(scrape).toMatch(
            /http_server_requests_total\{method="GET",route="\/api\/v1\/matches\/:id",status_class="4xx"/,
        )
    })

    it('answers unknown routes with the contract body', async () => {
        const res = await t.http().get('/api/v1/unknown')
        expect(res.status).toBe(404)
        expect(res.body.code).toBe('NOT_FOUND')
    })
})
