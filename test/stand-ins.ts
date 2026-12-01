import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'

const listen = async (server: Server) => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('no address')
    return `http://127.0.0.1:${address.port}`
}

const close = (server: Server) =>
    new Promise<void>(resolve => {
        server.closeAllConnections()
        server.close(() => resolve())
    })

const bodyOf = async (request: IncomingMessage) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    return Buffer.concat(chunks).toString('utf8')
}

export const CATALOG_TEST_TOKEN = 'test-catalog-token-0123456789abcdef'
export const PROFILE_TEST_TOKEN = 'test-profile-token-0123456789abcdef'
export const PARSER_TEST_TOKEN = 'test-parser-token-0123456789abcdef'

/** What tailor-api-parser's `GET /internal/skill-families` answers in tests: a few families of its seed. */
export const TEST_FAMILIES = {
    families: [
        {
            id: 'message-broker',
            terms: [
                'Amazon SQS',
                'Kafka',
                'NATS',
                'RabbitMQ',
            ],
        },
        {
            id: 'frontend-framework',
            terms: [
                'Angular',
                'React',
                'Svelte',
                'Vue',
            ],
        },
        {
            id: 'relational-db',
            terms: [
                'MySQL',
                'PostgreSQL',
            ],
        },
    ],
}

/**
 * A stand-in for the internal routes of another service: `put(path, body)`
 * answers `GET /api/v1/internal<path>` (the query is part of the key) behind
 * the service token, anything else is a 404; `setDown(true)` answers 503.
 */
export async function startInternal(token: string) {
    const routes = new Map<string, unknown>()
    const calls: string[] = []
    let down = false
    const server = createServer((request, response) => {
        response.setHeader('content-type', 'application/json')
        if (request.url === '/health/live') {
            response.end('{}')
            return
        }
        calls.push(request.url ?? '')
        if (down) {
            response.statusCode = 503
            response.end('{}')
            return
        }
        if (request.headers.authorization !== `Bearer ${token}`) {
            response.statusCode = 401
            response.end('{}')
            return
        }
        const path = (request.url ?? '').replace(/^\/api\/v1\/internal/, '')
        if (!routes.has(path)) {
            response.statusCode = 404
            response.end('{}')
            return
        }
        response.end(JSON.stringify(routes.get(path)))
    })
    const url = await listen(server)
    return {
        url,
        calls,
        put: (path: string, body: unknown) => routes.set(path, body),
        clear: () => routes.clear(),
        setDown: (value: boolean) => {
            down = value
        },
        close: () => close(server),
    }
}

export const LLM_TEST_KEY = 'test-llm-key-0123456789abcdef-0123456789'

type ChatRequest = {
    model: string
    reasoning_effort?: string
    messages: {
        role: string
        content: string
    }[]
    response_format: {
        type: string
        json_schema: {
            name: string
            schema: Record<string, unknown>
        }
    }
    metadata?: Record<string, string>
}

type Reply =
    | {
          output: unknown
      }
    | {
          error: {
              code: string
              retryable: boolean
          }
      }
    | 'pending'

/**
 * A stand-in for the model gateway's jobs: `POST /api/v1/jobs` stores the
 * request and answers 202, `GET /api/v1/jobs/:id` answers what `reply` says
 * for that request right now.
 */
export async function startLlmGateway() {
    const jobs = new Map<string, ChatRequest>()
    const requests: ChatRequest[] = []
    let reply: (request: ChatRequest) => Reply = () => 'pending'
    const server = createServer(async (request, response) => {
        response.setHeader('content-type', 'application/json')
        if (request.headers.authorization !== `Bearer ${LLM_TEST_KEY}`) {
            response.statusCode = 401
            response.end(
                JSON.stringify({
                    error: {
                        code: 'invalid_api_key',
                    },
                }),
            )
            return
        }
        if (request.method === 'POST' && request.url === '/api/v1/jobs') {
            const chat = JSON.parse(await bodyOf(request)) as ChatRequest
            const id = randomUUID()
            jobs.set(id, chat)
            requests.push(chat)
            response.statusCode = 202
            response.end(
                JSON.stringify({
                    id,
                    object: 'job',
                    status: 'queued',
                    created_at: new Date().toISOString(),
                }),
            )
            return
        }
        const id = /^\/api\/v1\/jobs\/([^/?]+)$/.exec(request.url ?? '')?.[1]
        const chat = id ? jobs.get(id) : undefined
        if (request.method !== 'GET' || !id || !chat) {
            response.statusCode = 404
            response.end(
                JSON.stringify({
                    code: 'NOT_FOUND',
                    message: 'Job not found',
                }),
            )
            return
        }
        const answer = reply(chat)
        const base = {
            id,
            object: 'job',
            created_at: new Date().toISOString(),
            started_at: null,
            finished_at: null,
            result: null,
            error: null,
        }
        if (answer === 'pending') {
            response.end(
                JSON.stringify({
                    ...base,
                    status: 'running',
                }),
            )
            return
        }
        if ('error' in answer) {
            response.end(
                JSON.stringify({
                    ...base,
                    status: 'failed',
                    error: {
                        error: {
                            message: 'The provider said something long',
                            type: answer.error.code,
                            code: answer.error.code,
                            param: null,
                            retryable: answer.error.retryable,
                            resets_at: null,
                        },
                    },
                }),
            )
            return
        }
        response.end(
            JSON.stringify({
                ...base,
                status: 'succeeded',
                result: {
                    id: `chatcmpl-${id}`,
                    object: 'chat.completion',
                    model: chat.model,
                    choices: [
                        {
                            index: 0,
                            message: {
                                role: 'assistant',
                                content:
                                    typeof answer.output === 'string' ? answer.output : JSON.stringify(answer.output),
                            },
                            finish_reason: 'stop',
                        },
                    ],
                    usage: {
                        prompt_tokens: 1200,
                        completion_tokens: 800,
                        total_tokens: 2000,
                    },
                },
            }),
        )
    })
    const url = await listen(server)
    return {
        url,
        /** Every request queued so far. */
        requests,
        /** What the gateway answers for a request from now on. */
        answer: (next: (request: ChatRequest) => Reply) => {
            reply = next
        },
        reset: () => {
            requests.length = 0
            jobs.clear()
            reply = () => 'pending'
        },
        close: () => close(server),
    }
}

export const TEX_TEST_TOKEN = 'test-tex-token-0123456789abcdef-012345'

/** A PDF a reader opens: one empty page. */
export const TINY_PDF = Buffer.from(
    '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
)

type TexReply = {
    status: number
    pages?: number
    /** Fill of every page, 0.8 by default. */
    fill?: number
}

/**
 * A stand-in for tailor-api-tex: `POST /api/v1/cv/measure` and `/render` behind
 * the service token, with its 2 build slots (a third build at once is a 429);
 * `answer` sets what the next builds get, `slow` holds each build that long.
 */
export async function startTex() {
    const requests: {
        route: string
        document: Record<string, unknown>
        maxPages?: number
    }[] = []
    let next: (route: string) => TexReply = () => ({
        status: 200,
        pages: 2,
    })
    let busy = 0
    let peak = 0
    let refused = 0
    let slowMs = 0
    const server = createServer(async (request, response) => {
        if (request.url === '/health/live') {
            response.end('{}')
            return
        }
        const route = /^\/api\/v1\/cv\/(measure|render)$/.exec(request.url ?? '')?.[1]
        if (request.headers.authorization !== `Bearer ${TEX_TEST_TOKEN}` || !route || request.method !== 'POST') {
            response.statusCode = route ? 401 : 404
            response.end('{}')
            return
        }
        const body = JSON.parse(await bodyOf(request)) as {
            document: Record<string, unknown>
            maxPages?: number
        }
        if (busy >= 2) {
            refused++
            response.statusCode = 429
            response.setHeader('content-type', 'application/json')
            response.end(
                JSON.stringify({
                    code: 'RATE_LIMITED',
                    message: 'Every build slot is busy',
                }),
            )
            return
        }
        busy++
        peak = Math.max(peak, busy)
        try {
            requests.push({
                route,
                ...body,
            })
            if (slowMs) await new Promise(resolve => setTimeout(resolve, slowMs))
            const reply = next(route)
            if (reply.status !== 200) {
                response.statusCode = reply.status
                response.setHeader('content-type', 'application/json')
                response.end(
                    JSON.stringify({
                        code: reply.status === 422 ? 'UNPROCESSABLE' : 'INTERNAL',
                        message: 'The build failed',
                    }),
                )
                return
            }
            const pages = reply.pages ?? 2
            if (route === 'measure') {
                response.setHeader('content-type', 'application/json')
                response.end(
                    JSON.stringify({
                        pages,
                        fill: Array.from(
                            {
                                length: pages,
                            },
                            () => reply.fill ?? 0.8,
                        ),
                        sizeBytes: TINY_PDF.length,
                        fits: pages <= (body.maxPages ?? 2),
                        overfullPt: 0,
                        fontsOk: true,
                        blocks: [],
                        warnings: [],
                    }),
                )
                return
            }
            response.setHeader('content-type', 'application/pdf')
            response.setHeader('content-length', String(TINY_PDF.length))
            response.setHeader('x-pdf-pages', String(pages))
            response.end(TINY_PDF)
        } finally {
            busy--
        }
    })
    const url = await listen(server)
    return {
        url,
        requests,
        /** The most builds it ran at once. */
        peak: () => peak,
        /** Builds it refused with a 429. */
        refused: () => refused,
        answer: (reply: (route: string) => TexReply) => {
            next = reply
        },
        slow: (ms: number) => {
            slowMs = ms
        },
        reset: () => {
            requests.length = 0
            peak = 0
            refused = 0
            slowMs = 0
            next = () => ({
                status: 200,
                pages: 2,
            })
        },
        close: () => close(server),
    }
}
