import { Inject, Injectable, Logger } from '@nestjs/common'
import type { ConfigType } from '@nestjs/config'
import { z } from 'zod'
import { ping } from '../clients/internal-client.js'
import { AppError, type ErrorDetail } from '../common/http/app-error.js'
import { texConfig } from '../config/config.js'
import { type CvDocument, type CvMeasurement, type CvTemplate, cvMeasurementSchema } from './cv-document.js'

/**
 * One render: tailor-api-tex's own budget is 45 s per build and 60 s per request,
 * so its 504 normally answers first; this is the last resort. The routes that
 * wait for it have a longer request budget (`@RequestBudget`).
 */
export const TEX_RENDER_TIMEOUT_MS = 60_000

export type RenderRequest = {
    document: CvDocument
    template?: CvTemplate
    maxPages?: number
}

export type RenderedPdf = {
    body: ReadableStream<Uint8Array>
    /** Bytes, when tailor-api-tex sent Content-Length. */
    length?: number
    pages?: number
    /** Fill of the last page, 0..1. */
    fill?: number
}

const texErrorSchema = z.object({
    code: z.string(),
    message: z.string(),
    details: z
        .array(
            z.object({
                path: z.string(),
                message: z.string(),
            }),
        )
        .optional(),
})

/** A 429 (every build slot of tailor-api-tex busy, another caller's builds) is waited out this many times. */
export const TEX_BUSY_RETRIES = 6
const BUSY_DELAY_MS = 1_000
const BUSY_DELAY_MAX_MS = 15_000

/**
 * At most `size` calls at once in this process, the rest wait their turn in
 * order (D-133: tailor-api-tex has 2 build slots and refuses a third with 429, so
 * the queue is on the caller's side).
 */
export class Slots {
    private busy = 0
    private readonly waiting: (() => void)[] = []

    constructor(private readonly size: number) {}

    get inUse() {
        return this.busy
    }

    get queued() {
        return this.waiting.length
    }

    async run<T>(task: () => Promise<T>): Promise<T> {
        if (this.busy >= this.size)
            await new Promise<void>(resolve => {
                this.waiting.push(resolve)
            })
        else this.busy++
        try {
            return await task()
        } finally {
            const next = this.waiting.shift()
            if (next) next()
            else this.busy--
        }
    }
}

const delay = (ms: number, signal?: AbortSignal) =>
    new Promise<void>(resolve => {
        const timer = setTimeout(resolve, ms)
        signal?.addEventListener(
            'abort',
            () => {
                clearTimeout(timer)
                resolve()
            },
            {
                once: true,
            },
        )
    })

const numberHeader = (value: string | null) => {
    const parsed = value === null ? Number.NaN : Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
}

/** tailor-api-tex (internal, service token): CvDocument → PDF. */
@Injectable()
export class TailorTexClient {
    private readonly logger = new Logger(TailorTexClient.name)
    private readonly slots: Slots

    constructor(@Inject(texConfig.KEY) private readonly config: ConfigType<typeof texConfig>) {
        this.slots = new Slots(config.concurrency)
    }

    ping(): Promise<void> {
        return ping(this.config.url)
    }

    /** Builds of this process waiting for a slot. */
    get queued() {
        return this.slots.queued
    }

    /**
     * The PDF as a stream. Errors are the contract's: 422 when the document
     * cannot be built (TeX error, too many pages, a value over a template
     * limit), 503 when tailor-api-tex is down or busy, 504 when it is too slow.
     * `signal` aborts the build, e.g. when the caller went away.
     */
    async render(request: RenderRequest, signal?: AbortSignal): Promise<RenderedPdf> {
        const response = await this.post('render', 'application/pdf', request, signal)
        if (response.ok && response.body)
            return {
                body: response.body,
                length: numberHeader(response.headers.get('content-length')),
                pages: numberHeader(response.headers.get('x-pdf-pages')),
                fill: numberHeader(response.headers.get('x-pdf-fill')),
            }
        throw await this.failure(response)
    }

    /**
     * Builds the document and returns its measurements without the PDF: the
     * pages, the fill, the lines of each block and the widest overfull line.
     * More pages than `maxPages` is `fits: false`, not an error; the other
     * errors are those of `render`.
     */
    async measure(request: RenderRequest, signal?: AbortSignal): Promise<CvMeasurement> {
        const response = await this.post('measure', 'application/json', request, signal)
        if (!response.ok) throw await this.failure(response)
        const parsed = cvMeasurementSchema.safeParse(await response.json().catch(() => undefined))
        if (parsed.success) return parsed.data
        this.logger.warn(
            {
                status: response.status,
            },
            'tailor-api-tex measure answer off the schema',
        )
        throw new AppError('UNAVAILABLE', 'The CV renderer is unavailable, retry later')
    }

    /**
     * One build in a slot of this process; a 429 (the slots of tailor-api-tex
     * taken by another caller) waits with a growing delay and tries again.
     */
    private post(
        route: 'render' | 'measure',
        accept: string,
        request: RenderRequest,
        signal?: AbortSignal,
    ): Promise<Response> {
        return this.slots.run(async () => {
            for (let attempt = 0; ; attempt++) {
                const response = await this.send(route, accept, request, signal)
                if (response.status !== 429 || attempt >= TEX_BUSY_RETRIES || signal?.aborted) return response
                await response.body?.cancel()
                const after = numberHeader(response.headers.get('retry-after'))
                await delay(
                    Math.min(after !== undefined ? after * 1000 : BUSY_DELAY_MS * 2 ** attempt, BUSY_DELAY_MAX_MS),
                    signal,
                )
            }
        })
    }

    private async send(
        route: 'render' | 'measure',
        accept: string,
        request: RenderRequest,
        signal?: AbortSignal,
    ): Promise<Response> {
        const deadline = AbortSignal.timeout(TEX_RENDER_TIMEOUT_MS)
        try {
            return await fetch(`${this.config.url}/api/v1/cv/${route}`, {
                method: 'POST',
                headers: {
                    authorization: `Bearer ${this.config.token}`,
                    'content-type': 'application/json',
                    accept,
                },
                body: JSON.stringify(request),
                signal: signal
                    ? AbortSignal.any([
                          deadline,
                          signal,
                      ])
                    : deadline,
            })
        } catch (error) {
            if (deadline.aborted) throw new AppError('TIMEOUT', 'The CV took too long to build')
            // The caller went away: nobody reads the answer.
            if (signal?.aborted) throw new AppError('UNAVAILABLE', 'The request was cancelled')
            this.logger.warn(
                {
                    err: error,
                },
                'tailor-api-tex unreachable',
            )
            throw new AppError('UNAVAILABLE', 'The CV renderer is unavailable, retry later')
        }
    }

    private async failure(response: Response): Promise<AppError> {
        const parsed = texErrorSchema.safeParse(await response.json().catch(() => undefined))
        const body = parsed.success ? parsed.data : undefined
        const details: ErrorDetail[] | undefined = body?.details
        switch (response.status) {
            // A TeX error (the log tail in details) or more pages than maxPages.
            case 422:
                return new AppError('UNPROCESSABLE', body?.message ?? 'The CV could not be built', details)
            // The document broke a limit of the template (paths start with `document.`).
            case 400:
                return new AppError('UNPROCESSABLE', 'The profile does not fit the CV template', details)
            case 429:
                return new AppError('UNAVAILABLE', 'The CV renderer is busy, retry in a minute')
            case 504:
                return new AppError('TIMEOUT', 'The CV took too long to build')
            default:
                // 401 (a wrong token), 5xx: nothing the person can fix.
                this.logger.warn(
                    {
                        status: response.status,
                        code: body?.code,
                    },
                    'tailor-api-tex failed',
                )
                return new AppError('UNAVAILABLE', 'The CV renderer is unavailable, retry later')
        }
    }
}
