/** One request to another Tailor service. */
export const INTERNAL_TIMEOUT_MS = 8_000

/** Another service could not give what was asked. `retryable`: it was down or slow, not a refusal. */
export class UpstreamError extends Error {
    constructor(
        readonly code: string,
        readonly retryable: boolean,
    ) {
        super(code)
        this.name = 'UpstreamError'
    }
}

/**
 * GET of a service's `/api/v1/internal/*` route with its service token. A 404
 * is `<service>_not_found` (not retried); 5xx, a timeout and no answer are
 * retried.
 */
export async function internalGet(
    service: string,
    config: {
        url: string
        token: string
    },
    path: string,
    signal?: AbortSignal,
): Promise<unknown> {
    const deadline = AbortSignal.timeout(INTERNAL_TIMEOUT_MS)
    let response: Response
    let body: unknown
    try {
        response = await fetch(`${config.url}/api/v1/internal${path}`, {
            headers: {
                authorization: `Bearer ${config.token}`,
                accept: 'application/json',
            },
            signal: signal
                ? AbortSignal.any([
                      deadline,
                      signal,
                  ])
                : deadline,
        })
        body = await response.json().catch(() => undefined)
    } catch {
        throw new UpstreamError(deadline.aborted ? `${service}_timeout` : `${service}_unreachable`, true)
    }
    if (response.status === 404) throw new UpstreamError(`${service}_not_found`, false)
    if (!response.ok) throw new UpstreamError(`${service}_http_${response.status}`, response.status >= 500)
    return body
}

/** For readiness: the service answers its liveness probe. */
export async function ping(url: string): Promise<void> {
    const response = await fetch(`${url}/health/live`, {
        signal: AbortSignal.timeout(2_000),
    })
    if (!response.ok) throw new Error(`status ${response.status}`)
}
