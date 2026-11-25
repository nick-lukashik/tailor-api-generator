import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { describe, expect, it } from 'vitest'
import { StorageError } from './file-storage.js'
import { LocalStorage } from './local-storage.js'

describe('the local file storage', () => {
    it('stores, describes and streams a file under its key', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'storage-'))
        const storage = new LocalStorage(dir, 'tailor/')
        const key = storage.key('cv/app/one.pdf')
        expect(key).toBe('tailor/cv/app/one.pdf')
        expect(await storage.head(key)).toBeUndefined()
        expect(await storage.get(key)).toBeUndefined()
        await storage.put(key, Buffer.from('%PDF-1.4'), 'application/pdf')
        expect(await storage.head(key)).toEqual({
            size: 8,
            contentType: 'application/pdf',
        })
        const object = await storage.get(key)
        expect(object && (await buffer(object.body)).toString()).toBe('%PDF-1.4')
        expect(await readFile(join(dir, 'tailor', 'cv', 'app', 'one.pdf'), 'utf8')).toBe('%PDF-1.4')
    })

    it('refuses a key that could leave its folder', async () => {
        const storage = new LocalStorage(await mkdtemp(join(tmpdir(), 'storage-')), '')
        for (const key of [
            '../etc/passwd',
            'cv/../../x',
            '/abs/path',
            'cv//x',
        ])
            await expect(storage.put(key, Buffer.from('x'), 'text/plain'), key).rejects.toBeInstanceOf(StorageError)
    })
})
