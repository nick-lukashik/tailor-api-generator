import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common'
import type { ConfigType } from '@nestjs/config'
import { DB } from '../common/database/database.js'
import type { Envelope } from '../common/messaging/event.js'
import { processOnce } from '../common/messaging/inbox.js'
import { PermanentError, RabbitMq } from '../common/messaging/rabbitmq.js'
import { defineQueue } from '../common/messaging/topology.js'
import { matchConfig } from '../config/config.js'
import type { Db } from '../db/types.js'
import { applicationCreatedV1, TRACKER_PRODUCER } from './match.events.js'
import { MatchesService } from './matches.service.js'

/** This service's queue for the new applications of tailor-api-tracker. */
export const applicationCreatedQueue = defineQueue('tailor-api-generator.application-created', [
    {
        producer: TRACKER_PRODUCER,
        types: [
            applicationCreatedV1.type,
        ],
    },
])

/**
 * `tracker.application.created.v1` → a match of that person and vacancy, with
 * the inbox row and the job in one transaction. Off with
 * `MATCH_ON_APPLICATION_CREATED=false`: the event is then only recorded.
 */
@Injectable()
export class ApplicationCreatedConsumer implements OnApplicationBootstrap {
    private readonly logger = new Logger(ApplicationCreatedConsumer.name)

    constructor(
        @Inject(DB) private readonly db: Db,
        @Inject(matchConfig.KEY) private readonly config: ConfigType<typeof matchConfig>,
        private readonly matches: MatchesService,
        private readonly rabbit: RabbitMq,
    ) {}

    async onApplicationBootstrap() {
        await this.rabbit.subscribe(applicationCreatedQueue, async event => {
            await this.handle(event)
        })
    }

    async handle(envelope: Envelope): Promise<'processed' | 'duplicate'> {
        const parsed = applicationCreatedV1.schema.safeParse(envelope)
        if (!parsed.success) throw new PermanentError('invalid payload')
        const { payload } = parsed.data
        return processOnce(
            this.db,
            {
                consumer: applicationCreatedQueue.name,
                eventId: parsed.data.eventId,
                type: parsed.data.type,
            },
            async tx => {
                if (!this.config.onApplicationCreated) return
                const run = await this.matches.requestIn(
                    tx,
                    payload.userId,
                    {
                        vacancyId: payload.vacancyId,
                        applicationId: payload.applicationId,
                        force: false,
                    },
                    'application',
                )
                this.logger.log(
                    {
                        applicationId: payload.applicationId,
                        matchId: run.id,
                    },
                    'Match requested for a new application',
                )
            },
        )
    }
}
