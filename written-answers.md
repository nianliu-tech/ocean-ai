# Written Answers

## 1. Renaming `users.display_name` to `users.full_name`

> A service stores user names in `users.display_name`. A proposed release introduces `users.full_name`, switches all application reads and writes to the new column, and drops `display_name` in the same deployment. The service uses a rolling deployment, so old and new application instances run side by side. The release must also support rollback. Explain why this release can fail, and propose a safe sequence of database and application changes.

### Why doing it in one deploy breaks

In a rolling deploy, old and new app instances run at the same time against the same database. You can't flip the schema and all instances at the exact same instant:

- If the DB migration runs first and drops `display_name`, every old instance still running will immediately crash on queries that reference `display_name`.
- If the new code rolls out before the migration runs, new instances will crash because `full_name` doesn't exist yet.
- Even if you copy data over before dropping the column, any writes from old instances during the rollout get lost.
- **No rollback:** once `display_name` is dropped, you can't roll back to the previous app version because the column it depends on is gone.

### Safe rollout sequence

Split it into small, backward-compatible steps so old and new versions can always coexist:

1. **Add `full_name` (nullable):** Run a DB migration to add `users.full_name` as nullable. Old instances don't notice and keep using `display_name`.
2. **Dual-write (App Release 1):** Deploy code that writes to both `display_name` and `full_name`, and reads `COALESCE(full_name, display_name)`. Rolling back here is safe because `display_name` stays up to date.
3. **Backfill old rows:** Once every instance is on Release 1, run a batched background job to copy `display_name` into `full_name` wherever `full_name IS NULL`, then verify no nulls remain.
4. **Switch reads to `full_name` (App Release 2):** Optionally add a `NOT NULL` constraint on `full_name`, then deploy code that reads only from `full_name` **but still writes to both columns**. Keeping the dual-write means you can still roll back cleanly if something goes wrong.
5. **Stop writing `display_name` (App Release 3):** First make sure `display_name` is nullable (so inserts that skip it don't fail). Once Release 2 is stable and past the rollback window, deploy code that only touches `full_name`.
6. **Drop `display_name`:** After all instances are on Release 3 and you no longer need to roll back to an older version, run the final migration to drop `display_name`.

---

## 2. Certificate Revocation Cache Race

> Certificate details are cached for 60 seconds. Request A misses the cache, so it reads the current active value from the database. Before A writes that value to the cache, Request B revokes the certificate, commits the database transaction, and deletes the cache entry. Then A writes its stale active value to the cache. A colleague suggests reducing the cache TTL to five seconds. Explain why this does not solve the problem. Redesign the read and revoke paths so that no read starting after B returns successfully can get a stale active value.

### Why cutting the TTL to 5 seconds doesn't fix it

The bug isn't that the TTL is too long—it's a race between Request A's DB read and its cache write. Request A reads `active`, pauses, Request B revokes the certificate and deletes the cache key, and then A wakes up and writes `active` back into the cache.

Dropping the TTL to 5 seconds only shrinks the bad window from 60 seconds to 5 seconds. For those 5 seconds after B has already returned success, other reads will still see the revoked certificate as `active`. Worse, a shorter TTL causes way more cache misses and DB load, which actually makes this race happen more often.

### Safer read and revoke paths

The fix is to stop an older in-flight read from overwriting the cache after a revocation, and make sure reads after a revocation never see stale DB data.

A clean way to do this is **lease-gated cache fills + caching the revocation**:

- **Read path:**
  1. Check `cert:{id}` in cache. If it's there, return it.
  2. On a miss, grab a short-lived unique `lease_token` from the cache (stored at `lease:cert:{id}` with a few-second TTL).
  3. Read the certificate from the **primary DB** (not a lagging read replica, which could still return `active` after B commits).
  4. Write `cert:{id}` to the cache using an atomic check (e.g., a Redis Lua script): **only write if `lease:cert:{id}` still matches my `lease_token`**, then clear the lease. If the lease is gone or changed, skip writing to the cache and just return the result to this caller.

- **Revoke path:**
  1. Commit the revocation in the primary DB (`revoked_at_utc = now`).
  2. Atomically in the cache: **delete `lease:cert:{id}`** (which kills any in-flight read like Request A) and **write the `REVOKED` entry** to `cert:{id}` (instead of just deleting it).
  3. Return success to the caller only after both steps succeed.

**Why it works:** When B finishes, A's lease is already gone, so when A tries to write `active` later, the cache rejects it. Any read starting after B either hits the cached `REVOKED` entry immediately or misses, gets a new lease, and reads `REVOKED` from the primary DB. Even if the cache evicts the lease key, A's write fails closed and won't poison the cache.

*(Alternatively, if traffic allows it, you can cache the static certificate details like learner/course/serial number and always check revocation status straight from the primary DB—no revocation cache race at all.)*

---

## 3. Service A Cascading Failure (`/report` -> Service B)

> Service A has 50 request-handling workers. Every request to its `/report` endpoint calls Service B with a 100ms timeout and up to three retries. Traffic to `/report` stays at 1,000 requests per second. Service B's latency suddenly jumps from 20ms to 2 seconds, and other unrelated endpoints on Service A soon stop responding as well. Explain the cascading failure and the impact of retries. Redesign `/report` so that unrelated endpoints continue serving normally, and explain what `/report` should return when Service B is unhealthy.

### What went wrong and why retries made it worse

Normally, Service B takes 20ms. With 50 workers, Service A can handle `50 / 0.02s = 2,500 RPS`, so 1,000 RPS on `/report` only uses about 20 workers and leaves 30 free for other endpoints.

When B slows down to 2 seconds:

- Every call to B hits the 100ms timeout. With 1 initial try + 3 retries (4 tries total), each `/report` request now blocks a worker for at least **400ms**.
- That drops `/report` capacity from 2,500 RPS down to `50 / 0.4s = 125 RPS`—way below the incoming 1,000 RPS.
- Within a fraction of a second, all 50 workers are stuck waiting on B. Because `/report` shares the same worker pool and queue with everything else on Service A, unrelated endpoints get queued behind `/report` requests and stop responding too.

**What retries did:** Retrying 3 times on timeouts made the outage 4x worse on both sides. On Service A, it quadrupled how long each worker was pinned (100ms -> 400ms). On Service B, it turned every `/report` request into 4 calls—and even though A gave up after 100ms, B still spent 2 seconds working on each timed-out request, burying B in a retry storm so it couldn't recover.

### Redesigning `/report` to protect the rest of Service A

- **Bulkhead (cap `/report` concurrency):** Limit `/report` to a small slice of capacity (e.g., at most 10–15 concurrent requests out of 50 workers, or its own isolated pool). Once those slots are full, reject extra `/report` requests immediately so the remaining workers stay free for unrelated endpoints. (Using non-blocking async I/O for calls to B helps too, as long as concurrency is still capped.)
- **Circuit breaker:** Track timeouts/errors to Service B. Once the failure rate spikes, trip the circuit open and fail `/report` fast without calling B at all for a cooldown window (say 15–30s), then test recovery with a few half-open probe requests.
- **Stop blind retries:** Don't retry timeouts on a high-RPS path when a downstream is overloaded. Either remove retries here or cap them to 1 retry with a strict retry budget (e.g., max 10% of traffic) and a single overall deadline (e.g., 150ms total) so retries can't pile up worker time.
- **Decouple health checks:** Don't fail Service A's liveness check just because B is slow, or the load balancer will kill healthy A instances.

### What `/report` should return when Service B is unhealthy

- **If fresh data is required:** Fail fast with **`503 Service Unavailable`**, a clear error body (e.g., `REPORT_UNAVAILABLE`), and a **`Retry-After`** header (with some jitter) so clients back off instead of hammering `/report`. Don't return `500` (it's a known dependency outage, not a bug in A) and don't let requests hang until the client times out.
- **If stale data is okay:** Return the last cached report as `200 OK` with a clear `stale: true` flag and timestamp; if there's no cached copy, fall back to `503 Service Unavailable` with `Retry-After`.
