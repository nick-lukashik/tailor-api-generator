import { Inject, Injectable, Logger } from '@nestjs/common'
import type { ConfigType } from '@nestjs/config'
import { z } from 'zod'
import { llmConfig } from '../config/config.js'
import { classifyGatewayError, jobSchema, LlmCallError, type LlmJob } from './llm-gateway.js'

/** One HTTP exchange with the gateway: queuing a job or asking for its state. Never the model run itself. */
export const LLM_REQUEST_TIMEOUT_MS = 8_000

export type StructuredCall = {
    model: string
    /** One of the model's efforts (`GET /api/v1/models`); the model's default when absent. */
    reasoningEffort?: string
    system: string
    user: string
    /** The answer's schema, sent as JSON Schema. */
    schema: z.ZodType
    schemaName: string
    /** What the call is for, in the gateway's journal. */
    purpose: string
}

const parseJson = (text: string): unknown => {
    try {
        return JSON.parse(text)
    } catch {
        return undefined
    }
}

/**
 * The platform model gateway (llm-gateway, OpenAI-compatible), through its
 * jobs: `POST /api/v1/jobs` queues a chat completion with a JSON Schema and
 * answers at once, `GET /api/v1/jobs/:id` tells how it went. A model call can
 * take minutes, so nothing here waits for it. Prompts, answers and the key are
 * never logged; failures are `LlmCallError` with a short code.
 */
@Injectable()
export class LlmGatewayClient {
    private readonly logger = new Logger(LlmGatewayClient.name)

    constructor(@Inject(llmConfig.KEY) private readonly config: ConfigType<typeof llmConfig>) {}

    /** Queues the call; the id of its job. */
    async submit(call: StructuredCall, signal?: AbortSignal): Promise<string> {
        const body = await this.request(
            'POST',
            '/api/v1/jobs',
            {
                model: call.model,
                ...(call.reasoningEffort
                    ? {
                          reasoning_effort: call.reasoningEffort,
                      }
                    : {}),
                messages: [
                    {
                        role: 'system',
                        content: call.system,
                    },
                    {
                        role: 'user',
                        content: call.user,
                    },
                ],
                response_format: {
                    type: 'json_schema',
                    json_schema: {
                        name: call.schemaName,
                        schema: z.toJSONSchema(call.schema),
                        strict: true,
                    },
                },
                metadata: {
                    purpose: call.purpose,
                },
            },
            signal,
        )
        const job = jobSchema.safeParse(body)
        if (!job.success) throw new LlmCallError('llm_invalid_response', false)
        return job.data.id
    }

    /** The job as the gateway has it now. A job it no longer knows is `llm_job_lost`. */
    async job(id: string, signal?: AbortSignal): Promise<LlmJob> {
        let body: unknown
        try {
            body = await this.request('GET', `/api/v1/jobs/${encodeURIComponent(id)}`, undefined, signal)
        } catch (error) {
            if (error instanceof LlmCallError && error.status === 404)
                throw new LlmCallError('llm_job_lost', false, 404)
            throw error
        }
        const job = jobSchema.safeParse(body)
        if (!job.success) throw new LlmCallError('llm_invalid_response', false)
        return job.data
    }

    private async request(method: 'GET' | 'POST', path: string, json: unknown, signal?: AbortSignal): Promise<unknown> {
        const deadline = AbortSignal.timeout(LLM_REQUEST_TIMEOUT_MS)
        let response: Response
        let text: string
        try {
            response = await fetch(`${this.config.url}${path}`, {
                method,
                headers: {
                    authorization: `Bearer ${this.config.key}`,
                    accept: 'application/json',
                    ...(json === undefined
                        ? {}
                        : {
                              'content-type': 'application/json',
                          }),
                },
                ...(json === undefined
                    ? {}
                    : {
                          body: JSON.stringify(json),
                      }),
                signal: signal
                    ? AbortSignal.any([
                          deadline,
                          signal,
                      ])
                    : deadline,
            })
            text = await response.text()
        } catch (error) {
            const code = deadline.aborted ? 'llm_timeout' : signal?.aborted ? 'llm_aborted' : 'llm_unreachable'
            this.logger.warn(
                {
                    code,
                    reason: error instanceof Error ? error.name : 'unknown',
                },
                'Model gateway request failed',
            )
            throw new LlmCallError(code, true)
        }
        const body = parseJson(text)
        if (!response.ok) {
            const failure = classifyGatewayError(response.status, body)
            this.logger.warn(
                {
                    status: response.status,
                    code: failure.code,
                    retryable: failure.retryable,
                },
                'Model gateway refused the request',
            )
            throw failure
        }
        return body
    }
}
