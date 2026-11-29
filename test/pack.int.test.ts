import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { uuidv7 } from '../src/common/ids.js'
import { cvs } from '../src/db/schema.js'
import { packReadyV1 } from '../src/pack/pack.events.js'
import { cvInput } from './fixtures/cv-input.js'
import { aiProfile } from './fixtures/cv-profile.js'
import { card } from './fixtures/match.js'
import { eventually, OWNER, startApp, type TestApp } from './harness.js'

const STRANGER = '019a5f00-0000-7000-8000-00000000b002'

const writing = (user: string) => {
    const form = JSON.parse(user.split('<form>\n')[1]?.split('\n</form>')[0] ?? '[]') as {
        key: string
    }[]
    return {
        coverLetter: 'Your order platform is the kind of system I like. I am {name}.\n\n{signature}',
        emailSubject: 'Senior Backend Engineer — order APIs',
        emailBody: 'Hello,\n\nI build order APIs.\n\n{cvUrl}\n\n{signature}',
        telegram: 'Hi. I am {name}, a backend engineer: order APIs on PostgreSQL. CV: {cvUrl}. Who runs the next step?',
        linkedin: 'Hi, order APIs on PostgreSQL. CV: {cvUrl}',
        answers: form.map(question => ({
            key: question.key,
            answer:
                question.key === 'team' ? 'I led a team of 40 engineers.' : 'Order APIs with idempotent processing.',
            bankAnswerId: null,
        })),
    }
}

/** Flags `team` (no rewrite: emptied) and nothing else. */
const checking = (user: string) => {
    const items = JSON.parse(user.split('<texts>\n')[1]?.split('\n</texts>')[0] ?? '[]') as {
        target: string
    }[]
    return {
        items: items.map(item => ({
            target: item.target,
            supported: item.target !== 'answer:team',
            problems:
                item.target === 'answer:team'
                    ? [
                          'a team of 40 is not in the CV',
                      ]
                    : [],
            rewrite: null,
        })),
    }
}

describe('packs', () => {
    let t: TestApp

    beforeAll(async () => {
        t = await startApp()
    })
    afterAll(async () => {
        await t?.close()
    })
    beforeEach(async () => {
        await t.db.execute(sql`truncate packs, cvs`)
        t.llm.reset()
        t.catalog.clear()
        t.profile.clear()
        t.llm.answer(request => ({
            output:
                request.metadata?.purpose === 'pack-check'
                    ? checking(request.messages[1]?.content ?? '')
                    : writing(request.messages[1]?.content ?? ''),
        }))
    })

    const given = async () => {
        const vacancyId = uuidv7()
        const applicationId = uuidv7()
        t.catalog.put(`/vacancies/${vacancyId}`, {
            ...card(vacancyId, 3),
            applyForm: {
                source: 'greenhouse',
                url: 'https://boards.example.com/jobs/1',
                fields: [
                    {
                        key: 'first_name',
                        label: 'First Name',
                        type: 'text',
                        required: true,
                    },
                    {
                        key: 'resume',
                        label: 'Resume/CV',
                        type: 'file',
                        required: true,
                    },
                    {
                        key: 'sponsor',
                        label: 'Will you require visa sponsorship?',
                        type: 'select',
                        required: true,
                        options: [
                            'Yes',
                            'No',
                        ],
                    },
                    {
                        key: 'why',
                        label: 'Why do you want to work at Example Labs?',
                        type: 'textarea',
                        required: true,
                    },
                    {
                        key: 'hard',
                        label: 'Describe a hard problem you solved',
                        type: 'textarea',
                        required: false,
                    },
                    {
                        key: 'team',
                        label: 'How large was the biggest team you led?',
                        type: 'text',
                        required: false,
                    },
                ],
            },
        })
        const profile = aiProfile()
        profile.applicationFacts.workAuthorization.needsSponsorship = false
        profile.answers = [
            {
                id: 'why-company',
                questionClass: 'motivation.company',
                locale: 'en',
                text: 'I want to work on tools people rely on every day.',
                short: '',
                tags: [],
            },
        ]
        t.profile.put(`/profiles/${OWNER}/cv-input`, cvInput(profile, 7))
        const cvId = uuidv7()
        await t.db.insert(cvs).values({
            id: cvId,
            userId: OWNER,
            applicationId,
            vacancyId,
            version: 1,
            status: 'ready',
            matchId: uuidv7(),
            promptVersion: 6,
            model: 'test-cv-model',
            effort: 'low',
            origin: 'person',
            fileKey: `tailor/cv/${applicationId}/${cvId}.pdf`,
            fileName: 'Alex-Example-Senior-Backend-Engineer-CV.pdf',
            fileSize: 10,
            pages: 2,
            title: 'Senior Backend Engineer',
            document: {
                headline: 'Senior Backend Engineer',
                stack: 'TypeScript',
                summary: [
                    'A backend engineer.',
                ],
                skills: [],
                jobs: [
                    {
                        title: 'Engineer',
                        company: 'Acme Example',
                        dates: '2020 – Present',
                        bullets: [
                            {
                                id: 'c2',
                                text: 'Built the order API on PostgreSQL.',
                            },
                        ],
                    },
                ],
            } as never,
            finishedAt: new Date(),
        })
        return {
            vacancyId,
            applicationId,
            cvId,
        }
    }
    const finished = (id: string) =>
        eventually(async () => {
            const res = await (await t.as()).get(`/api/v1/packs/${id}`)
            return [
                'ready',
                'failed',
            ].includes(res.body.status)
                ? res.body
                : undefined
        }, 20_000)

    it('answers the form from facts and the bank, writes the texts with the CV link, and checks the claims', async () => {
        const { vacancyId, applicationId, cvId } = await given()
        const person = await t.as()
        const requested = await person.post('/api/v1/packs').send({
            applicationId,
            vacancyId,
        })
        expect(requested.status).toBe(202)
        const pack = await finished(requested.body.id)
        expect(pack).toMatchObject({
            status: 'ready',
            cvId,
            check: {
                rounds: 1,
                flagged: [
                    {
                        target: 'answer:team',
                        outcome: 'emptied',
                    },
                ],
            },
        })
        const link = `https://cv.example.com/${applicationId}/Alex-Example-Senior-Backend-Engineer-CV.pdf`
        expect(pack.content.cvUrl).toBe(link)
        expect(pack.content.texts.telegram.text).toBe(
            `Hi. I am Alex, a backend engineer: order APIs on PostgreSQL. CV: ${link}. Who runs the next step?`,
        )
        expect(pack.content.texts.emailSubject.text).toBe('Senior Backend Engineer, order APIs')
        expect(pack.content.texts.coverLetter.text.endsWith('Alex')).toBe(true)
        expect(
            pack.content.answers.map((item: { key: string; source: string; answer: string }) => [
                item.key,
                item.source,
                item.answer,
            ]),
        ).toEqual([
            [
                'first_name',
                'profile',
                'Alex',
            ],
            [
                'resume',
                'file',
                '',
            ],
            [
                'sponsor',
                'facts',
                'No',
            ],
            [
                'why',
                'bank',
                'I want to work on tools people rely on every day.',
            ],
            [
                'hard',
                'generated',
                'Order APIs with idempotent processing.',
            ],
            [
                'team',
                'missing',
                '',
            ],
        ])
        // The model saw only the questions code could not answer, and never the person's name or contacts.
        const write = t.llm.requests.find(request => request.metadata?.purpose === 'pack-write')
        const user = write?.messages[1]?.content ?? ''
        expect(user).not.toContain('alex@example.com')
        expect(user).not.toContain('Alex')
        expect(user).toContain('"key":"hard"')
        expect(user).not.toContain('"key":"why"')

        const event = await t.events.next(
            event =>
                event.type === packReadyV1.type
                && (
                    event.payload as {
                        packId?: string
                    }
                ).packId === pack.id,
        )
        expect(event.payload).toMatchObject({
            applicationId,
            cvId,
            missingAnswers: 0,
        })

        // An edit: the person's text marked edited; an empty one goes back.
        const edited = await person.patch(`/api/v1/packs/${pack.id}`).send({
            kind: 'answer',
            key: 'team',
            text: 'Four engineers.',
        })
        expect(edited.status).toBe(200)
        expect(edited.body.content.answers.find((item: { key: string }) => item.key === 'team')).toMatchObject({
            answer: 'Four engineers.',
            edited: true,
        })
        const telegram = await person.patch(`/api/v1/packs/${pack.id}`).send({
            kind: 'telegram',
            text: 'My own message.',
        })
        expect(telegram.body.content.texts.telegram).toEqual({
            text: 'My own message.',
            edited: true,
        })
        const back = await person.patch(`/api/v1/packs/${pack.id}`).send({
            kind: 'telegram',
            text: '',
        })
        expect(back.body.content.texts.telegram.edited).toBe(false)
        expect((await person.get(`/api/v1/packs/latest?applicationId=${applicationId}`)).body.id).toBe(pack.id)
        // The cover letter as a PDF for an upload field (D-154).
        const letter = await person.get(`/api/v1/packs/${pack.id}/cover-letter.pdf`).buffer(true)
        expect(letter.status).toBe(200)
        expect(letter.headers['content-disposition']).toBe('attachment; filename="Alex-Example-Cover-Letter.pdf"')
        expect(
            Buffer.from(letter.body as Buffer)
                .subarray(0, 5)
                .toString(),
        ).toBe('%PDF-')
        expect((await (await t.as(STRANGER)).get(`/api/v1/packs/${pack.id}`)).status).toBe(404)
        expect(
            (
                await person.patch(`/api/v1/packs/${pack.id}`).send({
                    kind: 'answer',
                    key: 'nope',
                    text: 'x',
                })
            ).status,
        ).toBe(404)
    })
})
