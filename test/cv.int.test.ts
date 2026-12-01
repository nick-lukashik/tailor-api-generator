import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { uuidv7 } from '../src/common/ids.js'
import type { Vacancy } from '../src/contracts/upstream.js'
import { cvFailedV1, cvReadyV1 } from '../src/cv/cv.events.js'
import { matchRuns } from '../src/db/schema.js'
import { cvInput } from './fixtures/cv-input.js'
import { aiProfile, exampleCase } from './fixtures/cv-profile.js'
import { card, vacancy } from './fixtures/match.js'
import { eventually, OWNER, startApp, type TestApp } from './harness.js'
import { TINY_PDF } from './stand-ins.js'

const STRANGER = '019a5f00-0000-7000-8000-00000000b002'

/** The title the stand-in model takes from the person's title rule: `Title the CV "<title>"`. */
const titleByRule = (system: string) =>
    system.split('How the title is chosen:\n')[1]?.match(/Title the CV "([^"]+)"/)?.[1] ?? 'Senior Backend Engineer'

/** What the model writes for the CV of the fixture vacancy: the title, the rows, the case c2 rewritten, the summary. */
const composition = (system = '') => ({
    title: titleByRule(system),
    skillRows: [
        {
            label: 'Frontend',
            items: [
                'React',
            ],
        },
        {
            label: 'AI and LLM',
            items: [
                'RAG',
            ],
        },
    ],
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
                // Only the profile of the families test has `bus`; this stand-in model keeps its RabbitMQ.
                {
                    caseId: 'bus',
                    full: 'Moved order events to RabbitMQ with retries and a dead-letter queue per consumer.',
                    compact: 'Moved order events to RabbitMQ with retries.',
                    minimal: 'Moved order events to RabbitMQ.',
                },
            ],
        },
    ],
})

/** The bullet check: every bullet supported unless `flag` names it (with a rewrite unless `noRewrite`). */
const checkAnswer = (user: string, flag: string[] = [], noRewrite = false) => {
    const bullets = JSON.parse(user.split('<bullets>\n')[1]?.split('\n</bullets>')[0] ?? '[]') as {
        caseId: string
    }[]
    return {
        bullets: bullets.map(bullet => {
            const flagged = flag.includes(bullet.caseId)
            return {
                caseId: bullet.caseId,
                supported: !flagged,
                problems: flagged
                    ? [
                          'mentoring is not in the case',
                      ]
                    : [],
                rewrite:
                    flagged && !noRewrite
                        ? {
                              full: 'Built the order API on PostgreSQL with typed contracts and careful migrations for releases.',
                              compact: 'Built the order API on PostgreSQL with typed contracts.',
                              minimal: 'Built the order API on PostgreSQL.',
                          }
                        : null,
            }
        }),
    }
}

/** The gateway's answers by purpose: the composition, then the check. */
const answers =
    (check: (user: string) => unknown = user => checkAnswer(user)) =>
    (request: {
        metadata?: Record<string, string>
        messages: {
            content: string
        }[]
    }) => ({
        output:
            request.metadata?.purpose === 'cv-check'
                ? check(request.messages[1]?.content ?? '')
                : composition(request.messages[0]?.content ?? ''),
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
    const given = async (
        document: Vacancy = vacancy(),
        options: {
            extraCases?: number
            profile?: (profile: ReturnType<typeof aiProfile>) => void
            profileVersion?: number
        } = {},
    ) => {
        const vacancyId = uuidv7()
        const applicationId = uuidv7()
        const matchId = uuidv7()
        t.catalog.put(`/vacancies/${vacancyId}`, card(vacancyId, 3, document))
        const profile = aiProfile()
        for (let i = 0; i < (options.extraCases ?? 0); i++) profile.cases.push(exampleCase(`x${i}`, 'acme'))
        options.profile?.(profile)
        t.profile.put(`/profiles/${OWNER}/cv-input`, cvInput(profile, options.profileVersion ?? 7))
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

    it('makes a CV with one model call, fits it in tailor-api-tex, stores it and announces it', async () => {
        t.llm.answer(answers())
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
            pages: 2,
            file: {
                name: 'Alex-Example-Senior-Backend-Engineer-CV.pdf',
                size: TINY_PDF.length,
                publicUrl: `https://cv.example.com/${applicationId}/Alex-Example-Senior-Backend-Engineer-CV.pdf`,
            },
        })
        // Every vacancy skill in the posting's spelling; every employment, AI requirements or not (D-161).
        expect(cv.inputs.vacancySkills.map((skill: { name: string }) => skill.name)).toEqual([
            'TypeScript',
            'Postgres',
            'Distributed systems',
        ])
        expect(cv.inputs.employments.map((item: { employmentId: string }) => item.employmentId)).toEqual([
            'acme',
            'signal',
        ])

        // Two model calls: the title, rows, bullets and summary (the person's own instructions last), then the check.
        expect(t.llm.requests.map(request => request.metadata?.purpose)).toEqual([
            'cv-compose',
            'cv-check',
        ])
        const call = t.llm.requests[0]
        expect(call?.model).toBe('test-cv-model')
        expect(call?.metadata).toEqual({
            purpose: 'cv-compose',
        })
        expect(call?.messages[0]?.content).toContain('Prefer measurable results.')
        expect(Object.keys(call?.response_format.json_schema.schema.properties ?? {})).toEqual([
            'title',
            'skillRows',
            'summary',
            'employments',
        ])
        expect(cv.inputs.fillPages).toBe(false)
        expect(cv.report.fit.fillOffered).toBe(0)
        expect(cv.report.check).toMatchObject({
            rounds: 1,
            flagged: [],
        })
        expect(call?.messages[1]?.content).not.toContain('alex@example.com')

        // The document tailor-api-tex built: the rewritten bullet, the rows with the vacancy's skills, no AI row.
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
            'Signal Example',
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
        // The model's rows, the vacancy's skills added; no Domain row of code's own (D-163).
        expect(document.skills.map(row => row.label)).toEqual([
            'Frontend',
            'AI and LLM',
        ])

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

        const root = await t.http().get('/api/v1/cv/')
        expect(root.status).toBe(200)
        expect(root.headers['x-app-version']).toBeTruthy()
        expect(root.body).toEqual({})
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
        // The newest version per application for a list, and the text of a version.
        const newest = await person.get(`/api/v1/cvs/newest?applicationIds=${applicationId},${uuidv7()}`)
        expect(newest.body.items).toEqual([
            {
                applicationId,
                id: cv.id,
                version: 1,
                status: 'ready',
                pages: 2,
                title: 'Senior Backend Engineer',
                createdAt: cv.createdAt,
                finishedAt: cv.finishedAt,
            },
        ])
        expect((await person.get('/api/v1/cvs/newest?applicationIds=not-an-id')).status).toBe(400)
        // Page 1 as a PNG, made once and kept next to the PDF.
        const preview = await person.get(`/api/v1/cvs/${cv.id}/preview.png`)
        expect(preview.status).toBe(200)
        expect(preview.headers['content-type']).toBe('image/png')
        const kept = await readFile(join(t.files, 'tailor', 'cv', applicationId, `${cv.id}.p1.png`))
        expect(kept.subarray(1, 4).toString()).toBe('PNG')
        expect((await person.get(`/api/v1/cvs/${cv.id}/preview.png`)).status).toBe(200)
        const text = await person.get(`/api/v1/cvs/${cv.id}/text`)
        expect(text.headers['content-type']).toContain('text/plain')
        expect(text.text).toContain('Alex Example · Senior Backend Engineer')
        expect(text.text).toContain(
            '- Built the order API on PostgreSQL with typed contracts and careful migrations for every release.',
        )
        expect((await (await t.as(STRANGER)).get(`/api/v1/cvs/${cv.id}/text`)).status).toBe(404)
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
        })
    })

    it('prints the AI employment and the AI skill row for a vacancy without AI requirements (D-161)', async () => {
        t.llm.answer(answers())
        const { vacancyId, applicationId } = await given(
            vacancy({
                aiRequirements: false,
            }),
        )
        const requested = await (await t.as()).post('/api/v1/cvs').send({
            applicationId,
            vacancyId,
        })
        const cv = await finished(requested.body.id)
        expect(cv.status).toBe('ready')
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

    it('rewrites a bullet the check flags once, and prints the case’s text when the rewrite is flagged too', async () => {
        const { vacancyId, applicationId } = await given()
        const person = await t.as()
        // Round 1 flags c2; its rewrite holds in round 2.
        t.llm.answer(
            answers(user =>
                checkAnswer(
                    user,
                    user.includes('careful migrations for releases')
                        ? []
                        : [
                              'c2',
                          ],
                ),
            ),
        )
        const first = await finished(
            (
                await person.post('/api/v1/cvs').send({
                    applicationId,
                    vacancyId,
                })
            ).body.id,
        )
        expect(first.report.check).toMatchObject({
            rounds: 2,
            flagged: [
                {
                    caseId: 'c2',
                    outcome: 'rewritten',
                },
            ],
        })
        const rendered = () =>
            (
                (t.tex.requests.findLast(item => item.route === 'render')?.document ?? {
                    jobs: [],
                }) as {
                    jobs: {
                        bullets: {
                            id: string
                            text: string
                        }[]
                    }[]
                }
            ).jobs.flatMap(job => job.bullets)
        expect(rendered().find(bullet => bullet.id === 'c2')?.text).toBe(
            'Built the order API on PostgreSQL with typed contracts and careful migrations for releases.',
        )
        // Both rounds flag it: the case's own text.
        t.llm.answer(
            answers(user =>
                checkAnswer(user, [
                    'c2',
                ]),
            ),
        )
        const second = await finished(
            (
                await person.post('/api/v1/cvs').send({
                    applicationId,
                    vacancyId,
                })
            ).body.id,
        )
        expect(second.report.check.flagged).toEqual([
            {
                caseId: 'c2',
                problems: [
                    'mentoring is not in the case',
                ],
                outcome: 'case_text',
            },
        ])
        expect(rendered().find(bullet => bullet.id === 'c2')?.text).not.toContain('careful migrations')
    })

    it('writes cases to fill the last page only when the person asks for it (cvRules.fillPages)', async () => {
        t.llm.answer(answers())
        const { vacancyId, applicationId } = await given(vacancy(), {
            extraCases: 6,
            profile: profile => {
                profile.cvRules.fillPages = true
            },
        })
        // A half-empty second page: room for every bullet written to fill it.
        t.tex.answer(() => ({
            status: 200,
            pages: 2,
            fill: 0.5,
        }))
        const cv = await finished(
            (
                await (await t.as()).post('/api/v1/cvs').send({
                    applicationId,
                    vacancyId,
                })
            ).body.id,
        )
        expect(cv.status).toBe('ready')
        expect(cv.inputs.fillPages).toBe(true)
        expect(cv.inputs.employments[0].fill).toBeGreaterThan(0)
        expect(cv.report.fit.fillOffered).toBeGreaterThan(0)
        expect(cv.report.fit.fillDropped).toEqual([])
    })

    it("takes the title by the person's rule: a new rule in the profile, a new title, no code change (D-163)", async () => {
        t.llm.answer(answers())
        const rule = (title: string) => (profile: ReturnType<typeof aiProfile>) => {
            profile.cvRules.title = `Title the CV "${title}".`
        }
        const first = await given(vacancy(), {
            profile: rule('Staff Platform Engineer'),
        })
        const person = await t.as()
        const before = await finished(
            (
                await person.post('/api/v1/cvs').send({
                    applicationId: first.applicationId,
                    vacancyId: first.vacancyId,
                })
            ).body.id,
        )
        expect(before.title).toBe('Staff Platform Engineer')
        expect(before.file.name).toBe('Alex-Example-Staff-Platform-Engineer-CV.pdf')
        expect(t.llm.requests[0]?.messages[0]?.content).toContain(
            'How the title is chosen:\nTitle the CV "Staff Platform Engineer".',
        )

        // The person edits the rule (a new profile version); the next CV follows it.
        const second = await given(vacancy(), {
            profile: rule('Principal Payments Engineer'),
            profileVersion: 8,
        })
        const after = await finished(
            (
                await person.post('/api/v1/cvs').send({
                    applicationId: second.applicationId,
                    vacancyId: second.vacancyId,
                })
            ).body.id,
        )
        expect(after.title).toBe('Principal Payments Engineer')
        expect(after.versions.profile).toBe(8)
    })

    it('writes Kafka in the bullet of the RabbitMQ case and Vue for React in the skills (D-164, D-173)', async () => {
        t.llm.answer(answers())
        const base = vacancy()
        const { vacancyId, applicationId } = await given(
            vacancy({
                skills: [
                    ...base.skills,
                    {
                        name: 'Kafka',
                        canonical: 'Kafka',
                        required: true,
                        kind: 'technology',
                        oneOf: null,
                        family: 'message-broker',
                    },
                    {
                        name: 'Vue',
                        canonical: 'Vue',
                        required: true,
                        kind: 'technology',
                        oneOf: null,
                        family: 'frontend-framework',
                    },
                ],
            }),
            {
                profile: profile => {
                    profile.cases.push(
                        exampleCase('bus', 'acme', {
                            technologies: [
                                'RabbitMQ',
                            ],
                            variants: {
                                full: 'Moved order events to RabbitMQ with retries and a dead-letter queue per consumer.',
                                compact: 'Moved order events to RabbitMQ with retries.',
                                minimal: 'Moved order events to RabbitMQ.',
                            },
                        }),
                    )
                },
            },
        )
        const cv = await finished(
            (
                await (await t.as()).post('/api/v1/cvs').send({
                    applicationId,
                    vacancyId,
                })
            ).body.id,
        )
        expect(cv.status).toBe('ready')
        // The model was told the pair, and the checker that it is supported.
        const [compose, check] = t.llm.requests
        expect(compose?.messages[1]?.content).toContain('"substitute":[{"from":"RabbitMQ","to":"Kafka"}]')
        expect(check?.messages[1]?.content).toContain('"substitute":[{"from":"RabbitMQ","to":"Kafka"}]')
        expect(cv.inputs.substitutions).toContainEqual({
            caseId: 'bus',
            from: 'RabbitMQ',
            to: 'Kafka',
            family: 'message-broker',
        })
        // The stand-in kept RabbitMQ: code wrote Kafka in its place.
        expect(cv.report.substitutions).toContainEqual(
            expect.objectContaining({
                caseId: 'bus',
                outcome: 'code',
            }),
        )
        const document = t.tex.requests.find(item => item.route === 'render')?.document as {
            skills: {
                items: string[]
            }[]
            jobs: {
                bullets: {
                    text: string
                }[]
            }[]
        }
        const bullets = document.jobs.flatMap(job => job.bullets.map(bullet => bullet.text))
        expect(bullets).toContain('Moved order events to Kafka with retries and a dead-letter queue per consumer.')
        expect(bullets.join(' ')).not.toContain('RabbitMQ')
        const items = document.skills.flatMap(row => row.items)
        expect(items).toEqual(
            expect.arrayContaining([
                'Kafka',
                'Vue',
            ]),
        )
        expect(items).not.toContain('React')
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

    it('queues builds on its side: never more than the 2 slots of tailor-api-tex at once', async () => {
        t.llm.answer(answers())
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

    it('fails for good when tailor-api-tex cannot build the document, and announces it', async () => {
        t.llm.answer(answers())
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
        t.llm.answer(answers())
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
        expect(t.llm.requests).toHaveLength(4)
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
        t.llm.answer(answers())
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
