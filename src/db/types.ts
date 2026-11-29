import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type { TxOf } from '../common/database/database.js'
import type * as schema from './schema.js'

/** This service's Drizzle handle: `@Inject(DB) db: Db`. */
export type Db = NodePgDatabase<typeof schema>
export type Tx = TxOf<Db>

export type MatchRunRow = typeof schema.matchRuns.$inferSelect
export type NewMatchRun = typeof schema.matchRuns.$inferInsert

export type CvRow = typeof schema.cvs.$inferSelect
export type NewCv = typeof schema.cvs.$inferInsert
export type PackRow = typeof schema.packs.$inferSelect
export type NewPack = typeof schema.packs.$inferInsert
