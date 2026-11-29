import type { Readable } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import { Inject, Injectable, Logger } from '@nestjs/common'
import type { ConfigType } from '@nestjs/config'
import { z } from 'zod'
import { ParserClient } from '../clients/parser.client.js'
import { DB } from '../common/database/database.js'
import { AppError, notFound } from '../common/http/app-error.js'
import { uuidv7 } from '../common/ids.js'
import { cvConfig } from '../config/config.js'
import type { CvRow, Db, Tx } from '../db/types.js'
import { MatchesRepository } from '../match/matches.repository.js'
import { FileStorage, StorageError } from '../storage/file-storage.js'
import { cvStale, type ParserVersions } from '../versions/stale.js'
import { CvJob } from './cv.job.js'
import { CV_PROMPT_VERSION } from './cv.prompts.js'
import { pdfPreview } from './cv-preview.js'
import { cvText } from './cv-text.js'
import { CvsRepository } from './cvs.repository.js'
import type { Cv, CvListQuery, RequestCv } from './cvs.schemas.js'

export type CvFile = {
    fileName: string
    /** The PDF, opened only when it is served (a redirect needs only the name). */
    open: () => Promise<{
        body: Readable
        size: number
    }>
}

const uuid = z.uuid()

/** Versions of a person's tailored CVs: asked for, listed, read, downloaded; the public link. */
@Injectable()
export class CvsService {
    private readonly logger = new Logger(CvsService.name)

    constructor(
        @Inject(DB) private readonly db: Db,
        @Inject(cvConfig.KEY) private readonly config: ConfigType<typeof cvConfig>,
        private readonly repository: CvsRepository,
        private readonly matches: MatchesRepository,
        private readonly storage: FileStorage,
        private readonly job: CvJob,
        private readonly parser: ParserClient,
    ) {}

    toCv(row: CvRow, parser?: ParserVersions): Cv {
        return {
            id: row.id,
            applicationId: row.applicationId,
            vacancyId: row.vacancyId,
            version: row.version,
            status: row.status as Cv['status'],
            failureCode: row.failureCode,
            matchId: row.matchId,
            versions: {
                prompt: row.promptVersion,
                model: row.model,
                profile: row.profileVersion,
                vacancy: row.vacancyVersion,
                vacancyParse:
                    row.vacancyPromptVersion !== null && row.vacancyFormatVersion !== null
                        ? {
                              prompt: row.vacancyPromptVersion,
                              format: row.vacancyFormatVersion,
                          }
                        : null,
            },
            stale: cvStale(row, parser),
            title: row.title,
            inputs: row.inputs ?? null,
            report: row.report ?? null,
            pages: row.pages,
            file:
                row.status === 'ready' && row.fileName && row.fileSize !== null
                    ? {
                          name: row.fileName,
                          size: row.fileSize,
                          publicUrl: `${this.config.publicUrl}/${row.applicationId}/${encodeURIComponent(row.fileName)}`,
                      }
                    : null,
            origin: row.origin,
            createdAt: row.createdAt.toISOString(),
            finishedAt: row.finishedAt?.toISOString() ?? null,
        }
    }

    /**
     * A new version of the application's CV: the one under way is returned
     * instead of a second one. 409 when the vacancy has no succeeded match (or
     * the match named is not one), since the CV follows it.
     */
    async request(userId: string, input: RequestCv): Promise<Cv> {
        const row = await this.db.transaction(async tx => {
            await this.repository.lockKey(tx, `cv:${input.applicationId}`)
            const active = await this.repository.active(tx, input.applicationId)
            if (active) {
                if (active.userId !== userId) throw notFound('Application')
                return active
            }
            return this.create(tx, userId, input, 'person')
        })
        return this.toCv(row, await this.parser.versions())
    }

    /**
     * The first CV of an application, started by its match
     * (`CV_ON_APPLICATION_MATCH`): undefined when the application has a
     * version already, whatever its status, so a repeated job or a second
     * match makes no second CV. The same rules as `request`, 409 included.
     */
    async requestFirst(userId: string, input: RequestCv): Promise<CvRow | undefined> {
        return this.db.transaction(async tx => {
            await this.repository.lockKey(tx, `cv:${input.applicationId}`)
            if (await this.repository.exists(tx, input.applicationId)) return undefined
            return this.create(tx, userId, input, 'application')
        })
    }

    /** Version N+1 and its job, in `tx` under the application's lock. */
    private async create(tx: Tx, userId: string, input: RequestCv, by: 'person' | 'application') {
        const match = input.matchId
            ? await this.matches.get(userId, input.matchId)
            : (
                  await this.matches.list(
                      userId,
                      {
                          vacancyId: input.vacancyId,
                          status: 'succeeded',
                      },
                      1,
                  )
              )[0]
        if (match?.status !== 'succeeded' || match.vacancyId !== input.vacancyId)
            throw new AppError('CONFLICT', 'The vacancy has no finished match yet: a CV follows its match', undefined, {
                extra: {
                    reason: 'match_missing',
                },
            })
        const version = await this.repository.nextVersion(tx, input.applicationId)
        const created = await this.repository.insert(tx, {
            id: uuidv7(),
            userId,
            applicationId: input.applicationId,
            vacancyId: input.vacancyId,
            version,
            status: 'queued',
            matchId: match.id,
            promptVersion: CV_PROMPT_VERSION,
            model: this.config.model,
            effort: this.config.effort,
            origin: by === 'application' ? 'application' : version === 1 ? 'person' : 'regenerate',
        })
        await this.job.request(tx, created.id)
        return created
    }

    async get(userId: string, id: string): Promise<Cv> {
        return this.toCv(await this.own(userId, id), await this.parser.versions())
    }

    async list(userId: string, query: CvListQuery) {
        const rows = await this.repository.list(userId, query, query.limit)
        const parser = await this.parser.versions()
        return {
            items: rows.map(row => this.toCv(row, parser)),
        }
    }

    /** The newest ready version of the application. */
    async latest(userId: string, applicationId: string): Promise<Cv> {
        const [row] = await this.repository.list(
            userId,
            {
                applicationId,
                status: 'ready',
            },
            1,
        )
        if (!row) throw notFound('CV')
        return this.toCv(row, await this.parser.versions())
    }

    /** The newest version of each application named: what a list of applications shows. */
    async newest(userId: string, applicationIds: string[]) {
        const rows = await this.repository.newestOf(userId, applicationIds)
        return {
            items: rows.map(row => ({
                applicationId: row.applicationId,
                id: row.id,
                version: row.version,
                status: row.status as Cv['status'],
                pages: row.pages,
                title: row.title,
                createdAt: row.createdAt.toISOString(),
                finishedAt: row.finishedAt?.toISOString() ?? null,
            })),
        }
    }

    /** The CV's text as printed, from the document it was built from: to compare versions and to read on a phone. */
    async text(userId: string, id: string): Promise<string> {
        const row = await this.own(userId, id)
        if (row.status !== 'ready' || !row.document) throw notFound('CV')
        return cvText(row.document)
    }

    /**
     * Page 1 of a ready version as a PNG (D-154): made once from the stored PDF
     * with poppler and kept next to it (`<cv>.p1.png`).
     */
    async preview(userId: string, id: string): Promise<Buffer> {
        const row = await this.own(userId, id)
        if (row.status !== 'ready' || !row.fileKey) throw notFound('CV')
        const key = row.fileKey.replace(/\.pdf$/, '.p1.png')
        const read = async (fileKey: string) => {
            const object = await this.storage.get(fileKey).catch((error: unknown) => {
                if (error instanceof StorageError)
                    throw new AppError('UNAVAILABLE', 'The CV is unavailable, retry later')
                throw error
            })
            return object ? buffer(object.body) : undefined
        }
        const cached = await read(key)
        if (cached) return cached
        const pdf = await read(row.fileKey)
        if (!pdf) throw notFound('CV')
        let png: Buffer
        try {
            png = await pdfPreview(pdf, this.config.pdftoppm)
        } catch (error) {
            this.logger.warn(
                {
                    cvId: row.id,
                    reason: error instanceof Error ? error.name : 'unknown',
                },
                'CV preview failed',
            )
            throw new AppError('UNAVAILABLE', 'The preview is unavailable, retry later')
        }
        await this.storage.put(key, png, 'image/png').catch(() => undefined)
        return png
    }

    /** The PDF of one of the person's ready versions. */
    async file(userId: string, id: string): Promise<CvFile> {
        return this.fileOf(await this.own(userId, id))
    }

    /** The public link: the newest ready version of the application; anything else is a 404. */
    async publicFile(applicationId: string): Promise<CvFile> {
        if (!uuid.safeParse(applicationId).success) throw notFound('CV')
        const row = await this.repository.latestReady(applicationId)
        if (!row) throw notFound('CV')
        return this.fileOf(row)
    }

    private async own(userId: string, id: string) {
        const row = uuid.safeParse(id).success ? await this.repository.get(userId, id) : undefined
        if (!row) throw notFound('CV')
        return row
    }

    private fileOf(row: CvRow): CvFile {
        const { fileKey, fileName } = row
        if (row.status !== 'ready' || !fileKey || !fileName) throw notFound('CV')
        return this.storedFile(fileName, fileKey, {
            cvId: row.id,
        })
    }

    /** A PDF in storage under `fileKey`, served as `fileName`; `where` names it in the log when it is gone. */
    private storedFile(fileName: string, fileKey: string, where: Record<string, string>): CvFile {
        return {
            fileName,
            open: async () => {
                let object: Awaited<ReturnType<FileStorage['get']>>
                try {
                    object = await this.storage.get(fileKey)
                } catch (error) {
                    if (error instanceof StorageError)
                        throw new AppError('UNAVAILABLE', 'The CV is unavailable, retry later')
                    throw error
                }
                if (!object) {
                    this.logger.warn(where, 'Ready CV missing from storage')
                    throw notFound('CV')
                }
                return {
                    body: object.body,
                    size: object.size,
                }
            },
        }
    }
}
