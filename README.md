# FlakeWatch — full-stack test run analyzer

FlakeWatch helps a student inspect repeated test outcomes, identify possible flaky tests and recurring failures, and explain the evidence behind each result. It includes a React and TypeScript frontend, a Node.js HTTP API, and a persistent JSON datastore. The deterministic classifier is an educational heuristic, not proof of root cause.

## Requirements

- Node.js 20 or newer
- npm

## Run the full application

```bash
npm install
npm run dev
```

Open the Vite URL shown in the terminal. The frontend runs on Vite and proxies `/api` requests to the Node API on port 3001. The API seeds the sample observations on first run and stores subsequent changes in `server/data/runs.json`. This file is created automatically and is ignored by Git. Keep the API process running while using the app.

For a production frontend build, run `npm run build`, then start the API with `npm start`. The API serves the built frontend and the API routes from port 3001.

## Full-stack layout

- `src/` — React user interface, analysis rules, CSV and JUnit import, and report export.
- `server/index.mjs` — HTTP API, request validation, persistent storage, and production static-file serving.
- `server/dev.mjs` — starts the API and Vite together for local development.
- `server/data/runs.json` — runtime datastore, generated on first use.
- `vite.config.ts` — forwards frontend API requests to the backend in development.

The API exposes `GET /api/health` and `GET`/`PUT /api/runs`. Runs are validated on writes. CSV and JUnit files are parsed by the frontend, then their observations are saved through the API. Browser refreshes retain saved data. Use **Reset sample data** to restore the bundled demonstration dataset.

## Analysis rules

- Fewer than 3 observations: **Insufficient evidence**.
- At least 3 observations with zero failures: **Stable**.
- At least 5 observations with valid timestamps, exactly one pass-to-fail change, and a final failure streak of 2 or more: **Possible regression**.
- At least 3 observations with both passed and failed outcomes: **Likely flaky**.
- At least 3 observations, all failed, with a repeated failure-log signature: **Likely defect**.
- All-failed histories without a repeated signature: **Insufficient evidence**.

The regression rule runs before the mixed-outcome rule. Failure signatures use the first non-empty failure-message line, ignoring case and repeated whitespace. Sample-size labels describe observation counts, not statistical confidence. Environment/build patterns are supporting evidence only.

## Data formats

CSV import requires `testName,status`. Optional columns are `failureMessage`, `environment`, `build`, and `timestamp`. Status must be `passed` or `failed`. JUnit XML import supports `testsuite` and `testsuites` documents. Run export preserves the six CSV columns; analysis report export includes classifications, counts, rates, and recommendations.

## Project checks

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
