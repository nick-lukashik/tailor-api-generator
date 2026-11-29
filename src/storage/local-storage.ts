import { createReadStream } from 'node:fs'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'
import { Logger } from '@nestjs/common'
import { FileStorage, type ObjectStream, StorageError, type StoredObject } from './file-storage.js'

const KEY = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*$/i

const missing = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'

/**
 * Files in a folder (`STORAGE_DIR`), for stands and tests: a key is a path
 * under it, the content type sits next to the file (`<file>.type`). A write
 * goes to a temporary file first, so a reader never sees half a PDF.
 */
export class LocalStorage extends FileStorage {
    private readonly logger = new Logger(LocalStorage.name)
    private readonly root: string
    readonly configured = true

    constructor(
        dir: string,
        private readonly prefix: string,
    ) {
        super()
        this.root = resolve(dir)
    }

    key(path: string) {
        return `${this.prefix}${path}`
    }

    async put(key: string, body: Buffer, contentType: string): Promise<void> {
        const file = this.path(key)
        await this.guard('put', key, async () => {
            await mkdir(dirname(file), {
                recursive: true,
            })
            const temporary = `${file}.${process.pid}.tmp`
            await writeFile(temporary, body)
            await writeFile(`${file}.type`, contentType)
            await rename(temporary, file)
        })
    }

    async head(key: string): Promise<StoredObject | undefined> {
        const file = this.path(key)
        return this.guard('head', key, async () => {
            try {
                const info = await stat(file)
                return {
                    size: info.size,
                    contentType: await this.type(file),
                }
            } catch (error) {
                if (missing(error)) return undefined
                throw error
            }
        })
    }

    async get(key: string): Promise<ObjectStream | undefined> {
        const head = await this.head(key)
        if (!head) return undefined
        return {
            ...head,
            body: createReadStream(this.path(key)),
        }
    }

    /** The key as a path inside the folder; anything that could leave it is refused. */
    private path(key: string) {
        if (!KEY.test(key) || key.split('/').some(part => part === '..' || part === '.'))
            throw new StorageError('storage_refused')
        const file = resolve(this.root, key)
        if (!file.startsWith(`${this.root}${sep}`)) throw new StorageError('storage_refused')
        return file
    }

    private async type(file: string) {
        try {
            return (await readFile(`${file}.type`, 'utf8')).trim() || undefined
        } catch {
            return undefined
        }
    }

    private async guard<T>(operation: string, key: string, run: () => Promise<T>): Promise<T> {
        try {
            return await run()
        } catch (error) {
            if (error instanceof StorageError) throw error
            this.logger.warn(
                {
                    operation,
                    key,
                    reason: (error as NodeJS.ErrnoException | undefined)?.code ?? 'unknown',
                },
                'Local file storage call failed',
            )
            throw new StorageError('storage_unavailable')
        }
    }
}
