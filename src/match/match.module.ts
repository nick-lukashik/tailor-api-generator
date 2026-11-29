import { Module, type OnModuleInit } from '@nestjs/common'
import { CatalogClient } from '../clients/catalog.client.js'
import { ParserClient } from '../clients/parser.client.js'
import { ProfileClient } from '../clients/profile.client.js'
import { HealthRegistry } from '../common/health/health.registry.js'
import { LlmGatewayClient } from '../llm/llm-gateway.client.js'
import { ApplicationCreatedConsumer } from './application-created.consumer.js'
import { MatchJob } from './match.job.js'
import { MatchesController } from './matches.controller.js'
import { MatchesRepository } from './matches.repository.js'
import { MatchesService } from './matches.service.js'

/** Matching: the API, the job with its model call, the consumer of new applications. */
@Module({
    controllers: [
        MatchesController,
    ],
    providers: [
        MatchesRepository,
        MatchesService,
        MatchJob,
        ApplicationCreatedConsumer,
        CatalogClient,
        ProfileClient,
        ParserClient,
        LlmGatewayClient,
    ],
})
export class MatchModule implements OnModuleInit {
    constructor(
        private readonly health: HealthRegistry,
        private readonly catalog: CatalogClient,
        private readonly profiles: ProfileClient,
    ) {}

    /** Readiness reports the catalog and the profile; neither is required: a match waits for them in its job. */
    onModuleInit() {
        this.health.register('catalog', () => this.catalog.ping(), {
            required: false,
        })
        this.health.register('profile', () => this.profiles.ping(), {
            required: false,
        })
    }
}
