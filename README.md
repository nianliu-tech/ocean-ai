# Ocean AI Certificate Console

A local multi-tenant training certificate console with an English React interface, an Express API, and a persistent SQLite database. It supports tenant-scoped search, sorting and pagination, retry-safe bulk issuance, audited revocation, and CSV export.

## Run locally

Use Node.js 24.3 or later with npm. From the repository root, run:

```sh
npm start
```

This installs the locked dependencies, checks types, builds the frontend, initializes the demo database if needed, and starts the application at [http://127.0.0.1:3000](http://127.0.0.1:3000). The database defaults to `data/demo.sqlite`. It persists across restarts. `PORT` and `OCEAN_AI_DB` override the port and database path. After dependencies are installed, `npm run serve` starts the server using the last frontend build.

The demo administrator selector switches between Alice (East) and Bob (West). For direct API calls, use the corresponding test-only token:

| Administrator | Bearer token |
| --- | --- |
| Alice · East | `demo-east-77fc1a337d074c81b21fced1200c3b2d` |
| Bob · West | `demo-west-a7b307f8e3d54e23a494cf21bf3ac98e` |

```sh
curl -H 'Authorization: Bearer demo-east-77fc1a337d074c81b21fced1200c3b2d' \
  http://127.0.0.1:3000/api/certificates
```

## Verify A1–A7

```sh
npm run verify
```

The HTTP suite starts isolated servers on ephemeral loopback ports using temporary SQLite files. It checks response bodies and database side effects, including audit counts. A6 runs the same seed script as `npm run seed:large` and measures each complete CSV response, including whether pagination finishes during the first download.

To run the browser suite after installing the project dependencies, install Chromium once and run verification:

```sh
npx playwright-core install chromium
npm run verify:ui
```

For an existing Google Chrome installation, run `OCEAN_AI_BROWSER_CHANNEL=chrome npm run verify:ui`. The browser suite builds the frontend and uses isolated databases on ephemeral loopback ports. It tests search feedback and retry, tenant switching, local dates, issuance with a lost response, revocation confirmation, pagination, and complete CSV downloads from the second page of a filtered result. Neither suite modifies the demo database. The commands require permission to open loopback ports, and browser verification also requires permission to launch a browser process.

The scenarios below use fresh demo data. To reproduce manually with a fresh file, start with `OCEAN_AI_DB=data/manual.sqlite npm start`.

| Scenario | Manual reproduction |
| --- | --- |
| **A1 Tenant isolation** | Use Bob to list or export certificates and see `WEST-0001` only. As Bob, request `GET /api/certificates/1`, post to `/api/certificates/1/revoke`, or post `{"courseId":1}` to bulk issuance with a new key. Each inaccessible-object request returns `404`. |
| **A2 Idempotency** | As Alice, post `{"courseId":1}` twice or concurrently to `/api/certificates/bulk-issue` with the same `Idempotency-Key`. Compare the responses and verify one new certificate and one issuance event. |
| **A3 Conflict** | With the key from A2, post `{"courseId":3}` as Alice. Expect `409`. Retry course 1 with that key and compare the original response. |
| **A4 Learner results** | On fresh data, open Course learners for East's Safety 101 to review all three enrollments. The Issue certificates dialog shows the same preview. Submit and expect Sam Rivera issued, Jordan Kim skipped because the course is incomplete, and Alex Lee skipped because already certified. |
| **A5 Time zones** | Open `EAST-0001` as Alice and `WEST-0001` as Bob. Both share the same UTC instant. Their local display times are January 11 at 00:30 and January 10 at 21:30 respectively. Verify those dates in the CSV. `npm run verify` adds multiple records to check that date sorting and its tie-breaker use the local calendar date. |
| **A6 Large export** | Use the separate database below. As Alice, search for `Alex`, sort by learner in ascending order, and export twice. Request the list while the first export runs. Each CSV has 50,001 matching data rows in the same order and each complete request must finish within 60 seconds. |
| **A7 Revocation** | Open `EAST-0001` as Alice and confirm revocation. Repeat `POST /api/certificates/1/revoke` as Alice and confirm the original revocation timestamp is returned. Verify there is one `REVOKED` audit event for certificate 1. A new bulk issuance for Safety 101 skips Alex with the revoked-certificate reason and preserves the original revoked certificate. |

For write requests provide `Content-Type: application/json` when sending JSON, plus the bearer token. Bulk issuance also requires `Idempotency-Key`. The API contract is in [DESIGN.md](DESIGN.md).

## Create the separate load fixture

```sh
npm run seed:large
OCEAN_AI_DB=data/acceptance.sqlite PORT=3001 npm run serve
```

The first command creates a new database and adds 100,000 East certificates. It refuses to overwrite an existing file. Pass a new path with `npm run seed:large -- data/another-load.sqlite` to regenerate. The second command runs the load fixture independently of the default demo database. Build the frontend with `npm run build` first if it has not been built.

## Known limitations

The demo credentials and loopback listener are designed for local assessment. Production authentication and cloud deployment are outside this MVP. SQLite runs on one host, and large CSV downloads are held as a browser Blob. Search is case-insensitive for ASCII letters. The repository contains the build, design, and verification instructions. The candidate is responsible for the independent written answers, original AI session exports, and final evidence declaration described in [GUIDELINE.md](GUIDELINE.md).
