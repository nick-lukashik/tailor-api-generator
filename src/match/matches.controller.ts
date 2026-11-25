import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common'
import { ApiAcceptedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import type { AccessClaims } from '@nick-lukashik/auth'
import { Caller } from '@nick-lukashik/auth/nest'
import { z } from 'zod'
import { TailorAccess } from '../access/access.guard.js'
import { notFound } from '../common/http/app-error.js'
import { ApiErrors } from '../common/openapi/openapi.js'
import {
    type MatchListQuery,
    matchListQuerySchema,
    matchListSchema,
    matchSchema,
    type RequestMatch,
    requestMatchSchema,
} from './matches.schemas.js'
import { MatchesService } from './matches.service.js'

const matchId = () =>
    new ParseUUIDPipe({
        exceptionFactory: () => notFound('Match'),
    })

const latestQuerySchema = z.object({
    vacancyId: z.uuid(),
})

/** How the caller's profile fits vacancies: matches asked for, listed and read. */
@ApiTags('matches')
@Controller('matches')
@TailorAccess()
export class MatchesController {
    constructor(private readonly matches: MatchesService) {}

    @Post()
    @HttpCode(HttpStatus.ACCEPTED)
    @ApiOperation({
        summary: 'Match the caller’s current profile to a vacancy',
        description:
            'One model call, unless a match of the same profile, vacancy, prompt and model exists (`force: true` makes a new call). A match of the same vacancy under way is returned instead of a second one.',
    })
    @ApiAcceptedResponse({
        standardSchema: matchSchema,
    })
    @ApiErrors(400, 401, 403)
    request(
        @Caller() caller: AccessClaims,
        @Body({
            schema: requestMatchSchema,
        })
        body: RequestMatch,
    ) {
        return this.matches.request(caller.userId, body)
    }

    @Get()
    @ApiOperation({
        summary: 'The caller’s matches, newest first',
    })
    @ApiOkResponse({
        standardSchema: matchListSchema,
    })
    @ApiErrors(400, 401, 403)
    list(
        @Caller() caller: AccessClaims,
        @Query({
            schema: matchListQuerySchema,
        })
        query: MatchListQuery,
    ) {
        return this.matches.list(caller.userId, query)
    }

    @Get('latest')
    @ApiOperation({
        summary: 'The newest match of a vacancy that succeeded; 404 when there is none',
    })
    @ApiOkResponse({
        standardSchema: matchSchema,
    })
    @ApiErrors(400, 401, 403, 404)
    latest(
        @Caller() caller: AccessClaims,
        @Query({
            schema: latestQuerySchema,
        })
        query: z.output<typeof latestQuerySchema>,
    ) {
        return this.matches.latest(caller.userId, query.vacancyId)
    }

    @Get(':id')
    @ApiOperation({
        summary:
            'One match: per requirement the cases that close it, missing skills, the base CV, red flags, the group',
    })
    @ApiOkResponse({
        standardSchema: matchSchema,
    })
    @ApiErrors(401, 403, 404)
    get(@Caller() caller: AccessClaims, @Param('id', matchId()) id: string) {
        return this.matches.get(caller.userId, id)
    }
}
