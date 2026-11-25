import {
    Body,
    Controller,
    Get,
    Header,
    HttpCode,
    HttpStatus,
    Param,
    Post,
    Query,
    Res,
    StreamableFile,
} from '@nestjs/common'
import { ApiAcceptedResponse, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger'
import type { AccessClaims } from '@nick-lukashik/auth'
import { Caller } from '@nick-lukashik/auth/nest'
import type { Response } from 'express'
import type { z } from 'zod'
import { TailorAccess } from '../access/access.guard.js'
import { ApiErrors } from '../common/openapi/openapi.js'
import {
    type CvListQuery,
    cvListQuerySchema,
    cvListSchema,
    cvSchema,
    cvSummaryListSchema,
    latestCvQuerySchema,
    newestCvsQuerySchema,
    type RequestCv,
    requestCvSchema,
} from './cvs.schemas.js'
import { CvsService } from './cvs.service.js'

/** The caller's tailored CVs: asked for, listed, read, downloaded. */
@ApiTags('cvs')
@Controller('cvs')
@TailorAccess()
export class CvsController {
    constructor(private readonly cvs: CvsService) {}

    @Post()
    @HttpCode(HttpStatus.ACCEPTED)
    @ApiOperation({
        summary: 'Make a new version of the application’s CV from the vacancy’s match and the current profile',
        description:
            'One model call for the bullets and the summary (none for a general vacancy), the fit to the profile’s pages and the PDF. A version under way is returned instead of a second one. 409 (`reason: match_missing`) while the vacancy has no finished match.',
    })
    @ApiAcceptedResponse({
        standardSchema: cvSchema,
    })
    @ApiErrors(400, 401, 403, 404, 409)
    request(
        @Caller() caller: AccessClaims,
        @Body({
            schema: requestCvSchema,
        })
        body: RequestCv,
    ) {
        return this.cvs.request(caller.userId, body)
    }

    @Get()
    @ApiOperation({
        summary: 'The caller’s CV versions, newest first',
    })
    @ApiOkResponse({
        standardSchema: cvListSchema,
    })
    @ApiErrors(400, 401, 403)
    list(
        @Caller() caller: AccessClaims,
        @Query({
            schema: cvListQuerySchema,
        })
        query: CvListQuery,
    ) {
        return this.cvs.list(caller.userId, query)
    }

    @Get('latest')
    @ApiOperation({
        summary: 'The newest ready CV of an application; 404 when there is none',
    })
    @ApiOkResponse({
        standardSchema: cvSchema,
    })
    @ApiErrors(400, 401, 403, 404)
    latest(
        @Caller() caller: AccessClaims,
        @Query({
            schema: latestCvQuerySchema,
        })
        query: z.output<typeof latestCvQuerySchema>,
    ) {
        return this.cvs.latest(caller.userId, query.applicationId)
    }

    @Get('newest')
    @ApiOperation({
        summary: 'The newest CV version of each application named (`applicationIds`, comma-separated, at most 100)',
        description: 'What a list of applications shows; an application without a CV is absent.',
    })
    @ApiOkResponse({
        standardSchema: cvSummaryListSchema,
    })
    @ApiErrors(400, 401, 403)
    newest(
        @Caller() caller: AccessClaims,
        @Query({
            schema: newestCvsQuerySchema,
        })
        query: z.output<typeof newestCvsQuerySchema>,
    ) {
        return this.cvs.newest(caller.userId, query.applicationIds)
    }

    @Get(':id/preview.png')
    @Header('cache-control', 'private, max-age=86400')
    @ApiOperation({
        summary: 'Page 1 of a ready version as a PNG about 1200 px wide, made once and kept',
    })
    @ApiProduces('image/png')
    @ApiOkResponse({
        description: 'The PNG',
    })
    @ApiErrors(401, 403, 404)
    async preview(@Caller() caller: AccessClaims, @Param('id') id: string) {
        const png = await this.cvs.preview(caller.userId, id)
        return new StreamableFile(png, {
            type: 'image/png',
            length: png.length,
        })
    }

    @Get(':id/text')
    @Header('content-type', 'text/plain; charset=utf-8')
    @Header('cache-control', 'private, no-store')
    @ApiOperation({
        summary: 'A ready version as plain text, in the order it prints: to compare versions and read on a phone',
    })
    @ApiProduces('text/plain')
    @ApiOkResponse({
        description: 'The text',
    })
    @ApiErrors(401, 403, 404)
    text(@Caller() caller: AccessClaims, @Param('id') id: string) {
        return this.cvs.text(caller.userId, id)
    }

    @Get(':id')
    @ApiOperation({
        summary: 'One CV version: its status, what it was made from, its file',
    })
    @ApiOkResponse({
        standardSchema: cvSchema,
    })
    @ApiErrors(401, 403, 404)
    get(@Caller() caller: AccessClaims, @Param('id') id: string) {
        return this.cvs.get(caller.userId, id)
    }

    @Get(':id/file')
    @Header('cache-control', 'private, no-store')
    @ApiOperation({
        summary: 'The PDF of a ready version, as a download',
    })
    @ApiProduces('application/pdf')
    @ApiOkResponse({
        description: 'The PDF',
    })
    @ApiErrors(401, 403, 404)
    async file(@Caller() caller: AccessClaims, @Param('id') id: string) {
        const file = await this.cvs.file(caller.userId, id)
        const content = await file.open()
        return new StreamableFile(content.body, {
            type: 'application/pdf',
            disposition: `attachment; filename="${file.fileName}"`,
            length: content.size,
        })
    }
}

/**
 * The public CV link, the only routes meant for the internet: the ingress of
 * `cv.<domain>` rewrites `/<path>` to `/api/v1/cv/<path>` and routes nothing
 * else of the API there. A link goes to employers, so it is never indexed or
 * cached. The canonical link is `<application id>/<file name>`; the id alone
 * or an old name (the title may change between versions) redirects, relative,
 * so the redirect holds both on `cv.<domain>` and inside the cluster.
 */
@Controller('cv')
export class PublicCvController {
    constructor(private readonly cvs: CvsService) {}

    /**
     * `cv.<domain>/`: answers 200 with nothing in it, so the smoke after a
     * deploy can see the version (`x-app-version`) on the only public host of
     * this service; `/health/*` is not reachable there.
     */
    @Get()
    @Header('cache-control', 'no-store')
    @Header('x-robots-tag', 'noindex, nofollow')
    @ApiOperation({
        summary: 'Public: an empty 200, the smoke check of `cv.<domain>`',
    })
    root() {
        return {}
    }

    @Get(':applicationId')
    @ApiOperation({
        summary: 'Public: redirects to the newest ready CV of the application under its file name',
    })
    @ApiErrors(404)
    async byId(@Param('applicationId') applicationId: string, @Res() res: Response) {
        const file = await this.cvs.publicFile(applicationId)
        res.set('cache-control', 'no-store')
            .set('x-robots-tag', 'noindex, nofollow')
            .redirect(302, `${encodeURIComponent(applicationId)}/${encodeURIComponent(file.fileName)}`)
    }

    @Get(':applicationId/:fileName')
    @Header('cache-control', 'private, no-store')
    @Header('x-robots-tag', 'noindex, nofollow')
    @ApiOperation({
        summary: 'Public: the newest ready CV of the application, inline',
    })
    @ApiProduces('application/pdf')
    @ApiOkResponse({
        description: 'The PDF',
    })
    @ApiErrors(404)
    async file(
        @Param('applicationId') applicationId: string,
        @Param('fileName') fileName: string,
        @Res({
            passthrough: true,
        })
        res: Response,
    ) {
        const file = await this.cvs.publicFile(applicationId)
        if (fileName !== file.fileName) {
            res.redirect(302, encodeURIComponent(file.fileName))
            return
        }
        const content = await file.open()
        return new StreamableFile(content.body, {
            type: 'application/pdf',
            disposition: `inline; filename="${file.fileName}"`,
            length: content.size,
        })
    }
}
