import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { uuidv7 } from '../src/common/ids.js'
import { CV_PROMPT_VERSION } from '../src/cv/cv.prompts.js'
import { cvs, matchRuns, packs } from '../src/db/schema.js'
import { MATCH_PROMPT_VERSION } from '../src/match/match.prompt.js'
import { MATCH_FORMAT_VERSION } from '../src/match/match-format.js'
import { card } from './fixtures/match.js'
import { INTERNAL_TOKEN, OWNER, startApp, type TestApp } from './harness.js'

/** The readiness of applications for the gateway (D-159, D-175), with the service token. */
describe('readiness', () => {
    let t: TestApp

    beforeAll(async () => {
        t = await startApp()
    })
    afterAll(async () => {
        await t?.close()
    })
    beforeEach(async () => {
        await t.db.execute(sql`truncate match_runs, cvs, packs`)
        t.catalog.clear()
    })

    const ask = (applicationIds: string[], token = INTERNAL_TOKEN) =>
        t.http().post('/api/v1/internal/applications/readiness').set('authorization', `Bearer ${token}`).send({
            userId: OWNER,
            applicationIds,
        })

    const match = (applicationId: string, vacancyId: string, values: Partial<typeof matchRuns.$inferInsert> = {}) =>
        t.db.insert(matchRuns).values({
            id: uuidv7(),
            userId: OWNER,
            vacancyId,
            applicationId,
            status: 'succeeded',
            vacancyVersion: 3,
            vacancyPromptVersion: 4,
            vacancyFormatVersion: 4,
            profileVersion: 1,
            promptVersion: MATCH_PROMPT_VERSION,
            formatVersion: MATCH_FORMAT_VERSION,
            model: 'test-model',
            effort: 'low',
            allowReuse: true,
            origin: 'application',
            ...values,
        })

    it('says what is built and what is by older rules, and nothing without the service token', async () => {
        const fresh = uuidv7()
        const old = uuidv7()
        const empty = uuidv7()
        const vacancyId = uuidv7()
        t.catalog.put(`/vacancies/${vacancyId}`, card(vacancyId, 3))
        await match(fresh, vacancyId)
        // Matched on version 2 of the vacancy by an older prompt; its CV is under way by an older prompt.
        await match(old, vacancyId, {
            vacancyVersion: 2,
            promptVersion: MATCH_PROMPT_VERSION - 1,
        })
        await t.db.insert(cvs).values({
            id: uuidv7(),
            userId: OWNER,
            applicationId: old,
            vacancyId,
            version: 1,
            status: 'composing',
            matchId: uuidv7(),
            vacancyVersion: 2,
            promptVersion: CV_PROMPT_VERSION - 1,
            model: 'test-cv-model',
            effort: 'low',
            origin: 'person',
        })
        await t.db.insert(packs).values({
            id: uuidv7(),
            userId: OWNER,
            applicationId: fresh,
            vacancyId,
            version: 1,
            status: 'failed',
            vacancyVersion: 3,
            vacancyPromptVersion: 3,
            vacancyFormatVersion: 4,
            promptVersion: 1,
            model: 'test-model',
            effort: 'low',
            origin: 'person',
        })

        expect(
            (
                await ask(
                    [
                        fresh,
                    ],
                    'not-the-token-0123456789abcdef-0123456789',
                )
            ).status,
        ).toBe(401)
        const res = await ask([
            fresh,
            old,
            empty,
        ])
        expect(res.status).toBe(200)
        expect(res.body.items).toEqual([
            {
                applicationId: fresh,
                match: 'ready',
                cv: 'none',
                answers: 'failed',
                letters: 'failed',
                stale: {
                    vacancy: false,
                    match: false,
                    cv: false,
                    // Built from a parse of prompt 3; the parser makes prompt 4 now.
                    materials: true,
                },
            },
            {
                applicationId: old,
                match: 'ready',
                cv: 'running',
                answers: 'none',
                letters: 'none',
                stale: {
                    // A newer version of the vacancy exists.
                    vacancy: true,
                    match: true,
                    cv: true,
                    materials: false,
                },
            },
            {
                applicationId: empty,
                match: 'none',
                cv: 'none',
                answers: 'none',
                letters: 'none',
                stale: {
                    vacancy: false,
                    match: false,
                    cv: false,
                    materials: false,
                },
            },
        ])
    })

    it('marks the vacancy stale when the catalog says its parse is', async () => {
        const applicationId = uuidv7()
        const vacancyId = uuidv7()
        t.catalog.put(`/vacancies/${vacancyId}`, {
            ...card(vacancyId, 3),
            parse: {
                promptVersion: 3,
                formatVersion: 4,
                stale: true,
            },
        })
        await match(applicationId, vacancyId)
        const res = await ask([
            applicationId,
        ])
        expect(res.body.items[0].stale).toEqual({
            vacancy: true,
            match: false,
            cv: false,
            materials: false,
        })
    })

    it('refuses more than 200 applications', async () => {
        const res = await ask(
            Array.from(
                {
                    length: 201,
                },
                () => uuidv7(),
            ),
        )
        expect(res.status).toBe(400)
    })
})
