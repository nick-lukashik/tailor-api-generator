import type { Readable } from 'node:stream'

/** A put or head: the object is small (a CV is about 100 KB), so this is generous. */
export const STORAGE_WRITE_TIMEOUT_MS = 15_000
/** A read for a request: below its 10 s budget. */
export const STORAGE_READ_TIMEOUT_MS = 8_000

/**
 * A failed storage call. `code` is short and stored on the CV: `storage_not_configured`
 * (no keys), `storage_unavailable` (network, 5xx, a timeout, a disk error: worth a retry),
 * `storage_refused` (another 4xx: wrong keys or bucket, not retried).
 */
export class StorageError extends Error {
    constructor(
        readonly code: 'storage_not_configured' | 'storage_unavailable' | 'storage_refused',
        readonly status?: number,
    ) {
        super(`File storage failed: ${code}`)
        this.name = 'StorageError'
    }

    get retryable() {
        return this.code === 'storage_unavailable'
    }
}

export type StoredObject = {
    size: number
    contentType?: string
}

export type ObjectStream = StoredObject & {
    body: Readable
}

/**
 * Where the service keeps its files, by key. Two drivers (`STORAGE_DRIVER`):
 * `s3` (Cloudflare R2 in prod, `s3-storage.ts`) and `local` (a folder, for
 * stands and tests, `local-storage.ts`). Inject `FileStorage`.
 */
export abstract class FileStorage {
    abstract readonly configured: boolean

    /** `cv/<id>.pdf` → `<prefix>cv/<id>.pdf`. */
    abstract key(path: string): string

    abstract put(key: string, body: Buffer, contentType: string): Promise<void>

    /** Its size and type, or undefined when there is no such object. */
    abstract head(key: string): Promise<StoredObject | undefined>

    /** The object as a stream, or undefined when there is none. */
    abstract get(key: string): Promise<ObjectStream | undefined>
}
