# AGENTS.md

`tailor-api-generator`: the service of Tailor that matches a person's profile to a vacancy (step 1.3), makes the tailored CV of an application (step 1.4) and its pack: the apply-form answers and the texts (step 1.5). A match: one model call through the model gateway, then code checks (`src/match/evaluate.ts`), stored with its versions and announced with `generator.match.ready.v1`. Vacancies belong to tailor-api-catalog, profiles to tailor-api-profile, applications to tailor-api-tracker. The human-facing description is `README.md`.

## Commands

- `pnpm install`: dependencies (Node 26, pnpm 12; versions pinned exactly). `@nick-lukashik/auth` comes from GitHub Packages (`.npmrc` names the scope only; the token is user-level).
- `pnpm infra:up` / `pnpm infra:down` / `pnpm infra:reset`: Postgres 18 and RabbitMQ 4 from `compose.yaml`.
- `pnpm env:local`: `.env` from `.env.example`; `pnpm db:migrate`: build, migrations and the pg-boss schema; `pnpm dev`: build, `tsc --watch` and `node --watch`.
- `pnpm verify`: lint + typecheck + build + test. It must be green before you hand work over; report the command and its actual result.
- `pnpm test:unit` (no Docker), `pnpm test:int` (Postgres and RabbitMQ in Testcontainers, or the ones at `TEST_DATABASE_URL` and `TEST_RABBITMQ_URL`; tables are truncated and the consumer's queues purged). Tests only through `vitest run`, never watch.
- `pnpm db:generate --name <what_it_changes>`: an SQL migration from `src/db/schema.ts`; read the generated SQL.
- `pnpm messaging:replay-dlq <queue> [--limit N]`: dead letters back to their queue.
- `pnpm openapi:write`: writes `openapi.json` (the contract the gateway copies) from the code, with no database or broker; a unit test fails while the committed file differs (D-180). Run it after any change to a route or a schema of the API.
- `pnpm contracts:pull [profile|catalog|parser]`: the upstreams' OpenAPI snapshots in `contracts/<service>.openapi.json` and their types in `src/contracts/<service>.d.ts`, from `../tailor-api-<service>/openapi.json` or `$CONTRACT_<SERVICE>_URL`; commit both, never edit them.
- `pnpm format`: Biome with fixes.

## Structure

- `src/main.ts`: entry point; `src/app.module.ts`: module wiring; `src/app.setup.ts`: HTTP setup (shared with the tests).
- `src/config/`: the Zod env schema (`env.ts`) and the `registerAs` groups (`config.ts`). Nothing else reads `process.env`.
- `src/common/`: infrastructure without business logic, from `nest-example`: `http`, `database`, `health`, `metrics`, `logging`, `openapi`, `context`, `messaging`, `jobs` (pg-boss). `ids.ts`: UUID v7 made in code.
- `src/request-budget.ts`, `src/access/`: copied from `tailor-api-profile`.
- `src/db/`: Drizzle schema, types, `migrate.ts`; `drizzle/`: SQL migrations and `meta/` (generated).
- `src/contracts/upstream.ts`: the types this service uses of the profile (`CvInput`), the catalog (`VacancyCard`, the parser's `Vacancy`) and the parser (`SkillFamilies`), from the generated `src/contracts/*.d.ts`. No copy of another service's schemas (D-180); a client checks at run time only the fields its logic relies on. `src/vacancy/families.ts`: the families of technologies, pure.
- `src/clients/`: the internal routes of the catalog (the card), the profile (`/cv-input`: everything matching, the CV and the materials read) and the parser (the families of technologies, D-164).
- `src/llm/`: the gateway's jobs client, as in tailor-api-parser.
- `src/match/`: `match-format.ts` (the model's answer, the result), `match.prompt.ts`, `evaluate.ts` (the code checks, pure), `match.job.ts`, `matches.repository.ts`, `matches.service.ts`, `matches.controller.ts`, `matches.schemas.ts`, `application-created.consumer.ts`, `match.events.ts`.
- `src/cv/`: the tailored CV. Pure: `cv-plan.ts` (plan and content), `base-cv.ts` (the base CV with its fallbacks), `analysis.ts` (the match as the analysis, ranking, quotas), `title.ts`, `skills.ts`, `compose.ts`, `fitting.ts`, `tailored-cv.ts`, `substitutions.ts` (same-family technologies, D-164), `general-cv.ts`, `master-cv.ts`, `cv-file-name.ts` (ported from the old tailor-api); `cv.prompts.ts` and `cv-generation.schemas.ts` (the one model call); `cv.job.ts`, `cv-for-application.job.ts` (the first CV of a matched application, `CV_ON_APPLICATION_MATCH`) with its queue name and payload in `cv-for-application.queue.ts` (the match job sends it without importing the CV module), `cvs.repository.ts`, `cvs.service.ts`, `cvs.controller.ts` (with the public link), `cvs.schemas.ts`, `cv-inputs.ts`, `cv.events.ts`, `cv-preview.ts` (page 1 as a PNG with poppler's `pdftoppm`, in the image), `cv-text.ts`.
- `src/pack/`: the pack. Pure: `form.ts` (the apply form by code: contacts, facts, the answers bank), `pack-texts.ts` (finishing, the claim check's outcome), `pack.prompt.ts`, `pack-format.ts`, `letter-pdf.ts` (the cover letter as a PDF with pdf-lib and `assets/fonts`); `pack.job.ts`, `packs.repository.ts`, `packs.service.ts`, `packs.controller.ts`, `packs.schemas.ts`, `pack.events.ts`.
- `src/versions/stale.ts`: what is built by older rules (D-175), pure. `src/readiness/`: `POST /internal/applications/readiness` for the gateway.
- `src/tex/`: tailor-api-tex's client (build slots on this side, D-133) and a copy of its `CvDocument`. `src/storage/`: `FileStorage` with `S3Storage` (R2) and `LocalStorage`.
- `test/`: integration tests; `stand-ins.ts` (the internal routes, the gateway's jobs), `fixtures/match.ts` (invented data).

## Conventions

- Code style is Biome's (`biome.json`): 4 spaces, single quotes, no `;`, lines up to 120 characters, objects and arrays always expanded, operators at the start of a wrapped line, `type` over `interface`, `string[]`, kebab-case file names. Run `pnpm format` after edits.
- ESM: relative imports end in `.js`. Injectable classes are imported as values, not `import type` (DI reads `emitDecoratorMetadata`). Non-classes go through a `Symbol` token (`DB`, `PG_POOL`).
- Controllers are thin: the schema on the parameter (`@Body({ schema })`, `@Query({ schema })`), a service call. SQL lives only in `*.repository.ts`.
- The contract is described by Zod schemas in `<feature>.schemas.ts` with `.meta({ id })`; OpenAPI (`/openapi.json`) is built from them. Responses through `@ApiOkResponse({ standardSchema })`, errors through `@ApiErrors(...)`.
- Events: declared with `defineEvent` next to their feature, published only with `enqueueEvent(tx, event)` in the transaction of the change, then `relay.kick()`. A consumer's effect and its inbox row commit together (`processOnce`). An event carries ids and versions, or the document a consumer must store; anything else is asked over HTTP from its owner.
- Degradation: readiness requires Postgres only; RabbitMQ is degradable (the outbox keeps events while it is down).
- A match run is never changed once finished; a new profile or vacancy version is a new run. The model's answer is stored as it came (`answer`) next to what code made of it (`result`), so a code change re-runs without a model call (`reusedFrom`).
- A succeeded match of an application starts its first CV only with `CV_ON_APPLICATION_MATCH=true` (off by default), and only while the application has no version of any status; otherwise CVs are made on request (`POST /cvs`).
- A CV version is never changed once finished; a new one is version N+1 of the application. It starts from the person's base CV (`baseCv`); the case ranking, the counts and the fit are code; the model writes the title and the skill rows by the person's rules (`cvRules`, D-163), the bullets and the summary (`compositionAnswerSchema`), code grounds them, and a second call checks every bullet against its case (`bulletCheckSchema`, D-153). No rule of the person's lives in code: no title rule, no Domain row, no top-up to full pages. A change of the CV prompt or of that schema bumps `CV_PROMPT_VERSION`.
- A pack never guesses a fact: salary, notice, visas, work format and relocation come only from `applicationFacts`, else the answer stays empty for the person. The person's edits sit beside the made pack (`edits`), never over it. A change of the pack prompt or `packAnswerSchema` bumps `PACK_PROMPT_VERSION`.
- The public CV route (`PublicCvController`) is the only route without a role; it serves only the newest ready file of an application id and nothing else.
- Every change of the prompt or of `modelMatchSchema` bumps `MATCH_PROMPT_VERSION`; a change of what code makes of an answer bumps `MATCH_FORMAT_VERSION`.
- The model never sees the person's name, contacts or letters; prompts, answers and the gateway key are never logged.
- The rules of the groups are the owner's (sheet «Режим и правила»); code applies them, the model's own group is kept beside.
- Migrations: compatible with the code that is running (add → switch → remove, over separate releases), forward only, no long-locking DDL mixed into a feature migration, backfills as batched jobs ("Migrations" in `README.md`).
- A new environment variable: `src/config/env.ts` → a group in `src/config/config.ts` → `.env.example`. Secrets have no `.default()`.
- Logs: pino JSON, only `Logger` from `@nestjs/common`; the object first, a constant message. Secrets, tokens and personal data are never logged.
- English everywhere: code, comments (short and rare) and docs.
- No secrets, real IPs or e-mail addresses in files (examples use `example.com`).

## Library rules

Short rules for each library, checked against the installed versions. Read the relevant file before changing code in that area.

- `.claude/rules/nestjs.md`: NestJS 12, @nestjs/config, terminus, swagger (NestJS llms.txt).
- `.claude/rules/rabbitmq.md` and `.claude/rules/pg-boss.md`: the capabilities copied from nest-example (amqplib, pg-boss 12).
- `.claude/rules/zod.md`: Zod 4 (Zod llms.txt).
- `.claude/rules/drizzle.md`: Drizzle ORM 0.45 and drizzle-kit 0.31 (Drizzle llms.txt).
- `.claude/rules/pino.md`: pino 10 and nestjs-pino 5 (docs summary).
- `.claude/rules/prometheus.md`: @prometheus-io/client (docs summary).
- `.claude/rules/vitest.md`: Vitest 5 (Vitest llms.txt and its guide for AI agents).
- `.claude/rules/testcontainers.md`: Testcontainers for Node 12 (docs summary).
- `.claude/rules/biome.md`: Biome 2 (docs summary).
