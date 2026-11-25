import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { uuidv7 } from '../src/common/ids.js'
import { cvFailedV1, cvReadyV1 } from '../src/cv/cv.events.js'
import { matchRuns } from '../src/db/schema.js'
import type { Vacancy } from '../src/vacancy/vacancy-format.js'
import { aiProfile } from './fixtures/cv-profile.js'
import { card, vacancy } from './fixtures/match.js'
import { eventually, OWNER, startApp, type TestApp } from './harness.js'
import { TINY_PDF } from './stand-ins.js'

const STRANGER = '019a5f00-0000-7000-8000-00000000b002'

/** What the model writes for the CV of the fixture vacancy: the case c2 rewritten, the summary adapted. */
const composition = () => ({
    summary: [
        {
            id: 'profile',
            full: 'A backend engineer who ships order APIs.',
            compact: 'Ships backends.',
        },
    ],
    employments: [
        {
            employmentId: 'acme',
            bullets: [
                {
                    caseId: 'c2',
                    full: 'Built the order API on PostgreSQL with typed contracts and careful migrations for every release.',
                    compact: 'Built the order API on PostgreSQL with typed contracts.',
                    minimal: 'Built the order API on PostgreSQL.',
                },
            ],
        },
    ],
})

describe('tailored CVs', () => {
    let t: TestApp

    beforeAll(async () => {
        t = await startApp()
    })
    afterAll(async () => {
        await t?.close()
    })
    beforeEach(async () => {
        await t.db.execute(sql`truncate match_runs, cvs`)
        t.llm.reset()
        t.tex.reset()
        t.catalog.clear()
        t.profile.clear()
    })

    /** A vacancy, the owner's profile and a finished match of the two; the application's id. */
    const given = async (document: Vacancy = vacancy()) => {
        const vacancyId = uuidv7()
        const applicationId = uuidv7()
        const matchId = uuidv7()
        t.catalog.put(`/vacancies/${vacancyId}`, card(vacancyId, 3, document))
        t.profile.put(`/profiles/${OWNER}`, {
            version: 7,
            document: aiProfile(),
        })
        await t.db.insert(matchRuns).values({
            id: matchId,
            userId: OWNER,
            vacancyId,
            applicationId,
            status: 'succeeded',
            vacancyVersion: 3,
            profileVersion: 7,
            promptVersion: 2,
            formatVersion: 3,
            model: 'test-model',
            effort: 'medium',
            allowReuse: true,
            origin: 'application',
            group: 'A',
            // Only the requirements and their cases matter to a CV.
            result: {
                requirements: [
                    {
                        id: 'R1',
                        coverage: 'closed',
                        caseIds: [
                            'c2',
                        ],
                    },
                    {
                        id: 'R2',
                        coverage: 'partial',
                        caseIds: [
                            'c1',
                        ],
                    },
                ],
            } as never,
            finishedAt: new Date(),
        })
        return {
            vacancyId,
            applicationId,
            matchId,
        }
    }
    const finished = (id: string) =>
        eventually(async () => {
            const res = await (await t.as()).get(`/api/v1/cvs/${id}`)
            return [
                'ready',
                'failed',
            ].includes(res.body.status)
                ? res.body
                : undefined
        }, 20_000)

    it('makes a CV with one model call, fits it in tailor-tex, stores it and announces it', async () => {
        t.llm.answer(() => ({
            output: composition(),
        }))
        const { vacancyId, applicationId, matchId } = await given()
        const person = await t.as()
        const requested = await person.post('/api/v1/cvs').send({
            applicationId,
            vacancyId,
        })
        expect(requested.status).toBe(202)
        expect(requested.body).toMatchObject({
            applicationId,
            version: 1,
            status: 'queued',
            matchId,
            file: null,
        })
        const cv = await finished(requested.body.id)
        expect(cv).toMatchObject({
            status: 'ready',
            failureCode: null,
            versions: {
                model: 'test-cv-model',
                profile: 7,
                vacancy: 3,
            },
            title: 'Senior Backend Engineer',
            withAiOnly: false,
            pages: 2,
            file: {
                name: 'Alex-Example-Senior-Backend-Engineer-CV.pdf',
                size: TINY_PDF.length,
                publicUrl: `https://cv.example.com/${applicationId}/Alex-Example-Senior-Backend-Engineer-CV.pdf`,
            },
        })
        // Every vacancy skill in the posting's spelling, the AI-only parts out (no AI requirements).
        expect(cv.inputs.vacancySkills.map((skill: { name: string }) => skill.name)).toEqual([
            'TypeScript',
            'Postgres',
            'Distributed systems',
        ])
        expect(cv.inputs.employments.map((item: { employmentId: string }) => item.employmentId)).toEqual([
            'acme',
        ])

        // One model call: the bullets and the summary, the person's own instructions last, no title or skills asked.
        expect(t.llm.requests).toHaveLength(1)
        const call = t.llm.requests[0]
        expect(call?.model).toBe('test-cv-model')
        expect(call?.metadata).toEqual({
            purpose: 'cv-compose',
        })
        expect(call?.messages[0]?.content).toContain('Prefer measurable results.')
        expect(Object.keys(call?.response_format.json_schema.schema.properties ?? {})).toEqual([
            'summary',
            'employments',
        ])
        expect(call?.messages[1]?.content).not.toContain('alex@example.com')

        // The document tailor-tex built: the rewritten bullet, the rows with the vacancy's skills, no AI row.
        const render = t.tex.requests.find(item => item.route === 'render')
        const document = render?.document as {
            headline: string
            skills: {
                label: string
                items: string[]
            }[]
            jobs: {
                company: string
                bullets: {
                    text: string
                }[]
            }[]
        }
        expect(document.headline).toBe('Senior Backend Engineer')
        expect(document.jobs.map(job => job.company)).toEqual([
            'Acme Example',
        ])
        expect(document.jobs[0]?.bullets.map(bullet => bullet.text)).toContain(
            'Built the order API on PostgreSQL with typed contracts and careful migrations for every release.',
        )
        const items = document.skills.flatMap(row => row.items)
        expect(items).toEqual(
            expect.arrayContaining([
                'TypeScript',
                'Postgres',
                'Distributed systems',
            ]),
        )
        expect(document.skills.map(row => row.label)).not.toContain('AI and LLM')

        // The file: in storage, downloadable by the person, public under its name.
        const file = await person.get(`/api/v1/cvs/${cv.id}/file`)
        expect(file.status).toBe(200)
        expect(file.headers['content-type']).toBe('application/pdf')
        expect(file.headers['content-disposition']).toBe(
            'attachment; filename="Alex-Example-Senior-Backend-Engineer-CV.pdf"',
        )
        expect(Buffer.from(file.body as Buffer).equals(TINY_PDF)).toBe(true)
        const stored = await readFile(join(t.files, 'tailor', 'cv', applicationId, `${cv.id}.pdf`))
        expect(stored.equals(TINY_PDF)).toBe(true)

        const bare = await t.http().get(`/api/v1/cv/${applicationId}`)
        expect(bare.status).toBe(302)
        expect(bare.headers.location).toBe(`${applicationId}/Alex-Example-Senior-Backend-Engineer-CV.pdf`)
        const wrongName = await t.http().get(`/api/v1/cv/${applicationId}/Old-Name-CV.pdf`)
        expect(wrongName.status).toBe(302)
        expect(wrongName.headers.location).toBe('Alex-Example-Senior-Backend-Engineer-CV.pdf')
        const pub = await t.http().get(`/api/v1/cv/${applicationId}/Alex-Example-Senior-Backend-Engineer-CV.pdf`)
        expect(pub.status).toBe(200)
        expect(pub.headers['content-disposition']).toBe(
            'inline; filename="Alex-Example-Senior-Backend-Engineer-CV.pdf"',
        )
        expect(pub.headers['x-robots-tag']).toBe('noindex, nofollow')
        expect((await t.http().get(`/api/v1/cv/${uuidv7()}`)).status).toBe(404)
        expect((await t.http().get('/api/v1/cv/not-an-id')).status).toBe(404)

        const latest = await person.get(`/api/v1/cvs/latest?applicationId=${applicationId}`)
        expect(latest.body.id).toBe(cv.id)
        const event = await t.events.next(
            event =>
                event.type === cvReadyV1.type
                && (
                    event.payload as {
                        cvId?: string
                    }
                ).cvId === cv.id,
        )
        expect(event.payload).toMatchObject({
            applicationId,
            vacancyId,
            version: 1,
            matchId,
            profileVersion: 7,
            vacancyVersion: 3,
            fileName: 'Alex-Example-Senior-Backend-Engineer-CV.pdf',
            pages: 2,
            withAiOnly: false,
        })
    })

    it('prints the AI-only parts for a vacancy with AI requirements', async () => {
        t.llm.answer(() => ({
            output: composition(),
        }))
        const { vacancyId, applicationId } = await given(
            vacancy({
                aiRequirements: true,
            }),
        )
        const requested = await (await t.as()).post('/api/v1/cvs').send({
            applicationId,
            vacancyId,
        })
        const cv = await finished(requested.body.id)
        expect(cv.status).toBe('ready')
        expect(cv.withAiOnly).toBe(true)
        const document = t.tex.requests.find(item => item.route === 'render')?.document as {
            skills: {
                label: string
            }[]
            jobs: {
                company: string
            }[]
        }
        expect(document.jobs.map(job => job.company)).toContain('Signal Example')
        expect(document.skills.map(row => row.label)).toContain('AI and LLM')
    })

    it('makes the master CV of a general vacancy without a model call', async () => {
        const { vacancyId, applicationId } = await given(
            vacancy({
                kind: 'general',
                title: 'Talent pool',
            }),
        )
        const requested = await (await t.as()).post('/api/v1/cvs').send({
            applicationId,
            vacancyId,
        })
        const cv = await finished(requested.body.id)
        expect(cv).toMatchObject({
            status: 'ready',
            inputs: {
                general: true,
            },
        })
        expect(t.llm.requests).toHaveLength(0)
    })

    it('queues builds on its side: never more than the 2 slots of tailor-tex at once', async () => {
        t.llm.answer(() => ({
            output: composition(),
        }))
        t.tex.slow(150)
        const person = await t.as()
        const ids: string[] = []
        for (let i = 0; i < 3; i++) {
            const { vacancyId, applicationId } = await given()
            const requested = await person.post('/api/v1/cvs').send({
                applicationId,
                vacancyId,
            })
            ids.push(requested.body.id)
        }
        for (const id of ids) expect((await finished(id)).status).toBe('ready')
        expect(t.tex.peak()).toBeLessThanOrEqual(2)
        expect(t.tex.refused()).toBe(0)
    })

    it('fails for good when tailor-tex cannot build the document, and announces it', async () => {
        t.llm.answer(() => ({
            output: composition(),
        }))
        t.tex.answer(() => ({
            status: 422,
        }))
        const { vacancyId, applicationId } = await given()
        const requested = await (await t.as()).post('/api/v1/cvs').send({
            applicationId,
            vacancyId,
        })
        const cv = await finished(requested.body.id)
        expect(cv).toMatchObject({
            status: 'failed',
            failureCode: 'tex_unprocessable',
            file: null,
        })
        const event = await t.events.next(
            event =>
                event.type === cvFailedV1.type
                && (
                    event.payload as {
                        cvId?: string
                    }
                ).cvId === cv.id,
        )
        expect(event.payload).toMatchObject({
            applicationId,
            failureCode: 'tex_unprocessable',
        })
        expect((await t.http().get(`/api/v1/cv/${applicationId}`)).status).toBe(404)
    })

    it('a new version keeps the old one; one under way is returned instead of a second', async () => {
        t.llm.answer(() => ({
            output: composition(),
        }))
        const { vacancyId, applicationId } = await given()
        const person = await t.as()
        const first = await person.post('/api/v1/cvs').send({
            applicationId,
            vacancyId,
        })
        const again = await person.post('/api/v1/cvs').send({
            applicationId,
            vacancyId,
        })
        expect(again.body.id).toBe(first.body.id)
        await finished(first.body.id)
        const second = await person.post('/api/v1/cvs').send({
            applicationId,
            vacancyId,
        })
        expect(second.body).toMatchObject({
            version: 2,
            origin: 'regenerate',
        })
        await finished(second.body.id)
        const list = await person.get(`/api/v1/cvs?applicationId=${applicationId}`)
        expect(list.body.items.map((item: { version: number }) => item.version)).toEqual([
            2,
            1,
        ])
        const pub = await t.http().get(`/api/v1/cv/${applicationId}`)
        expect(pub.status).toBe(302)
        expect(t.llm.requests).toHaveLength(2)
    })

    it('refuses a CV before the vacancy has a match, and hides one person’s CVs from another', async () => {
        const person = await t.as()
        const none = await person.post('/api/v1/cvs').send({
            applicationId: uuidv7(),
            vacancyId: uuidv7(),
        })
        expect(none.status).toBe(409)
        expect(none.body).toMatchObject({
            code: 'CONFLICT',
            reason: 'match_missing',
        })
        t.llm.answer(() => ({
            output: composition(),
        }))
        const { vacancyId, applicationId } = await given()
        const requested = await person.post('/api/v1/cvs').send({
            applicationId,
            vacancyId,
        })
        await finished(requested.body.id)
        const stranger = await t.as(STRANGER)
        expect((await stranger.get(`/api/v1/cvs/${requested.body.id}`)).status).toBe(404)
        expect((await stranger.get(`/api/v1/cvs/${requested.body.id}/file`)).status).toBe(404)
        expect((await stranger.get('/api/v1/cvs')).body.items).toEqual([])
        expect((await t.http().get('/api/v1/cvs')).status).toBe(401)
    })
})
