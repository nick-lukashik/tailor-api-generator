import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { uuidv7 } from '../src/common/ids.js'
import { CV_FOR_APPLICATION_QUEUE } from '../src/cv/cv-for-application.queue.js'
import { applicationCreatedV1 } from '../src/match/match.events.js'
import { cvInput } from './fixtures/cv-input.js'
import { card, modelAnswer, profileDocument, vacancy } from './fixtures/match.js'
import { eventually, OWNER, startApp, type TestApp } from './harness.js'

const STRANGER = '019a5f00-0000-7000-8000-00000000b002'

describe('matching', () => {
    let t: TestApp

    beforeAll(async () => {
        t = await startApp()
    })
    afterAll(async () => {
        await t?.close()
    })
    beforeEach(async () => {
        await t.db.execute(sql`truncate match_runs`)
        t.llm.reset()
        t.catalog.clear()
        t.profile.clear()
    })

    /** A vacancy in the catalog and the owner's profile version `version` with its base CV. */
    const given = (document = vacancy(), version = 5) => {
        const id = uuidv7()
        t.catalog.put(`/vacancies/${id}`, card(id, 2, document))
        t.profile.put(`/profiles/${OWNER}/cv-input`, cvInput(profileDocument(), version))
        return id
    }
    const finished = (id: string) =>
        eventually(async () => {
            const res = await (await t.as()).get(`/api/v1/matches/${id}`)
            return [
                'succeeded',
                'failed',
            ].includes(res.body.status)
                ? res.body
                : undefined
        })

    it('matches the profile to a vacancy with one model call and announces the result', async () => {
        t.llm.answer(() => ({
            output: modelAnswer(),
        }))
        const vacancyId = given()
        const person = await t.as()
        const requested = await person.post('/api/v1/matches').send({
            vacancyId,
        })
        expect(requested.status).toBe(202)
        expect(requested.body).toMatchObject({
            status: 'queued',
            vacancyId,
            versions: {
                prompt: 3,
                format: 5,
                model: 'test-model',
            },
        })
        const match = await finished(requested.body.id)
        expect(match).toMatchObject({
            status: 'succeeded',
            // Built by the current rules from a parse of the parser's current versions (D-175).
            stale: false,
            group: 'A',
            fit: 'strong',
            score: 1,
            baseCvCoversMusts: true,
            versions: {
                profile: 5,
                vacancy: 2,
                vacancyParse: {
                    prompt: 4,
                    format: 4,
                },
            },
            result: {
                missingSkills: [],
                baseCv: {
                    coversMusts: true,
                },
                modelGroup: 'A',
                corrections: [],
            },
        })
        expect(match.result.requirements[0]).toMatchObject({
            id: 'R1',
            coverage: 'closed',
            caseIds: [
                'A1',
            ],
            inBaseCv: true,
        })

        // One call, with the posting and the cases, and nothing that names the person.
        expect(t.llm.requests).toHaveLength(1)
        const call = t.llm.requests[0]
        expect(call?.metadata?.purpose).toBe('vacancy-match')
        expect(call?.reasoning_effort).toBe('medium')
        const user = call?.messages.find(message => message.role === 'user')?.content ?? ''
        expect(user).toContain('Build the order API in Node.js and PostgreSQL')
        expect(user).toContain('Order API on Node.js and PostgreSQL')
        expect(user).not.toContain('ada@example.com')
        expect(user).not.toContain('Ada')

        expect(
            await t.events.next(
                event => event.type === 'generator.match.ready.v1' && event.aggregateId === requested.body.id,
            ),
        ).toMatchObject({
            producer: 'tailor-generator',
            payload: {
                matchId: requested.body.id,
                userId: OWNER,
                vacancyId,
                vacancyVersion: 2,
                profileVersion: 5,
                applicationId: null,
                group: 'A',
                fit: 'strong',
                baseCvCoversMusts: true,
                missingSkills: [],
                redFlags: [],
            },
        })

        expect((await person.get(`/api/v1/matches/latest?vacancyId=${vacancyId}`)).body.id).toBe(requested.body.id)
        expect((await person.get(`/api/v1/matches?vacancyId=${vacancyId}`)).body.items).toHaveLength(1)
        const stranger = await t.as(STRANGER)
        expect((await stranger.get(`/api/v1/matches/${requested.body.id}`)).status).toBe(404)
        expect((await stranger.get(`/api/v1/matches/latest?vacancyId=${vacancyId}`)).status).toBe(404)
    })

    it('takes the answer of a match of the same versions, and calls the model again when forced', async () => {
        t.llm.answer(() => ({
            output: modelAnswer(),
        }))
        const vacancyId = given()
        const person = await t.as()
        const first = await finished(
            (
                await person.post('/api/v1/matches').send({
                    vacancyId,
                })
            ).body.id,
        )
        const second = await finished(
            (
                await person.post('/api/v1/matches').send({
                    vacancyId,
                })
            ).body.id,
        )
        expect(second).toMatchObject({
            status: 'succeeded',
            reusedFrom: first.id,
        })
        expect(t.llm.requests).toHaveLength(1)
        const forced = await finished(
            (
                await person.post('/api/v1/matches').send({
                    vacancyId,
                    force: true,
                })
            ).body.id,
        )
        expect(forced.reusedFrom).toBeNull()
        expect(t.llm.requests).toHaveLength(2)
    })

    it('asks for the one base CV whatever the AI requirements (D-161)', async () => {
        t.llm.answer(() => ({
            output: modelAnswer(),
        }))
        const vacancyId = given(
            vacancy({
                aiRequirements: true,
            }),
        )
        const match = await finished(
            (
                await (await t.as()).post('/api/v1/matches').send({
                    vacancyId,
                })
            ).body.id,
        )
        expect(match.result.baseCv.coversMusts).toBe(true)
        // One read of the profile: its CV input, the base CV in it (5.5).
        expect(t.profile.calls).toContain(`/api/v1/internal/profiles/${OWNER}/cv-input`)
        expect(t.profile.calls.some(call => call.endsWith('/base-cv') || call.endsWith(OWNER))).toBe(false)
    })

    it('fails an answer that leaves a requirement out, and drops case ids that do not exist', async () => {
        t.llm.answer(() => ({
            output: {
                ...modelAnswer(),
                requirements: [
                    {
                        id: 'R1',
                        coverage: 'closed',
                        caseIds: [
                            'NOPE',
                        ],
                        why: 'A case that is not there.',
                    },
                ],
            },
        }))
        const vacancyId = given()
        const match = await finished(
            (
                await (await t.as()).post('/api/v1/matches').send({
                    vacancyId,
                })
            ).body.id,
        )
        expect(match).toMatchObject({
            status: 'failed',
            failureCode: 'llm_incomplete',
            result: null,
        })
    })

    it('fails without a profile, and names a vacancy the catalog does not have', async () => {
        const person = await t.as()
        const vacancyId = uuidv7()
        t.catalog.put(`/vacancies/${vacancyId}`, card(vacancyId))
        const noProfile = await finished(
            (
                await person.post('/api/v1/matches').send({
                    vacancyId,
                })
            ).body.id,
        )
        expect(noProfile.failureCode).toBe('profile_not_found')
        const noVacancy = await finished(
            (
                await person.post('/api/v1/matches').send({
                    vacancyId: uuidv7(),
                })
            ).body.id,
        )
        expect(noVacancy.failureCode).toBe('vacancy_not_found')
        expect(t.llm.requests).toHaveLength(0)
        const bad = await person.post('/api/v1/matches').send({
            vacancyId: 'nope',
        })
        expect(bad.status).toBe(400)
        expect(bad.body.details[0]).toMatchObject({
            path: 'vacancyId',
            code: 'invalid_format',
        })
    })

    it('matches a new application of the tracker once, naming the application', async () => {
        t.llm.answer(() => ({
            output: modelAnswer(),
        }))
        const vacancyId = given()
        const applicationId = uuidv7()
        const event = applicationCreatedV1.create({
            aggregateId: applicationId,
            payload: {
                applicationId,
                userId: OWNER,
                vacancyId,
                status: 'new',
                group: null,
                priority: null,
                origin: 'import',
            },
        })
        await t.bus.publish(event)
        await t.bus.publish(event)
        const ready = await t.events.next(
            candidate =>
                candidate.type === 'generator.match.ready.v1'
                && (
                    candidate.payload as {
                        applicationId: string | null
                    }
                ).applicationId === applicationId,
        )
        expect(ready.payload).toMatchObject({
            vacancyId,
            group: 'A',
        })
        const { items } = (await (await t.as()).get(`/api/v1/matches?applicationId=${applicationId}`)).body
        expect(items).toHaveLength(1)
        expect(items[0].origin).toBe('application')
        // CV_ON_APPLICATION_MATCH is off by default: the match starts no CV.
        const cvJobs = await t.db.execute(
            sql`select id from pgboss.job where name = ${CV_FOR_APPLICATION_QUEUE} and data->>'applicationId' = ${applicationId}`,
        )
        expect(cvJobs.rows).toEqual([])
    })
})
