import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleInit } from '@nestjs/common'
import type { Counter } from '@prometheus-io/client'
import { type JobWithMetadata, PgBoss } from 'pg-boss'
import { AppError } from '../common/http/app-error.js'
import { PG_BOSS } from '../common/jobs/jobs.module.js'
import { Metrics } from '../common/metrics/metrics.js'
import { CV_FOR_APPLICATION_QUEUE, cvForApplicationPayloadSchema } from './cv-for-application.queue.js'
import { CvsService } from './cvs.service.js'

type Outcome = 'started' | 'exists' | 'no_match' | 'skipped'

/**
 * `generator.cv-for-application { userId, applicationId, vacancyId, matchId }`
 * (sent by the match job, `CV_ON_APPLICATION_MATCH`): the application's first
 * CV, as `POST /cvs` makes it with that match, unless the application has a
 * version already (`CvsService.requestFirst`). A 409 (no finished match) is
 * logged and the job finishes; anything else goes back to the queue.
 */
@Injectable()
export class CvForApplicationJob implements OnModuleInit, OnApplicationBootstrap {
    private readonly logger = new Logger(CvForApplicationJob.name)
    private readonly outcomes: Counter<'outcome'>

    constructor(
        @Inject(PG_BOSS) private readonly boss: PgBoss,
        private readonly cvs: CvsService,
        metrics: Metrics,
    ) {
        this.outcomes = metrics.counter({
            name: 'generator_cvs_for_application_total',
            help: 'First CVs started by a match: started, exists (the application has a CV), no_match, skipped.',
            labelNames: [
                'outcome',
            ],
        })
    }

    async onModuleInit() {
        await this.boss.createQueue(CV_FOR_APPLICATION_QUEUE, {
            retryLimit: 5,
            retryDelay: 5,
            retryBackoff: true,
            retryDelayMax: 60,
            expireInSeconds: 60,
        })
    }

    async onApplicationBootstrap() {
        await this.boss.work(
            CV_FOR_APPLICATION_QUEUE,
            {
                pollingIntervalSeconds: 1,
                includeMetadata: true,
            },
            async ([job]) => {
                if (!job) return
                this.outcomes.inc({
                    outcome: await this.run(job),
                })
            },
        )
    }

    async run(job: Pick<JobWithMetadata<unknown>, 'id' | 'data'>): Promise<Outcome> {
        const payload = cvForApplicationPayloadSchema.safeParse(job.data)
        if (!payload.success) return 'skipped'
        const { userId, ...input } = payload.data
        let row: Awaited<ReturnType<CvsService['requestFirst']>>
        try {
            row = await this.cvs.requestFirst(userId, input)
        } catch (error) {
            if (error instanceof AppError && error.code === 'CONFLICT') {
                this.logger.warn(
                    {
                        jobId: job.id,
                        applicationId: input.applicationId,
                        matchId: input.matchId,
                    },
                    'No CV for the application: its match is not a finished one',
                )
                return 'no_match'
            }
            throw error
        }
        if (!row) return 'exists'
        this.logger.log(
            {
                jobId: job.id,
                cvId: row.id,
                applicationId: row.applicationId,
                matchId: row.matchId,
            },
            'CV started for an application',
        )
        return 'started'
    }
}
