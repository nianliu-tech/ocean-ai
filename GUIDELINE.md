# Certificate Admin Console Assessment Guide

Based on the Ocean AI Labs Beijing bilingual technical interview brief, version 20261102.

## Scope and technology constraints

Build a working internal web console for a multi-tenant training platform. A tenant administrator can review existing certificates, issue certificates to eligible learners in a course, inspect or revoke a certificate, and export certificate data as CSV.

| Area | Requirement |
| --- | --- |
| Backend | The English brief permits Go, Python, or Node with a mainstream framework. The Chinese brief lists Python and Node. |
| Database | Use SQLite, MySQL, or PostgreSQL. The application must persist its state. |
| Frontend | React or Vue 3. Vite is optional. |
| Startup | One documented command installs or uses declared dependencies, initializes demo data, and starts the full application. A separate verification command is optional. |
| Identity | Seed one administrator per tenant. Identify the acting administrator using a header or token. The demonstration can use an identity selector. |
| Scope | Production authentication, cloud deployment, notifications, and unrelated features are outside the assessment. |

## Required workflows and fixtures

| Workflow | Expected behavior |
| --- | --- |
| Certificate list | Select an acting administrator. Search by learner name or serial number, paginate, and sort. Show loading, empty, and error states. |
| Bulk issuance | Select a course and issue to all eligible learners. Prevent duplicate UI submissions and show progress. Report each learner as issued, skipped, or failed. Explain why incomplete and already-certified enrollments were skipped. |
| Details and revocation | Show serial number, course, learner, local issue date, and status. Require confirmation before revocation. Audit actual issuance and revocation. |
| CSV export | Include learner name, course title, serial number, and tenant-local issue date. Apply the active search and sorting to all matching records across pages. |

| Tenant | Time zone | Administrator | Required fixtures |
| --- | --- | --- | --- |
| East | `Australia/Sydney` | `alice@east.test` | `Safety 101`, `Alex Lee` |
| West | `Australia/Perth` | `bob@west.test` | `Safety 101`, `Alex Lee` |

Each administrator belongs to a single tenant. Seed completed, incomplete, and already-certified enrollments. Provide a separate command to generate 100,000 certificates for one tenant while keeping the default quick-start data small. Include equal sort-key values in the larger fixture.

## Acceptance criteria

| Scenario | Procedure | Passing behavior |
| --- | --- | --- |
| **A1 Tenant isolation** | As Bob, list and export certificates, request an East certificate, and attempt to issue for an East course. | Bob sees West data only. A cross-tenant lookup gives a non-revealing response such as `404`. Cross-tenant issuance creates neither certificates nor audit events. |
| **A2 Safe retry** | As Alice, send the same request and idempotency key sequentially and concurrently. | One logical issuance is applied. Each new certificate has exactly one issuance audit event. All retrying callers receive the original per-learner result. |
| **A3 Key reuse** | Reuse the same key for another course or a different valid request. | Return `409`. Preserve the original result and execute no second operation. |
| **A4 Eligibility** | Issue for a course with completed, incomplete, and already-certified learners. | Issue to eligible learners only. Report reasons for skips. |
| **A5 Time zones and DST** | Use certificates issued at `2026-01-10T13:30:00Z` for both tenants. Inspect details, list ordering, and CSV. | East shows `2026-01-11 00:30`; West shows `2026-01-10 21:30`. Date sorting and CSV use each tenant's local calendar date. |
| **A6 Large export** | Generate 100,000 certificates, choose a search and sort, and export twice. Request a list page during the first export. | Each export finishes within 60 seconds. CSV contains precisely the matching tenant records in the requested order, including stable ordering of equal sort keys. The list request succeeds while export is running. |
| **A7 Repeat revocation** | Revoke an active certificate, then repeat the request. | The first request updates the state and creates one audit event. The repeat creates no additional event. |

Test every tenant-scoped entry point, since a correct list does not prove that detail, writes, or CSV are isolated. Check database counts after cross-tenant attempts and retries. Verify export row counts, stable order, and latency from request through download, including list completion before the export ends.

## Time and submission

- The brief specifies one 60-minute sitting from an empty repository, including documentation and packaging. Its suggested split is approximately 45 minutes for building, verification, and evidence, then 15 minutes for independent written answers and packaging. Stop implementation at the time limit. Disclose unfinished work and known defects.
- Commit as you work. Keep AI instructions such as `AGENTS.md` in version control if used. AI may assist with the build and documentation. Human assistance is prohibited. Complete the three Section 6 answers independently in `written-answers.md`, including any translation or editing.
- Submit the repository URL, complete Git history, and final commit SHA to the address in the brief, `michael.wang@teohcapital.com`. The README must specify the startup command, actor headers or tokens, reproduction steps for A1–A7, the 100,000-row fixture command, and remaining defects or risk. Automated verification is optional.
- Keep full original session exports under `ai/sessions/`. Include rejected suggestions and failed runs. Preserve any available tool calls, edits, commands, errors, timestamps, and model IDs. Supply original tool activity or a complete chronological equivalent when the conversation export omits it.
- The required `ai/session-index.csv` has one record per session with `session_id,tool,model,started_at,ended_at,export_file,purpose,related_commits` in a consistent time zone. The required `ai/decision-log.md` covers at least three supported decisions, including an accepted suggestion, a rejected or corrected suggestion, and a design or scope trade-off. Tie each to a session, verification, and commit. Record actual verification when no substantive AI error occurred.
- The completeness statement must list tools, explain export limitations, identify unavailable inline completion content, and confirm independent completion of Section 6. Curated prompts and screenshots cannot substitute for full records. Redact private data or credentials locally as `[REDACTED: reason]`, preserving the substance of the interaction.
