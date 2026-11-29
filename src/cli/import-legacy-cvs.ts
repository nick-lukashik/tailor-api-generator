import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import { defineEnv, postgresEnvSchema } from '../common/config/define-env.js'
import { legacyCvs } from '../db/schema.js'
import { parseLegacyCvs } from './legacy-cvs.js'

// The CV links of the old tailor-api, once (ROLLOUT-V1): a JSON array on stdin,
// `[{ applicationId, fileName, fileKey }]`, from its database. Reads only
// DATABASE_URL; a second run with the same rows changes nothing.
//   kubectl -n prod exec -i deploy/tailor-api-generator -- node dist/cli/import-legacy-cvs.js < legacy-cvs.json
const env = defineEnv(
    postgresEnvSchema.pick({
        DATABASE_URL: true,
    }),
)

const chunks: Buffer[] = []
for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
const parsed = parseLegacyCvs(Buffer.concat(chunks).toString('utf8'))
if (!parsed.ok) {
    console.error(
        JSON.stringify({
            level: 'error',
            msg: 'nothing imported',
            problems: parsed.problems.slice(0, 50),
        }),
    )
    process.exit(1)
}
const pool = new pg.Pool({
    connectionString: env().DATABASE_URL,
    max: 1,
})
try {
    const inserted = await drizzle({
        client: pool,
    })
        .insert(legacyCvs)
        .values(parsed.rows)
        .onConflictDoNothing()
        .returning({
            applicationId: legacyCvs.applicationId,
        })
    console.log(
        JSON.stringify({
            level: 'info',
            msg: 'legacy CV links imported',
            given: parsed.rows.length,
            inserted: inserted.length,
        }),
    )
} finally {
    await pool.end()
}
