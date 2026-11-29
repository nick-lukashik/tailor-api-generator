-- D-161: no AI split. The service has never run in production (Tailor V1 is not rolled out), so the column
-- goes in one step instead of add, switch, remove over releases.
ALTER TABLE "cvs" DROP COLUMN "with_ai_only";
