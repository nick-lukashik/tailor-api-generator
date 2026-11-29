import {
    Body,
    Controller,
    Get,
    Header,
    HttpCode,
    HttpStatus,
    Param,
    Patch,
    Post,
    Query,
    StreamableFile,
} from '@nestjs/common'
import { ApiAcceptedResponse, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger'
import type { AccessClaims } from '@nick-lukashik/auth'
import { Caller } from '@nick-lukashik/auth/nest'
import type { z } from 'zod'
import { TailorAccess } from '../access/access.guard.js'
import { ApiErrors } from '../common/openapi/openapi.js'
import {
    type EditPack,
    editPackSchema,
    latestPackQuerySchema,
    type PackListQuery,
    packListQuerySchema,
    packListSchema,
    packSchema,
    type RequestPack,
    requestPackSchema,
} from './packs.schemas.js'
import { PacksService } from './packs.service.js'

/** The caller's packs: the answers to an apply form and the texts of an application. */
@ApiTags('packs')
@Controller('packs')
@TailorAccess()
export class PacksController {
    constructor(private readonly packs: PacksService) {}

    @Post()
    @HttpCode(HttpStatus.ACCEPTED)
    @ApiOperation({
        summary: 'Make a new version of the application’s pack',
        description:
            'The apply form by code (contacts, facts, the answers bank), one model call for the texts and the questions left, a claim check against the CV and the profile. A version under way is returned instead of a second one.',
    })
    @ApiAcceptedResponse({
        standardSchema: packSchema,
    })
    @ApiErrors(400, 401, 403, 404)
    request(
        @Caller() caller: AccessClaims,
        @Body({
            schema: requestPackSchema,
        })
        body: RequestPack,
    ) {
        return this.packs.request(caller.userId, body)
    }

    @Get()
    @ApiOperation({
        summary: 'The caller’s packs, newest first',
    })
    @ApiOkResponse({
        standardSchema: packListSchema,
    })
    @ApiErrors(400, 401, 403)
    list(
        @Caller() caller: AccessClaims,
        @Query({
            schema: packListQuerySchema,
        })
        query: PackListQuery,
    ) {
        return this.packs.list(caller.userId, query)
    }

    @Get('latest')
    @ApiOperation({
        summary: 'The newest ready pack of an application; 404 when there is none',
    })
    @ApiOkResponse({
        standardSchema: packSchema,
    })
    @ApiErrors(400, 401, 403, 404)
    latest(
        @Caller() caller: AccessClaims,
        @Query({
            schema: latestPackQuerySchema,
        })
        query: z.output<typeof latestPackQuerySchema>,
    ) {
        return this.packs.latest(caller.userId, query.applicationId)
    }

    @Get(':id')
    @ApiOperation({
        summary: 'One pack with the person’s edits in',
    })
    @ApiOkResponse({
        standardSchema: packSchema,
    })
    @ApiErrors(401, 403, 404)
    get(@Caller() caller: AccessClaims, @Param('id') id: string) {
        return this.packs.get(caller.userId, id)
    }

    @Get(':id/cover-letter.pdf')
    @Header('cache-control', 'private, no-store')
    @ApiOperation({
        summary: 'The cover letter as it stands (edited, else as made) as a one-page PDF for an upload field',
    })
    @ApiProduces('application/pdf')
    @ApiOkResponse({
        description: 'The PDF, as a download named `<First>-<Last>-Cover-Letter.pdf`',
    })
    @ApiErrors(401, 403, 404)
    async coverLetter(@Caller() caller: AccessClaims, @Param('id') id: string) {
        const file = await this.packs.coverLetterPdf(caller.userId, id)
        return new StreamableFile(file.pdf, {
            type: 'application/pdf',
            disposition: `attachment; filename="${file.fileName}"`,
            length: file.pdf.length,
        })
    }

    @Patch(':id')
    @ApiOperation({
        summary: 'Replace a text or a form answer with the person’s own; an empty text goes back to the made one',
    })
    @ApiOkResponse({
        standardSchema: packSchema,
    })
    @ApiErrors(400, 401, 403, 404, 409)
    edit(
        @Caller() caller: AccessClaims,
        @Param('id') id: string,
        @Body({
            schema: editPackSchema,
        })
        body: EditPack,
    ) {
        return this.packs.edit(caller.userId, id, body)
    }
}
