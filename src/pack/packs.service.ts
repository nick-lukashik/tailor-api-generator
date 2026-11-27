import { Inject, Injectable } from '@nestjs/common'
import type { ConfigType } from '@nestjs/config'
import { z } from 'zod'
import { ParserClient } from '../clients/parser.client.js'
import { ProfileClient } from '../clients/profile.client.js'
import { DB } from '../common/database/database.js'
import { AppError, notFound } from '../common/http/app-error.js'
import { uuidv7 } from '../common/ids.js'
import { packConfig } from '../config/config.js'
import { cvFileName } from '../cv/cv-file-name.js'
import type { PackEdits } from '../db/schema.js'
import type { Db, PackRow } from '../db/types.js'
import { type ParserVersions, packStale } from '../versions/stale.js'
import { letterPdf } from './letter-pdf.js'
import { PackJob } from './pack.job.js'
import { PACK_PROMPT_VERSION } from './pack.prompt.js'
import type { PackContent } from './pack-format.js'
import { PacksRepository } from './packs.repository.js'
import type { EditPack, Pack, PackListQuery, RequestPack } from './packs.schemas.js'

const uuid = z.uuid()

/** The pack as made with the person's edits in, each marked `edited`. */
export function withEdits(content: PackContent, edits: PackEdits | null): PackContent {
    if (!edits) return content
    const texts = {
        ...content.texts,
    }
    for (const [kind, text] of Object.entries(edits.texts)) {
        if (text === undefined || !(kind in texts)) continue
        texts[kind as keyof typeof texts] = {
            text,
            edited: true,
        }
    }
    return {
        ...content,
        texts,
        answers: content.answers.map(item =>
            item.key in edits.answers
                ? {
                      ...item,
                      answer: edits.answers[item.key] ?? item.answer,
                      edited: true,
                  }
                : item,
        ),
    }
}

/** Packs of a person's applications: asked for, listed, read, edited. */
@Injectable()
export class PacksService {
    constructor(
        @Inject(DB) private readonly db: Db,
        @Inject(packConfig.KEY) private readonly config: ConfigType<typeof packConfig>,
        private readonly repository: PacksRepository,
        private readonly job: PackJob,
        private readonly profiles: ProfileClient,
        private readonly parser: ParserClient,
    ) {}

    toPack(row: PackRow, parser?: ParserVersions): Pack {
        return {
            id: row.id,
            applicationId: row.applicationId,
            vacancyId: row.vacancyId,
            version: row.version,
            status: row.status as Pack['status'],
            failureCode: row.failureCode,
            matchId: row.matchId,
            cvId: row.cvId,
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
            stale: packStale(row, parser),
            content: row.content ? withEdits(row.content, row.edits ?? null) : null,
            check: row.check
                ? {
                      rounds: row.check.rounds,
                      checked: row.check.checked,
                      flagged: row.check.flagged,
                  }
                : null,
            origin: row.origin,
            createdAt: row.createdAt.toISOString(),
            finishedAt: row.finishedAt?.toISOString() ?? null,
            editedAt: row.editedAt?.toISOString() ?? null,
        }
    }

    /** A new version of the application's pack; one under way is returned instead of a second. */
    async request(userId: string, input: RequestPack): Promise<Pack> {
        const row = await this.db.transaction(async tx => {
            await this.repository.lockKey(tx, `pack:${input.applicationId}`)
            const active = await this.repository.active(tx, input.applicationId)
            if (active) {
                if (active.userId !== userId) throw notFound('Application')
                return active
            }
            const version = await this.repository.nextVersion(tx, input.applicationId)
            const created = await this.repository.insert(tx, {
                id: uuidv7(),
                userId,
                applicationId: input.applicationId,
                vacancyId: input.vacancyId,
                version,
                status: 'queued',
                promptVersion: PACK_PROMPT_VERSION,
                model: this.config.model,
                effort: this.config.effort,
                origin: version === 1 ? 'person' : 'regenerate',
            })
            await this.job.request(tx, created.id)
            return created
        })
        return this.toPack(row, await this.parser.versions())
    }

    async get(userId: string, id: string): Promise<Pack> {
        return this.toPack(await this.own(userId, id), await this.parser.versions())
    }

    async list(userId: string, query: PackListQuery) {
        const rows = await this.repository.list(userId, query, query.limit)
        const parser = await this.parser.versions()
        return {
            items: rows.map(row => this.toPack(row, parser)),
        }
    }

    async latest(userId: string, applicationId: string): Promise<Pack> {
        const [row] = await this.repository.list(
            userId,
            {
                applicationId,
                status: 'ready',
            },
            1,
        )
        if (!row) throw notFound('Pack')
        return this.toPack(row, await this.parser.versions())
    }

    /** The person's own text in place of a made one; an empty text goes back to what was made. */
    async edit(userId: string, id: string, input: EditPack): Promise<Pack> {
        const row = await this.own(userId, id)
        if (row.status !== 'ready' || !row.content) throw new AppError('CONFLICT', 'The pack is not ready yet')
        const edits: PackEdits = {
            texts: {
                ...(row.edits?.texts ?? {}),
            },
            answers: {
                ...(row.edits?.answers ?? {}),
            },
        }
        if (input.kind === 'answer') {
            if (!row.content.answers.some(item => item.key === input.key)) throw notFound('Form field')
            if (input.text) edits.answers[input.key] = input.text
            else delete edits.answers[input.key]
        } else if (input.text) edits.texts[input.kind] = input.text
        else delete edits.texts[input.kind]
        const saved = await this.repository.setEdits(row.id, edits)
        if (!saved) throw new AppError('CONFLICT', 'The pack is not ready yet')
        return this.toPack(saved, await this.parser.versions())
    }

    /** The cover letter as it stands (the person's edit, else as made) as a PDF for an upload field (D-154). */
    async coverLetterPdf(
        userId: string,
        id: string,
    ): Promise<{
        fileName: string
        pdf: Buffer
    }> {
        const pack = this.toPack(await this.own(userId, id), await this.parser.versions())
        const text = pack.content?.texts.coverLetter.text.trim()
        if (!text) throw notFound('Cover letter')
        const { document } = await this.profiles.cvInput(userId)
        const language = pack.content?.language ?? 'en'
        const name = document.person.names.find(item => item.locale === language) ?? document.person.names[0]
        const fullName = name ? `${name.firstName} ${name.lastName}`.trim() : ''
        const linkedin = document.person.links.find(link => link.kind === 'linkedin')
        const pdf = await letterPdf({
            name: fullName,
            contacts: [
                document.person.email ?? '',
                document.person.phone?.display ?? '',
                [
                    document.person.location.city,
                    document.person.location.country,
                ]
                    .filter(Boolean)
                    .join(', '),
                linkedin?.label || linkedin?.url || '',
            ],
            title: `${fullName}, cover letter`,
            text,
        })
        return {
            fileName: cvFileName(fullName, 'Cover Letter').replace(/-CV\.pdf$/, '.pdf'),
            pdf,
        }
    }

    private async own(userId: string, id: string) {
        const row = uuid.safeParse(id).success ? await this.repository.get(userId, id) : undefined
        if (!row) throw notFound('Pack')
        return row
    }
}
