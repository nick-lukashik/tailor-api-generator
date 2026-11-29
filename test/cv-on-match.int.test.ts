import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { uuidv7 } from '../src/common/ids.js'
import { CvForApplicationJob } from '../src/cv/cv-for-application.job.js'
import { CV_FOR_APPLICATION_QUEUE } from '../src/cv/cv-for-application.queue.js'
import { matchRuns } from '../src/db/schema.js'
import { cvInput } from './fixtures/cv-input.js'
import { card, modelAnswer, profileDocument, vacancy } from './fixtures/match.js'
import { eventually, OWNER, startApp, type TestApp } from './harness.js'

describe('the first CV of a matched application (CV_ON_APPLICATION_MATCH)', () => {
    let t: TestApp

    beforeAll(async () => {
        t = await startApp({
            CV_ON_APPLICATION_MATCH: 'true',
        })
    })
    afterAll(async () => {
        await t?.close()
    })
    beforeEach(async () => {
        await t.db.execute(sql`truncate match_runs, cvs`)
        t.llm.reset()
        t.catalog.clear()
        t.profile.clear()
        // A match gets its answer; a CV's call fails for good, so its version ends quickly as failed.
        t.llm.answer(request =>
            request.metadata?.purpose === 'vacancy-match'
                ? {
                      output: modelAnswer(),
                  }
                : {
                      error: {
                          code: 'invalid_request',
                          retryable: false,
                      },
                  },
        )
    })

    const given = () => {
        const id = uuidv7()
        t.catalog.put(`/vacancies/${id}`, card(id, 2, vacancy()))
        t.profile.put(`/profiles/${OWNER}/cv-input`, cvInput(profileDocument(), 5))
        return id
    }
    const succeeded = (id: string) =>
        eventually(async () => {
            const res = await (await t.as()).get(`/api/v1/matches/${id}`)
            if (res.body.status === 'failed') throw new Error('the match failed')
            return res.body.status === 'succeeded' ? res.body : undefined
        })
    const match = async (vacancyId: string, applicationId?: string, force = false) =>
        succeeded(
            (
                await (await t.as()).post('/api/v1/matches').send({
                    vacancyId,
                    applicationId,
                    force,
                })
            ).body.id,
        )
    /** The jobs of the queue sent for a match, with their state. */
    const jobsOf = async (matchId: string) =>
        (
            await t.db.execute<{
                state: string
                data: unknown
            }>(
                sql`select state, data from pgboss.job where name = ${CV_FOR_APPLICATION_QUEUE} and data->>'matchId' = ${matchId}`,
            )
        ).rows
    const completed = (matchId: string) =>
        eventually(async () => {
            const jobs = await jobsOf(matchId)
            return jobs.length > 0 && jobs.every(job => job.state === 'completed') ? jobs : undefined
        })
    const cvsOf = async (applicationId: string) =>
        (
            await t.db.execute<{
                id: string
                version: number
                origin: string
                match_id: string
            }>(sql`select id, version, origin, match_id from cvs where application_id = ${applicationId}`)
        ).rows

    it('starts the CV of an application when its match succeeds, once for two matches', async () => {
        const outcome = (name: string) =>
            t.metric('generator_cvs_for_application_total', {
                outcome: name,
            })
        const started = await outcome('started')
        const exists = await outcome('exists')
        const vacancyId = given()
        const applicationId = uuidv7()
        const first = await match(vacancyId, applicationId)
        expect(await jobsOf(first.id)).toEqual([
            expect.objectContaining({
                data: {
                    userId: OWNER,
                    applicationId,
                    vacancyId,
                    matchId: first.id,
                },
            }),
        ])
        await completed(first.id)
        expect(await cvsOf(applicationId)).toEqual([
            expect.objectContaining({
                version: 1,
                origin: 'application',
                match_id: first.id,
            }),
        ])
        expect(await outcome('started')).toBe(started + 1)

        // A second match of the same application: its job finds the CV and makes none.
        const second = await match(vacancyId, applicationId, true)
        expect(second.id).not.toBe(first.id)
        await completed(second.id)
        expect(await cvsOf(applicationId)).toHaveLength(1)
        expect(await outcome('exists')).toBe(exists + 1)
    })

    it('sends no job for a match without an application', async () => {
        const run = await match(given())
        expect(await jobsOf(run.id)).toEqual([])
    })

    describe('the job', () => {
        /** A finished match of the owner's application, stored as the match job leaves it. */
        const finishedMatch = async () => {
            const payload = {
                userId: OWNER,
                applicationId: uuidv7(),
                vacancyId: given(),
                matchId: uuidv7(),
            }
            await t.db.insert(matchRuns).values({
                id: payload.matchId,
                userId: OWNER,
                vacancyId: payload.vacancyId,
                applicationId: payload.applicationId,
                status: 'succeeded',
                vacancyVersion: 2,
                profileVersion: 5,
                promptVersion: 3,
                formatVersion: 5,
                model: 'test-model',
                effort: 'medium',
                allowReuse: true,
                origin: 'application',
                group: 'A',
                result: {
                    requirements: [],
                } as never,
                finishedAt: new Date(),
            })
            return payload
        }
        const run = (data: unknown) =>
            t.app.get(CvForApplicationJob).run({
                id: uuidv7(),
                data,
            })

        it('starts one CV for jobs that run at once, and skips an application with a CV', async () => {
            const payload = await finishedMatch()
            const outcomes = await Promise.all([
                run(payload),
                run(payload),
            ])
            expect(outcomes.sort()).toEqual([
                'exists',
                'started',
            ])
            expect(await cvsOf(payload.applicationId)).toHaveLength(1)
            expect(await run(payload)).toBe('exists')
            expect(await cvsOf(payload.applicationId)).toHaveLength(1)
        })

        it('skips an application whose CV the person asked for already', async () => {
            const payload = await finishedMatch()
            const asked = await (await t.as()).post('/api/v1/cvs').send({
                applicationId: payload.applicationId,
                vacancyId: payload.vacancyId,
            })
            expect(asked.status).toBe(202)
            expect(await run(payload)).toBe('exists')
            expect(await cvsOf(payload.applicationId)).toEqual([
                expect.objectContaining({
                    origin: 'person',
                }),
            ])
        })

        it('finishes without a CV when the match is not a finished one, and skips invalid data', async () => {
            const payload = await finishedMatch()
            expect(
                await run({
                    ...payload,
                    matchId: uuidv7(),
                }),
            ).toBe('no_match')
            expect(
                await run({
                    applicationId: 'nope',
                }),
            ).toBe('skipped')
            expect(await cvsOf(payload.applicationId)).toEqual([])
        })
    })
})
