import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common'
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import { Internal } from '@nick-lukashik/auth/nest'
import { ApiErrors } from '../common/openapi/openapi.js'
import { type ReadinessQuery, readinessQuerySchema, readinessSchema } from './readiness.schemas.js'
import { ReadinessService } from './readiness.service.js'

/** For tailor-api-gateway, with the service token: what is built for a person's applications. */
@ApiTags('internal')
@Controller('internal/applications')
@Internal()
export class ReadinessController {
    constructor(private readonly readiness: ReadinessService) {}

    @Post('readiness')
    @HttpCode(HttpStatus.OK)
    @ApiOperation({
        summary: 'The readiness of up to 200 applications of a person: match, CV, answers, letters, and what is stale',
        description:
            'Stale means built by older rules (D-175): an older prompt or format, or a vacancy whose parse is stale or that has a newer version. Nothing is rebuilt by itself; the create routes build anew.',
    })
    @ApiOkResponse({
        standardSchema: readinessSchema,
    })
    @ApiErrors(400, 401)
    of(
        @Body({
            schema: readinessQuerySchema,
        })
        body: ReadinessQuery,
    ) {
        return this.readiness.of(body.userId, body.applicationIds)
    }
}
