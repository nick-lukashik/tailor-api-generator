import { Module } from '@nestjs/common'
import { CatalogClient } from '../clients/catalog.client.js'
import { ParserClient } from '../clients/parser.client.js'
import { ProfileClient } from '../clients/profile.client.js'
import { CvsRepository } from '../cv/cvs.repository.js'
import { LlmGatewayClient } from '../llm/llm-gateway.client.js'
import { MatchesRepository } from '../match/matches.repository.js'
import { PackJob } from './pack.job.js'
import { PacksController } from './packs.controller.js'
import { PacksRepository } from './packs.repository.js'
import { PacksService } from './packs.service.js'

/** Packs: the API and the job with its two model calls. */
@Module({
    controllers: [
        PacksController,
    ],
    providers: [
        PacksRepository,
        PacksService,
        PackJob,
        MatchesRepository,
        CvsRepository,
        CatalogClient,
        ProfileClient,
        ParserClient,
        LlmGatewayClient,
    ],
})
export class PackModule {}
