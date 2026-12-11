# Certificate Admin Console Design

The MVP uses Node.js 24, TypeScript, Express, React, Vite, and SQLite. Express serves the built frontend and the API from one local origin. The frontend and backend retain a separate HTTP boundary and can be built independently. The database is a local file outside the static content directory. The implementation uses Node's built-in SQLite module and needs no separate database server.

## Identity and tenant isolation

All business endpoints accept a bearer token. Express hashes the supplied token with SHA-256 and resolves it to an enabled administrator, the administrator's tenant, role, and IANA time zone. The only role is `TENANT_ADMIN`. Demo tokens are included in the local UI and the server binds to loopback. A real deployment requires replacing demo credentials and implementing a production identity provider and tenant membership mapping.

The authenticated context supplies the tenant and actor. A caller cannot select a tenant through an API parameter or body. Queries and writes on a specific object use both its tenant and ID. An unknown or out-of-tenant course or certificate returns `404`. Repository queries enforce read isolation. Composite foreign keys provide a second check against writes that link records across tenants.

## Database

The executable definition is [backend/schema.sql](backend/schema.sql). SQLite connections enforce foreign keys, set a bounded busy timeout, and use WAL for the local database. Initialization seeds the first schema version once, so a restart retains issued and revoked certificates.

| Table | Contents and invariants |
| --- | --- |
| `tenants` | Unique name and IANA time zone. |
| `admins` | Tenant, globally unique email and token digest, role, and optional disable timestamp. |
| `courses`, `learners` | Tenant-scoped course titles and learner names. Different tenants may use the same names. |
| `enrollments` | One enrollment per tenant, course, and learner. A completion timestamp grants eligibility. Composite foreign keys require the course and learner to belong to the same tenant. |
| `certificates` | One certificate per tenant and enrollment, with serial unique within a tenant. Stores issue UTC time, issuance time zone, local calendar date, and nullable revocation time. |
| `audit_events` | The tenant, certificate, actor, action, and UTC timestamp. Unique on tenant, certificate, and action. |
| `bulk_issue_operations` | Tenant, actor, course, request digest, and exact committed result. The idempotency key is unique per tenant and actor. |

Issuance and revocation use short `BEGIN IMMEDIATE` write transactions. A bulk request first checks the course's tenant, then checks the saved fingerprint for the acting administrator and key. A matching retry replays the committed JSON. A different valid request using that same key returns `409`. Eligible enrollments produce a certificate and an audit event in the same transaction as the operation result. Already-issued and incomplete enrollments produce explicit skips. A serial collision produces a per-learner failure without writing a certificate or audit. A database-level error rolls back the operation.

Revocation conditionally updates an active certificate and appends the audit event in the same transaction. A repeat returns the original revoked state. Revoked certificates retain their enrollment and are treated as previously certified when issuing again. The MVP has no reissue workflow.

The issue UTC time is canonical. The issuance zone and derived local issue date are retained so historical certificates keep their calendar date if a tenant's zone changes. The detail endpoint formats the local date and time from the stored UTC instant and zone. SQL date sorting and CSV use the stored local date.

## HTTP API

Routes use `/api` and require `Authorization: Bearer <token>`. Responses use JSON except for CSV. Business responses set `Cache-Control: no-store`. Failures return `{ "error": { "code": "…", "message": "…" } }`. Missing or invalid credentials return `401`, invalid parameters return `400`, and inaccessible or absent objects return `404`. Busy operations can return `503`; an issuance retry uses its original key.

| Method and path | Input and success response |
| --- | --- |
| `GET /api/me` | Returns administrator email, role, and current tenant details. |
| `GET /api/courses` | Returns `{ items }` containing accessible course IDs and titles. |
| `GET /api/courses/:id/learners` | Returns `{ items, total }` for tenant-scoped course enrollments with completion and issuance status. Accepts `page` and `pageSize`. |
| `GET /api/certificates` | Accepts `q`, `sort`, `direction`, `page`, `pageSize`. Returns `{ items, page, pageSize, total }`. |
| `GET /api/certificates/:id` | Returns serial, course, learner, status, issuance UTC and local date/time, time zone, and optional revocation timestamp. |
| `POST /api/certificates/bulk-issue` | Requires `Idempotency-Key` and JSON `{ "courseId": 1 }`. Returns `{ operationId, courseId, summary, results }`, with per-learner outcomes `issued`, `skipped`, or `failed`. |
| `POST /api/certificates/:id/revoke` | Returns the resulting certificate details, including when already revoked. |
| `GET /api/certificates/export` | Accepts the same search and sort as the list. Downloads all matching rows with columns `learner_name,course_title,serial_number,issued_local_date`. |

List and export share a single query generator. Search matches a literal learner or serial substring, with ASCII case-insensitive matching. Sort fields are `learnerName`, `serialNumber`, and `issuedDate`, with `asc` or `desc`. The default is issue date descending. All sorts use certificate ID ascending as the tie-breaker. Page numbers start at 1, with a default page size of 25 and a maximum of 100. Count and result rows share a read transaction.

## Frontend and export

The single-page workspace supports identity switching, search, sorting, pagination, certificate details, revocation confirmation, issuance results, and download. Switching actor remounts the workspace and cancels stale reads. A retry after an issuance error reuses the same request key when the selected course has not changed.

A CSV request passes validated filters and server-derived tenant context to a worker thread. The worker opens a read-only SQLite connection, writes an ordered query to a temporary file in chunks, and releases its connection before the download. Express sends the file as an attachment and cleans up afterward. At most two exports can be active. The worker keeps synchronous SQLite iteration and formatting off the main event loop, so list requests can continue during export.

References: [SQLite foreign keys](https://sqlite.org/foreignkeys.html), [SQLite transactions](https://sqlite.org/lang_transaction.html), [Node.js SQLite](https://nodejs.org/api/sqlite.html), and [Node.js worker threads](https://nodejs.org/api/worker_threads.html).
