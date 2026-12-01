import { Module, type OnModuleInit } from '@nestjs/common'
import { CatalogClient } from '../clients/catalog.client.js'
import { ParserClient } from '../clients/parser.client.js'
import { ProfileClient } from '../clients/profile.client.js'
import { HealthRegistry } from '../common/health/health.registry.js'
import { LlmGatewayClient } from '../llm/llm-gateway.client.js'
import { MatchesRepository } from '../match/matches.repository.js'
import { StorageModule } from '../storage/storage.module.js'
import { TailorTexClient } from '../tex/tailor-api-tex.client.js'
import { CvJob } from './cv.job.js'
import { CvForApplicationJob } from './cv-for-application.job.js'
import { CvsController, PublicCvController } from './cvs.controller.js'
import { CvsRepository } from './cvs.repository.js'
import { CvsService } from './cvs.service.js'

/** Tailored CVs: the API, the public link, the job with its model call, the first CV of a matched application, tailor-api-tex and the file storage. */
@Module({
    imports: [
        StorageModule,
    ],
    controllers: [
        CvsController,
        PublicCvController,
    ],
    providers: [
        CvsRepository,
        CvsService,
        CvJob,
        CvForApplicationJob,
        MatchesRepository,
        CatalogClient,
        ProfileClient,
        ParserClient,
        LlmGatewayClient,
        TailorTexClient,
    ],
})
export class CvModule implements OnModuleInit {
    constructor(
        private readonly health: HealthRegistry,
        private readonly tex: TailorTexClient,
    ) {}

    /** Readiness reports tailor-api-tex; not required: a CV waits for it in its job. */
    onModuleInit() {
        this.health.register('tex', () => this.tex.ping(), {
            required: false,
        })
    }
}
