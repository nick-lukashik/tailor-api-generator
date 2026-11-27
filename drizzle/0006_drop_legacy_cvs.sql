-- D-166: the old CV links are not carried over, so legacy_cvs and its import go. The service has never run in
-- production, so the table is dropped in one step (nothing reads it since this release, nothing ever wrote it).
DROP TABLE "legacy_cvs";
