# tailor-api-generator

A service of Tailor (a CV per vacancy) that makes the CV and, later, the letter of a vacancy. Step 1.3 is **the match** of a person's current profile and a vacancy of the base. For each requirement of the vacancy it says which cases close it (case ids and why), which only partly, and which not at all; then missing skills, whether the base CV covers every must requirement (the sheet's «Базовое CV ✓»), red flags, and a group A/B/C/D by the owner's triage rules. One model call through the platform's model gateway, then code checks. Every match is stored with its versions (prompt, format, model, profile, vacancy) and announced with `generator.match.ready.v1`. Step 1.4 is **the tailored CV** of an application: the match, the vacancy and the current profile, one model call for the bullets and the summary, everything else by code, fitted to the profile's pages in tailor-tex, stored as a file and served by a public link ("How a CV is made").

Built from [`nest-starter`](https://github.com/nick-lukashik/nest-starter) (`.template-version`) with RabbitMQ (outbox, inbox, consumer) and pg-boss (the match job) from [`nest-example`](https://github.com/nick-lukashik/nest-example).

## Getting started

```sh
pnpm install
pnpm infra:up        # Postgres :5432 and RabbitMQ :5672 (app/app)
pnpm env:local       # .env from .env.example: port 4006
pnpm db:migrate
pnpm dev
pnpm verify          # lint + typecheck + build + test (Docker, or TEST_DATABASE_URL and TEST_RABBITMQ_URL)
```

## Environment

| Variable                                                                                                | Default                                                       | What                                                                                                     |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`, `RABBITMQ_URL`                                                                          | none (secrets)                                                | this service's Postgres (also pg-boss's schema `pgboss`), the platform's RabbitMQ                        |
| `ACCESS_MODE`, `ID_JWKS_URL`, `TOKEN_ISSUER`, `TOKEN_AUDIENCE`                                          | `token`, the platform's                                       | as in tailor-api-profile                                                                                 |
| `CATALOG_URL`, `CATALOG_TOKEN`                                                                          | the cluster URL; required                                     | tailor-api-catalog and its `INTERNAL_API_TOKEN`: the vacancy                                             |
| `PROFILE_URL`, `PROFILE_TOKEN`                                                                          | the cluster URL; required                                     | tailor-api-profile and its `INTERNAL_API_TOKEN`: the profile and its base CV                             |
| `PARSER_URL`, `PARSER_TOKEN`                                                                            | `http://tailor-api-parser.prod.svc`, none (secret)            | the families of technologies (D-164), with the `INTERNAL_API_TOKEN` of tailor-api-parser                 |
| `LLM_GATEWAY_URL`, `LLM_GATEWAY_KEY`                                                                    | `http://llm-gateway.prod.svc`; required                       | the model gateway and this service's client key                                                          |
| `LLM_MATCH_MODEL`, `LLM_MATCH_EFFORT`                                                                   | `claude-sonnet-5-5`, `medium`                                 | the model of a match and its effort                                                                      |
| `LLM_CV_MODEL`, `LLM_CV_EFFORT`                                                                         | `claude-sonnet-5-5`, `low`                                    | the model that writes a CV's bullets and summary                                                         |
| `TEX_URL`, `TEX_TOKEN`, `TEX_CONCURRENCY`                                                               | `http://tailor-tex.prod.svc`; required; `2`                   | tailor-tex and its `INTERNAL_API_TOKEN`; builds this pod sends at once (tailor-tex has 2 slots, D-133)   |
| `STORAGE_DRIVER`, `STORAGE_DIR`                                                                         | `s3`, `./var/files`                                           | where CV files live: R2 (`s3`) or a folder (`local`, stands and tests only, refused in production)       |
| `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_PREFIX`                     | none (secrets, required for `s3`), `nl-files-prod`, `tailor/` | R2's S3 API, as the old tailor-api had it                                                                |
| `CV_PUBLIC_URL`                                                                                         | `https://cv.nick-lukashik.com`                                | the base of public CV links                                                                              |
| `MATCH_ON_APPLICATION_CREATED`                                                                          | `true`                                                        | match every new application of the tracker at once (one model call each); `false` records the event only |
| `NODE_ENV`, `PORT`, `LOG_LEVEL`, `APP_VERSION`, `METRICS_PORT`, `TRUST_PROXY_HOPS`, `SHUTDOWN_DELAY_MS` | as in nest-starter                                            | `PORT` 4006 locally                                                                                      |

## How a match is made

1. `POST /api/v1/matches { vacancyId, applicationId?, force? }` or `tracker.application.created.v1` makes a run (`queued`) and its job `generator.match`, in one transaction; a run of the same person and vacancy under way is returned instead of a second one.
2. The job asks the catalog for the vacancy (`GET /api/v1/internal/vacancies/:id`), the profile for the CV input (`GET /api/v1/internal/profiles/:userId/cv-input`: the sections, the base CV resolved with its cases, the CV rules; one read, one version), and the parser for the families of technologies (D-164).
3. A finished match of the same profile version, vacancy version, prompt and model gives its answer (`reusedFrom`), unless `force`. Otherwise one call: `POST /api/v1/jobs` of the gateway with the JSON Schema of `modelMatchSchema` (`metadata.purpose: vacancy-match`), polled as the parser does (9 min per run, 5 retries). The model sees the vacancy and the work cases, skills, languages and application facts; never the person's name, contacts or letters.
4. Code (`src/match/evaluate.ts`, pure):
    - every requirement must be answered, or the run fails with `llm_incomplete`;
    - case ids that do not exist are dropped, and `closed` without a case becomes `partial` (both listed in `corrections`);
    - score and fit come from the must requirements (`strong`: all closed; `partial`: at least half, a partial counts half; `weak`);
    - missing skills are required technologies that neither the profile's skills nor any case name (by a key with a few aliases and implied names); alternatives of one `oneOf` group are missing only when the profile has none of them (D-145);
    - the base CV covers the musts when each non-soft must is closed by a case the base CV prints, or the base CV names every technology it asks for (one of each group), and the base CV names every required technology (D-146); the model cites every case that closes a requirement;
    - red flags: onsite or hybrid work for a remote-only person without relocation, and pay below the minimum, are found by code, and an unstated work mode is a `check`; the model adds its own (`check` when the posting is only unclear, D-147);
    - the group: D for a red flag that rules the posting out (`office`, `salary`, `profession`, `location`), C for a Python primary technology, A when the base CV covers the musts and there are no red flags but `check`, else B. The model's own group stays next to it.
5. The result and `generator.match.ready.v1` commit together.

## Built by older rules (D-175)

Every match, CV and materials pack records what it was built with: its prompt (and, for a match, format) version, the vacancy's version and the prompt and format of that version's parse (`versions.vacancyParse`). Its `stale` is true when any of them is older than current (the parser's current versions come from its `GET /api/v1/internal/versions`, kept a minute). Nothing rebuilds by itself: the create routes (`POST /matches` with `force: true`, `POST /cvs`, `POST /packs`) always build anew with the current rules.

`POST /api/v1/internal/applications/readiness` (service token, `INTERNAL_API_TOKEN`, for tailor-api-gateway) takes `{ userId, applicationIds }` (up to 200) and answers per application the state of its newest match, CV, form answers and letters (`ready`, `running`, `none`, `failed`) and `stale: { vacancy, match, cv, materials }`. `stale.vacancy` is the catalog's card: its parse is stale, or a newer version exists than the one a part was built from; while the catalog does not answer, the parts' own versions decide.

## How a CV is made

1. `POST /api/v1/cvs { applicationId, vacancyId, matchId? }` makes version N+1 of the application's CV (`queued`) and its job `generator.cv`, in one transaction; a version under way is returned instead of a second one. It follows the newest succeeded match of the vacancy (or the one named): 409 `reason: match_missing` without one.
2. The job reads the match (this service), the vacancy (the catalog's card) and the person's current CV input (`/cv-input` of the profile).
3. Code plans the CV (`src/cv/cv-plan.ts`, pure), and the plan is stored as `inputs`:
    - it starts from the base CV the person built (`baseCv`, D-162; `base-cv.ts`): its title, stack line, summary, skill rows and the cases per employment; each part falls back to the profile while the person has not built it;
    - requirements are the vacancy's, and the cases closing each are the match's: every case it cites (D-146), a `partial` one at half weight (`analysisFromMatch`);
    - every employment, skill row and summary paragraph is in every CV (D-161); `aiRequirements` is only a filter of the catalog, and `aiRole` (the parser's or the title's) only shifts the ranking;
    - per employment, the cases are ranked (category fit, the match, the main stack); the base CV's cases are the suggestion; the bullets are counted by the profile's quota, else by the base CV's pick (`analysis.ts`, ported from the old service); with `cvRules.fillPages` up to 6 cases more are written to fill the last page;
    - the vacancy's skills (`skills.ts`): every one once (D-118, D-135, D-136), in the posting's spelling (D-140; the canonical name when the posting's is not English); of a `oneOf` group only the alternative the profile has, else the posting's first (D-153).
4. One model call through the gateway's jobs (`cv-compose`, `compositionAnswerSchema`): the title and the skill rows by the person's rules (`cvRules.title`, `cvRules.skillRows`, D-163), per employment exactly its count of cases (plus its `fill`), each rewritten in three lengths, and the summary paragraphs adapted. The system prompt holds only the factual rules and the shape; the person's rules (`cvRules.prompt`, the title and row rules, `settings.promptAdditions.cv`) come last and take precedence. The model sees the vacancy in the single format with the posting's own words per requirement, the base CV, the ranked candidates with what the match says each closes, and the summary; never the name, contacts or letters. A general vacancy (a talent pool) makes no call: the base CV as is. Code grounds the answer: a title that cannot be printed (not plain English, over 60 characters) gives the base title; a row item the person does not have and the vacancy does not name goes, and every vacancy skill the rows miss is added (`composeSkills`); a bullet that breaks a fact rule (a figure not in its case) falls back to the case's own text.
   4a. Same-family technologies (D-164, D-173, `substitutions.ts`): tailor-api-parser's families (`GET /api/v1/internal/skill-families`, kept 5 minutes) pair a technology the person has with the vacancy's of the same family the person lacks (RabbitMQ → Kafka, React → Vue). The model is told the pairs per case and for the rows; after it (and after the bullet check, which is told the pairs are supported) code checks each paired bullet and writes the vacancy's term where the sibling is still named (`report.substitutions`: `model`, `code` or `absent`); the skill rows, the stack line and the summary get the vacancy's term by code. In matching the same families count: a required technology the person has a sibling of is not missing, the base CV names it, and a requirement the model left missing whose technologies the cases show by family becomes partial.
5. The bullet check (D-153, `bullet-check.ts`): a second call (`cv-check`, `bulletCheckSchema`) reads every bullet against its case (figures, technologies, scope, results). A flagged bullet takes the check's rewrite, which a third call checks once more; flagged again (or no rewrite), it prints the case's own text. The rounds, what was flagged and the answers are stored in `report.check`.
6. The fit (`fitting.ts`, the old loop): build, measure in tailor-tex (`/cv/measure`), shorten in order (the cases written only to fill the page, compact summary, compact and minimal bullets, skill items below the vacancy's, then whole bullets within the minimum) until it has at most `settings.maxPages` pages and no line runs into the margin; at most 12 builds. Then the PDF (`/cv/render`); `report.fit` keeps the builds, the fill cases offered and dropped, and the last page's fill. Nothing tops the pages up beyond what the person's rule asks for (D-163).
7. tailor-tex has 2 build slots and refuses a third with 429 (D-133): the queue is on this side. `TailorTexClient` lets `TEX_CONCURRENCY` builds out of the process at once, the rest wait in order; a 429 (another caller's builds) is waited out with a growing delay (`Retry-After` honoured), 6 times, then the job retries.
8. The PDF goes to storage at `<R2_PREFIX>cv/<application id>/<cv id>.pdf` (`FileStorage`: `S3Storage` for R2, `LocalStorage` for a folder), and the version (`ready`, its document, file, pages, builds) and `generator.cv.ready.v1` commit together. A failure for good is `failed` with its code and `generator.cv.failed.v1`. A repeated run continues where the last stopped: the gateway job and the model's answer are on the row.
9. Every version stays: its match, profile and vacancy versions, prompt version, model, the plan, the model's answer and the document.

The public link `CV_PUBLIC_URL/<application id>/<file name>` serves the newest ready version of the application (no role needed: it goes to employers). It is served here, by `PublicCvController`, not by the gateway: the file and the storage keys are this service's, so the gateway would only proxy the bytes and open an unauthenticated route on the web's entry. The ingress of `cv.<domain>` rewrites `/<path>` to `/api/v1/cv/<path>` and routes nothing else of this service there; the id alone or an old name redirects (302, relative), and the answer is `noindex` and never cached.

## How a pack is made

The pack of an application (step 1.5): the answers to the vacancy's apply form and the texts, all on one screen.

1. `POST /api/v1/packs { applicationId, vacancyId }` makes version N+1 (`queued`) and its job `generator.pack`; one under way is returned instead.
2. The job reads the vacancy with its apply form (the catalog's card, `applyForm`), the person's current profile, the newest succeeded match and the newest ready CV of the application (its public link goes into the texts; without a CV the link lines are left out).
3. The form by code (`src/pack/form.ts`): contacts and links from `person` (`profile`); salary, notice, sponsorship, work authorization by country, relocation, start date, work format and the EEO questions (always declined) from `applicationFacts` (`facts`); a fact the profile does not have stays empty (`missing`): the person fills it, nothing is guessed; an open question of a kind code knows (`motivation.company`, `motivation.role`, `about.self`, `source`, `experience.proud`) takes the person's kept answer of that kind and language (`bank`); an upload is `file`.
4. One model call (`pack-write`, `packAnswerSchema`): the cover letter, the e-mail (subject and body), the Telegram and LinkedIn messages, and the questions left. The messages follow the owner's outreach style by default (short, the posting's language, one line on who he is, two or three matching things with figures from the CV, the CV link, one concrete question about the next step, no "excited", no emojis); the person's voice rules and `promptAdditions.letters` come last and take precedence. The model sees the vacancy, the CV as printed, the summary and story, the facts, the voice and the answers bank, never the name or contacts: `{name}`, `{signature}` and `{cvUrl}` are written in by code.
5. The claim check (`pack-check`, as D-153 for the CV): every text and generated answer against the CV and the profile; a flagged one takes its rewrite, which a third call checks once more; flagged again, a text keeps the rewrite with a warning in `content.warnings`, an answer is emptied for the person.
6. Code finishes the texts (`pack-texts.ts`): no long dash, the name, signature and link written in, the link never cut, Telegram at most 600 characters besides the link, LinkedIn 300. The version (`content`) and `generator.pack.ready.v1` commit together; failures are `failed` with `generator.pack.failed.v1`.
7. `PATCH /api/v1/packs/:id { kind, key?, text }` keeps the person's own text beside the made one (`edits`; an empty text goes back); the read marks it `edited`. Keeping an edited answer in the answers bank goes through tailor-api-gateway to tailor-api-profile (`POST /profile/answers`).

## API

Every route needs the `tailor` role. The web reaches them through `tailor-api-gateway` (`/api/v1/pool/{id}`, `/api/v1/pool/{id}/match`).

| Method and path                                                                                                       | Response                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/matches` `{ vacancyId, applicationId?, force? }`                                                        | 202 the run                                                                                                                                                                                                            |
| `GET /api/v1/matches?vacancyId=&applicationId=&status=&limit=`                                                        | the caller's runs, newest first                                                                                                                                                                                        |
| `GET /api/v1/matches/latest?vacancyId=`                                                                               | the newest run that succeeded; 404 when none                                                                                                                                                                           |
| `GET /api/v1/matches/:id`                                                                                             | one run with its result: per requirement coverage, cases, why and whether the base CV prints them; counts, score, fit, missing skills, the base CV, red flags, group and rule, the model's group, summary, corrections |
| `POST /api/v1/cvs` `{ applicationId, vacancyId, matchId? }`                                                           | 202 the version; 409 without a finished match                                                                                                                                                                          |
| `GET /api/v1/cvs?applicationId=&vacancyId=&status=&limit=`                                                            | the caller's versions, newest first                                                                                                                                                                                    |
| `GET /api/v1/cvs/latest?applicationId=`                                                                               | the newest ready version; 404 when none                                                                                                                                                                                |
| `GET /api/v1/cvs/:id`                                                                                                 | one version: status, failure code, versions, title, AI parts, inputs, report (bullet check, fit), pages, file with its public link                                                                                     |
| `GET /api/v1/cvs/newest?applicationIds=`                                                                              | the newest version (any status) of each application named, at most 100: id, version, status, pages, title, times; for lists                                                                                            |
| `GET /api/v1/cvs/:id/preview.png`                                                                                     | page 1 of a ready version as a PNG about 1200 px wide, made once with poppler's `pdftoppm` (`PDFTOPPM_PATH`, in the image) and kept next to the PDF (D-154)                                                            |
| `GET /api/v1/cvs/:id/text`                                                                                            | a ready version as plain text in print order, to compare versions and read on a phone                                                                                                                                  |
| `GET /api/v1/cvs/:id/file`                                                                                            | the PDF as a download                                                                                                                                                                                                  |
| `GET /api/v1/cv/:applicationId[/:fileName]`                                                                           | public, no role: the newest ready CV inline, or a redirect to its name                                                                                                                                                 |
| `POST /api/v1/packs` `{ applicationId, vacancyId }`                                                                   | 202 the pack version                                                                                                                                                                                                   |
| `GET /api/v1/packs?applicationId=&status=&limit=`, `GET /api/v1/packs/latest?applicationId=`, `GET /api/v1/packs/:id` | packs with the person's edits in: texts, form answers with their source, warnings, the check                                                                                                                           |
| `GET /api/v1/packs/:id/cover-letter.pdf`                                                                              | the cover letter as it stands (edited, else as made) as a one-page PDF for an upload field: laid out here with pdf-lib and IBM Plex Sans (OFL, `assets/fonts`), since tailor-tex builds only CV documents (D-154)      |
| `PATCH /api/v1/packs/:id` `{ kind, key?, text }`                                                                      | the person's own text or answer; an empty text goes back to the made one                                                                                                                                               |
| `GET /api/v1/me`, `GET /health/live`, `GET /health/ready`                                                             | ready: 503 without Postgres; RabbitMQ, the catalog, the profile and tailor-tex reported, not required                                                                                                                  |

## Events

| Type                             | Direction                                                   | Payload                                                                                                                                                    |
| -------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tracker.application.created.v1` | consumed (queue `tailor-api-generator.application-created`) | the tracker's: application, person, vacancy                                                                                                                |
| `generator.match.ready.v1`       | published (exchange `tailor-generator.events`)              | `{ matchId, userId, vacancyId, vacancyVersion, applicationId, profileVersion, group, fit, score, baseCvCoversMusts, missingSkills, redFlags, finishedAt }` |
| `generator.cv.ready.v1`          | published                                                   | `{ cvId, userId, applicationId, vacancyId, version, matchId, profileVersion, vacancyVersion, title, fileName, pages, finishedAt }`                         |
| `generator.cv.failed.v1`         | published                                                   | `{ cvId, userId, applicationId, vacancyId, version, failureCode, finishedAt }`                                                                             |

## Database

| Table             | What                                                                                                                                                                                                                                                                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `match_runs`      | one run, never rewritten once finished: person, vacancy, application, status, failure code, versions (prompt, format, model, effort, profile, vacancy), the gateway's job id, the model's answer as it came, the result code made of it, group, fit, score, base-CV coverage, `reused_from`, origin, tokens, times                                      |
| `cvs`             | one CV version per application (1, 2, …), never rewritten once finished: person, application, vacancy, status, failure code, the match, versions (prompt, model, effort, profile, vacancy), the gateway's job id, the plan (`inputs`), the model's answer, the document, title, AI parts, file key, name and size, pages, builds, origin, tokens, times |
| `packs`           | one pack version per application: status, the match and CV it used, versions, the gateway's jobs, the language, the model's answer, the claim check, the content as made, the person's edits beside                                                                                                                                                     |
| `outbox`, `inbox` | the platform's event tables                                                                                                                                                                                                                                                                                                                             |

## Time budgets

A dependency that hangs fails the request fast instead of filling the pool (service contract, "Time budgets"):

| Budget                               | Value                      | Where                                                                                                     | When exceeded                                                                                           |
| ------------------------------------ | -------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Whole request                        | 10 s                       | `RequestTimeoutInterceptor` via `RouteBudgetInterceptor` (`src/request-budget.ts`)                        | 504 `TIMEOUT`; `http_server_request_timeouts_total`                                                     |
| SQL statement                        | 5 s                        | `statement_timeout`, a startup parameter of every pool connection (`DATABASE_TIMEOUTS`)                   | 503 `UNAVAILABLE`                                                                                       |
| Waiting for a lock                   | 2 s                        | `lock_timeout` (row and table locks, e.g. a migration's `ALTER TABLE`)                                    | 503 `UNAVAILABLE`                                                                                       |
| Transaction idle without a statement | 10 s                       | `idle_in_transaction_session_timeout`: the server ends a leaked transaction                               | the connection is closed and replaced                                                                   |
| Waiting for a pool connection        | 2 s                        | `connectionTimeoutMillis`; the pool is bounded by `DATABASE_POOL_MAX` (10)                                | 503 `UNAVAILABLE` ("Database is busy")                                                                  |
| Request body                         | 1 MiB                      | the JSON and urlencoded body parsers (`BODY_LIMIT` in `src/app.setup.ts`), also chunked                   | 413 `PAYLOAD_TOO_LARGE`                                                                                 |
| A tailor-tex build (measure, render) | 60 s                       | `TEX_RENDER_TIMEOUT_MS`; tailor-tex's own 45 s per build answers first                                    | `tex_timeout`, the job retries                                                                          |
| A file read / write                  | 8 s / 15 s                 | `STORAGE_READ_TIMEOUT_MS`, `STORAGE_WRITE_TIMEOUT_MS` (R2)                                                | 503 `UNAVAILABLE` on a download; the job retries a write                                                |
| A CV job run                         | 25 min                     | `expireInSeconds` of `generator.cv`: 9 min for the model, the fit's builds waiting for a slot, the upload | pg-boss retries it (5 times); the run continues from the stored gateway job or answer                   |
| Migration waiting for a lock         | 1 s per run, up to 10 runs | `lock_timeout` of the migration connection (`MIGRATION_LOCKS` in `src/common/database/database.ts`)       | the run is rolled back and repeated after 1–10 s; after about 1 min the Job fails and the rollout stops |

503s from Postgres are logged with the reason only (never the SQL) and counted in `http_server_database_failures_total{reason}`; `db_pool_connections{state=total|idle|waiting}` shows the pool. Postgres also has a 6 s client reply deadline: a connection whose server never replies is closed and removed from the pool.

## Migrations

`node dist/db/migrate.js` runs in the migrate Job before the new pods, while the old pods keep serving. So:

- **Compatible with the running code.** The old version runs during the Job, during the rollout and after a rollback. Add first (a column, a table, an index), switch the code in the next release, remove the old in the release after that. Never rename or drop in the same release that stops using it.
- **Forward only.** There are no down migrations; a rollback in gitops brings back the old image, which works with the new schema because of the rule above.
- **Short locks.** A DDL statement waiting for a lock holds up every later query on that table. The migration connection waits at most 1 s, below the app's 2 s, so the app's queries get through; the run (one transaction for every pending migration) is then rolled back and repeated, up to 10 times (`MIGRATION_LOCKS`, each retry logged). Once a statement holds its lock, it holds it until the end: a rewrite of a big table or an index on it is planned on its own, not mixed into a feature migration.
- **Data in batches.** Backfilling existing rows is a job, in batches, not an `UPDATE` of the whole table in the migration.

## Docker

```sh
# @nick-lukashik/auth needs the GitHub Packages token: the user-level ~/.npmrc as the secret `npmrc`
docker build --secret id=npmrc,src=$HOME/.npmrc --build-arg APP_VERSION=$(git rev-parse HEAD) -t tailor-api-generator .
docker run --rm --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
  --user 10001:10001 -p 4000:3000 -p 9464:9464 -e DATABASE_URL=... -e RABBITMQ_URL=... tailor-api-generator
```

Base `node:26.13.1-trixie-slim`, stages `deps` → `build` and `prod-deps` → `runtime`, `APP_VERSION` the only build arg, uid `10001`, read-only root filesystem with `/tmp` writable, `PORT` 3000 in the image, metrics on 9464, `node dist/main.js` as PID 1 with the 25 s shutdown deadline of `main.ts`; as in `nest-starter`.

## CI

`.github/workflows/ci.yml` calls the org reusable workflows from `nick-lukashik/.github` by the moving major tag `@v1`, never `@master`:

- job `ci`: `build.yml@v1.1.0` with `kind: api`, `services: postgres,rabbitmq` and `github-packages: true` (the token for `@nick-lukashik/auth`, passed to the image build as the secret `npmrc`). It exports the service containers as `TEST_DATABASE_URL` and `TEST_RABBITMQ_URL`, runs `pnpm verify` and builds the image with `APP_VERSION=<full SHA>`; on `master` it pushes the image to GHCR and outputs its digest. A change to docs only skips all of it. The required check is `ci / verify`.
- job `deploy`: on `master`, when an image was pushed: `deploy-pr.yml@v1` opens the gitops PR with the new digest. Secrets are passed explicitly, never `secrets: inherit`.

`test/global-setup.ts` uses `TEST_DATABASE_URL` and `TEST_RABBITMQ_URL` when both are set, else starts Postgres and RabbitMQ in Testcontainers. Plain `DATABASE_URL` and `RABBITMQ_URL` are never used, because the tests truncate tables and purge queues.

## Deploy

As every api of the platform ([service runtime contract](https://github.com/nick-lukashik/.github/blob/master/docs/service-contract.md), kind **api**): `apps/tailor-api-generator/prod` in gitops with `components/service`, `components/api` and internal at first, then `components/subdomain` with `cv.<domain>` (the switch of ROLLOUT-V1): its Middleware rewrites every path under `/api/v1/cv`, so only the CV files are public; `cv.<domain>/` is an empty 200 for the smoke (`nl-gitops/smoke-paths` and `health-path`); `TRUST_PROXY_HOPS=1` behind Traefik. Two pods (`maxReplicas: 2`, D-128).

- Image: `build.yml@v1.1.0` with `github-packages: true` (`@nick-lukashik/auth`), `ghcr.io/nick-lukashik/tailor-api-generator`, deployed by digest; the deploy PR updates the digest.
- Callers listed in its folder (NetworkPolicy): `tailor-api-gateway`. It calls `tailor-api-catalog`, `tailor-api-profile`, `tailor-tex`, `llm-gateway` and `id-api` (JWKS); R2 on public 443: each of those lists it.
- ConfigMap `tailor-api-generator-config`: `LOG_LEVEL`, `DATABASE_POOL_MAX=3` (pg-boss adds 4), the URLs (`CATALOG_URL`, `PROFILE_URL`, `LLM_GATEWAY_URL`, `TEX_URL`), `TEX_CONCURRENCY`, the models and efforts (`LLM_MATCH_*`, `LLM_CV_*`, `LLM_PACK_*`), `MATCH_ON_APPLICATION_CREATED`, `STORAGE_DRIVER=s3`, `R2_BUCKET=nl-files-prod`, `R2_PREFIX=tailor/`, `CV_PUBLIC_URL` (from the settings' domain). Everything else has its production value as the default; `ACCESS_MODE` stays `token`.
- SealedSecret `tailor-api-generator-secrets`: `DATABASE_URL`, `RABBITMQ_URL`, `INTERNAL_API_TOKEN` (the gateway's `GENERATOR_TOKEN` or what it names it), `CATALOG_TOKEN`, `PROFILE_TOKEN`, `PARSER_TOKEN`, `TEX_TOKEN`, `LLM_GATEWAY_KEY`, `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`. Sealed by the owner with `scripts/seal-tailor-v1.sh` of infra.
- Data: database and role `tailor_generator`; RabbitMQ user `tailor-api-generator`, exchange `tailor-generator.events`, queue `tailor-api-generator.application-created`; files in R2 `nl-files-prod` under `tailor/`. Memory 256/768 MiB (the PDFs and `pdftoppm`).
- Migrations: the Sync-hook Job `node dist/db/migrate.js` (wave 0) before the Deployment; the rules of a migration are in "Migrations".

Conventions for agents and people: `AGENTS.md`; library rules: `.claude/rules/`.
