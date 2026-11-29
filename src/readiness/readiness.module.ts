import { Module } from '@nestjs/common'
import { CatalogClient } from '../clients/catalog.client.js'
import { ParserClient } from '../clients/parser.client.js'
import { CvsRepository } from '../cv/cvs.repository.js'
import { MatchesRepository } from '../match/matches.repository.js'
import { PacksRepository } from '../pack/packs.repository.js'
import { ReadinessController } from './readiness.controller.js'
import { ReadinessService } from './readiness.service.js'

/** The readiness of applications for the gateway (D-159, D-175). */
@Module({
    controllers: [
        ReadinessController,
    ],
    providers: [
        ReadinessService,
        MatchesRepository,
        CvsRepository,
        PacksRepository,
        CatalogClient,
        ParserClient,
    ],
})
export class ReadinessModule {}
