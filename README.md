# FlakeWatch

FlakeWatch is a full-stack workspace for reviewing repeated software test outcomes. It combines a React dashboard, an Express API, and a local SQLite database. Classification is deterministic and advisory: a label describes observed patterns and does not prove root cause.

## Architecture

```mermaid
flowchart LR
  Browser[React + TypeScript UI] -->|HTTP, signed session cookie| API[Express API]
  CI[GitHub Actions] -->|Project bearer token| API
  API --> Auth[Auth, validation, rate limits]
  Auth --> Rules[src/analysis.ts]
  Auth --> DB[(SQLite via node:sqlite)]
  DB --> Tables[Users, projects, runs, uploads, tokens, audit]
```

## Requirements and local setup

- Node.js 24 or newer (the current project was developed with Node 26)
- npm

```bash
npm ci
npm run dev
```

Open the Vite URL printed in the terminal. The API runs on port 3001 and Vite proxies `/api` requests to it. The database is created at `server/data/flakewatch.sqlite`; migrations run automatically. The directory is ignored by Git.

For production, copy `.env.example` to `.env` and set a private `SESSION_SECRET` with at least 32 characters. `npm start` serves the API and built frontend on port 3001. Do not commit `.env`.

The first registered account is the global admin. Later accounts are members. Create a project, then import CSV/JUnit results or create a project token for CI ingestion.

### Seed a demo project

```bash
npm run seed
```

This creates 12 tests across 10 builds and two environments, with stable, likely flaky, likely defect, and possible regression examples. If it creates the demo account, the command prints a random password once. Set `DEMO_EMAIL` and `DEMO_PASSWORD` in `.env` to choose demo credentials. Re-running the seed refreshes only that demo project’s observations.

### Docker

Copy `.env.example` to `.env`, set `SESSION_SECRET`, then:

```bash
docker compose up --build
```

Open `http://localhost:8080`. The `web` service is Nginx and proxies API requests to the `api` service. SQLite persists in the `flakewatch-data` named volume. Seed data with `docker compose exec api npm run seed`.

## Screenshots

<!-- Replace these placeholders with screenshots from the running app. -->

![Overview dashboard screenshot placeholder](docs/screenshots/overview.png)

![Test detail screenshot placeholder](docs/screenshots/test-detail.png)

## Pages

- **Login and Register:** cookie-based account sessions.
- **Projects:** create, open, and delete workspaces.
- **Overview:** summary metrics, label donut, failure rate by build, and top likely flaky tests.
- **Tests:** search, label/environment filters, sorting, and pagination.
- **Run data:** add, edit, delete, clear, and export raw observations.
- **Test detail:** run history, failure patterns, breakdowns, label reason, advice, and first failing build.
- **Import:** preview/validate CSV or JUnit XML before saving.
- **Reports:** download CSV or print the current view.
- **Settings:** thresholds, one-time project tokens, and project members.
- **Activity:** audit events and classification label history.
- **Rules:** explain labels and limitations.

## API

All project data routes require a signed-in user who belongs to the project. CI ingestion uses the project bearer token instead.

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/health` | API and database health |
| POST | `/api/auth/register` | Register; first user becomes admin |
| POST | `/api/auth/login` | Start signed httpOnly cookie session |
| POST | `/api/auth/logout` | Revoke current session |
| GET | `/api/auth/me` | Current user |
| GET, POST | `/api/projects` | List or create projects |
| GET, PATCH, DELETE | `/api/projects/:projectId` | Read, rename/update thresholds, or delete |
| GET | `/api/projects/:projectId/dashboard` | Summary, label counts, top likely flaky tests |
| GET | `/api/projects/:projectId/tests` | Search/filter/paginate test analyses |
| GET | `/api/projects/:projectId/tests/:testName` | Detail and label history |
| GET, POST, PATCH, DELETE | `/api/projects/:projectId/runs` | List, add, edit, or clear project observations |
| GET | `/api/projects/:projectId/trends` | Failure rate grouped by build and day |
| GET | `/api/projects/:projectId/report.csv` | Download analysis CSV |
| GET | `/api/projects/:projectId/activity` | Audit and label history |
| GET, POST, DELETE | `/api/projects/:projectId/members` | Manage project membership |
| GET, POST, DELETE | `/api/projects/:projectId/tokens` | Create one-time token, list metadata, revoke |
| POST | `/api/projects/:projectId/imports` | Authenticated CSV/JUnit UI import |
| POST | `/api/projects/:projectId/ingest` | Token-authenticated, idempotent CI upload |

The CI request sends the file as its body with `Content-Type: text/csv` or `application/xml`, `X-File-Name`, and `Authorization: Bearer <project-token>`. Requests are limited to 2 MB and 20,000 parsed observations.

## Import and export format

Run CSV columns stay unchanged: `testName,status,failureMessage,environment,build,timestamp`. `testName` and `status` are required; status is `passed` or `failed`. JUnit XML supports `testsuite` and `testsuites`. Duplicate observations are skipped using test name, build, timestamp, and environment.

## Analysis rules

Defaults are three minimum observations and a two-run regression streak. Project thresholds can be changed in Settings. The rules are implemented in `src/analysis.ts`:

- **Insufficient evidence:** fewer than the configured minimum observations, or all failures without a repeated signature.
- **Stable:** enough observations with no failures.
- **Possible regression:** at least five timestamped observations, exactly one pass-to-fail change, and a final failure streak at or above the project threshold.
- **Likely flaky:** enough observations with both passes and failures after the regression rule is checked.
- **Likely defect:** enough observations, all failed, with a repeated normalized failure-message signature.

Failure signatures use the first non-empty message line, normalized for case and whitespace. Sample-size wording describes counts only. A high failure rate, repeated log, or regression pattern is a clue for investigation, not a calibrated probability or causal finding.

## CI upload example

See [`examples/upload-test-results.yml`](examples/upload-test-results.yml). It calls `scripts/upload-junit.mjs` and reads the project token from the `FLAKEWATCH_TOKEN` GitHub Actions secret. Store the project ID and service URL as repository variables.

```bash
npm test
npm run build
```

## Run tests many times (runner)

```bash
npm run demo:run          # runs demo-project 15 times -> demo-runs.xml
```

Then open the app and use **Import runs** with `demo-runs.xml`. To analyze your own vitest project:
`node scripts/run-tests.mjs <projectDir> <runs> <output.xml>`.

`demo-project/` has stable tests, one real defect and three deliberately flaky tests (randomness, timing, network).

## Suspected cause

For tests with failures, `src/causes.ts` looks at the failure messages (timeout, connection refused, race/deadlock,
out of memory or disk, random/seed) and at the environment distribution, and shows a suspected cause.
This is a hint for debugging, not proof. Failure signatures also ignore numbers, so "expected 9 to be less than 7"
and "expected 4 to be less than 7" count as the same error.

## npm scripts

| Script | Purpose |
|---|---|
| `npm run dev` | Run the API and Vite together |
| `npm start` | Run the API and serve the built frontend |
| `npm run build` | Type-check frontend and server, then build Vite |
| `npm test` | Run Vitest and Supertest tests |
| `npm run test:watch` | Watch unit/API tests |
| `npm run lint` | Run ESLint |
| `npm run format` | Format tracked project files with Prettier |
| `npm run format:check` | Check formatting |
| `npm run seed` | Create or refresh the demo project |
| `npm run test:e2e` | Run the Playwright smoke test |
| `npm run preview` | Preview the Vite build |

## Security and limitations

- Passwords use Node `scrypt`; session cookies are signed, httpOnly, SameSite=Lax, and expire after seven days.
- API tokens are SHA-256 hashed at rest and shown once. Project access is checked for every signed-in project route.
- Express uses Helmet, JSON/body size limits, Zod request validation, rate limiting, and a central safe-error handler. CORS allows only the configured Vite development origin.
- SQLite is local to this deployment. For multi-instance hosting, use a shared database service and revisit session storage and write coordination.
- Node’s built-in SQLite API is still marked experimental/release candidate in some supported Node releases. If using a newer Node version, check its `node:sqlite` stability status.
- The app does not infer causal changes or claim statistical confidence. Cause hints are heuristic; data size and access remain limited to this SQLite-backed service.
