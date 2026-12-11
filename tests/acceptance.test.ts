import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { addExportFixtures, connect, initialize } from '../backend/db.ts';
import { createServer } from '../backend/server.ts';
import { demoActors } from '../shared/contracts.ts';

async function fixture(t: TestContext, large = false) {
  const directory = await mkdtemp(join(tmpdir(), 'ocean-ai-test-'));
  const path = join(directory, 'test.sqlite');
  let closeFixture: (() => Promise<void>) | undefined;
  t.after(async () => {
    try { await closeFixture?.(); }
    finally { await rm(directory, { recursive: true, force: true }); }
  });
  if (large) {
    const db = initialize(path);
    try { addExportFixtures(db); } finally { db.close(); }
  }
  const { app, close } = createServer(path);
  const server = app.listen(0, '127.0.0.1');
  closeFixture = async () => {
    try { await new Promise<void>((done, fail) => server.close((error) => error ? fail(error) : done())); }
    finally { close(); }
  };
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const base = `http://127.0.0.1:${addr.port}`;
  function request(route: string, actor: 'east' | 'west' = 'east', init?: RequestInit) {
    const headers = new Headers(init?.headers);
    headers.set('Authorization', `Bearer ${demoActors[actor].token}`);
    return fetch(base + '/api' + route, { ...init, headers });
  }
  function issue(courseId: number, key: string, actor: 'east' | 'west' = 'east') {
    return request('/certificates/bulk-issue', actor, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify({ courseId }),
    });
  }
  function scalar(sql: string) {
    const db = connect(path, true);
    try { return db.prepare(sql).get()?.value; } finally { db.close(); }
  }
  return { base, request, issue, scalar };
}

test('A1: administrator identity scopes all access and cross-tenant writes have no side effects', async (t) => {
  const { base, request, issue, scalar } = await fixture(t);
  assert.equal((await fetch(base + '/api/certificates')).status, 401);
  const courses = await (await request('/courses', 'west')).json();
  assert.deepEqual(courses.items, [{ id: 2, title: 'Safety 101' }]);
  const list = await (await request('/certificates?q=alex', 'west')).json();
  assert.deepEqual(list.items.map((item: { serialNumber: string }) => item.serialNumber), ['WEST-0001']);
  assert.equal((await request('/certificates?tenantId=1', 'west')).status, 400);
  assert.equal((await request('/certificates/1', 'west')).status, 404);
  assert.equal((await issue(1, 'cross-tenant', 'west')).status, 404);
  assert.equal((await request('/certificates/1/revoke', 'west', { method: 'POST' })).status, 404);
  const csv = await (await request('/certificates/export?q=Alex', 'west')).text();
  assert.match(csv, /WEST-0001/);
  assert.doesNotMatch(csv, /EAST-0001/);
  assert.equal(scalar('SELECT count(*) AS value FROM certificates'), 2);
  assert.equal(scalar('SELECT count(*) AS value FROM audit_events'), 2);
  assert.equal(scalar('SELECT count(*) AS value FROM bulk_issue_operations'), 0);
});

test('A2–A4: concurrent retries replay, key conflicts return 409, eligibility is per learner', async (t) => {
  const { issue, scalar } = await fixture(t);
  const calls = await Promise.all(Array.from({ length: 6 }, () => issue(1, 'same-operation')));
  for (const call of calls) assert.equal(call.status, 200);
  const [result, ...replays] = await Promise.all(calls.map((call) => call.json()));
  for (const replay of replays) assert.deepEqual(replay, result);
  assert.deepEqual(result.summary, { issued: 1, skipped: 2, failed: 0 });
  assert.deepEqual(result.results.map((item: { reason?: string; outcome: string }) =>
    item.reason ?? item.outcome), ['ALREADY_CERTIFIED', 'NOT_COMPLETED', 'issued']);
  assert.equal((await issue(3, 'same-operation')).status, 409);
  assert.deepEqual(await (await issue(1, 'same-operation')).json(), result);
  assert.equal(scalar('SELECT count(*) AS value FROM certificates'), 3);
  assert.equal(scalar("SELECT count(*) AS value FROM audit_events WHERE action = 'ISSUED'"), 3);
  assert.equal(scalar('SELECT count(*) AS value FROM bulk_issue_operations'), 1);
});

test('A5: imported UTC fixtures respect tenant-local calendar dates in API and CSV', async (t) => {
  const { request } = await fixture(t);
  const east = await (await request('/certificates/1')).json();
  const west = await (await request('/certificates/2', 'west')).json();
  assert.equal(east.issuedAtUtc, west.issuedAtUtc);
  assert.equal(east.issuedLocalDateTime, '2026-01-11T00:30:00');
  assert.equal(west.issuedLocalDateTime, '2026-01-10T21:30:00');
  const eastCsv = await (await request('/certificates/export?sort=issuedDate')).text();
  const westCsv = await (await request('/certificates/export?sort=issuedDate', 'west')).text();
  assert.match(eastCsv, /EAST-0001,2026-01-11/);
  assert.match(westCsv, /WEST-0001,2026-01-10/);
});

test('A6: 100,000 seeded rows, filtered stable exports and concurrent pagination', async (t) => {
  const { request, scalar } = await fixture(t, true);
  assert.equal(scalar('SELECT count(*) AS value FROM certificates WHERE tenant_id = 1'), 100_001);
  const filters = 'q=Alex&sort=learnerName&direction=asc';
  const start = performance.now();
  let exportCompleted = false;
  const first = request('/certificates/export?' + filters).then(async (response) => {
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-disposition') ?? '', /attachment/);
    const csv = await response.text();
    exportCompleted = true;
    return csv;
  });
  const [, listResponse] = await Promise.all([
    request('/me'), request('/certificates?' + filters + '&page=2&pageSize=3'),
  ]);
  assert.equal(listResponse.status, 200);
  const list = await listResponse.json();
  assert.equal(exportCompleted, false, 'list should finish before the first export');
  const csv = await first;
  const firstElapsed = performance.now() - start;
  const secondStart = performance.now();
  const second = await request('/certificates/export?' + filters);
  assert.equal(second.status, 200);
  assert.equal(await second.text(), csv);
  const secondElapsed = performance.now() - secondStart;
  const rows = csv.trimEnd().split('\r\n');
  assert.equal(list.total, 50_001);
  assert.equal(rows.length, list.total + 1);
  assert.equal(rows[1], 'Alex Lee,Safety 101,EAST-0001,2026-01-11');
  for (let index = 2; index < rows.length; index++) {
    const serial = String((index - 2) * 2 + 1).padStart(6, '0');
    assert.equal(rows[index], `Alex Load,Safety 101,LOAD-${serial},2026-01-11`);
  }
  assert.deepEqual(list.items.map((item: { serialNumber: string }) => item.serialNumber),
    ['LOAD-000005', 'LOAD-000007', 'LOAD-000009']);
  assert.ok(firstElapsed < 60_000 && secondElapsed < 60_000);
  const fullStart = performance.now();
  const allLoadRows = await request('/certificates/export?q=LOAD-&sort=serialNumber&direction=asc');
  assert.equal(allLoadRows.status, 200);
  const fullRows = (await allLoadRows.text()).trimEnd().split('\r\n');
  const fullElapsed = performance.now() - fullStart;
  assert.equal(fullRows.length, 100_001);
  assert.match(fullRows[1], /LOAD-000001/);
  assert.match(fullRows.at(-1) ?? '', /LOAD-100000/);
  assert.ok(fullElapsed < 60_000);
  t.diagnostic(`Export times: ${firstElapsed.toFixed(0)} ms and ${secondElapsed.toFixed(0)} ms (50,001 rows each), ${fullElapsed.toFixed(0)} ms (100,000 rows)`);
});

test('A7: repeat revocation returns the same state with one audit event', async (t) => {
  const { request, scalar } = await fixture(t);
  const first = await request('/certificates/1/revoke', 'east', { method: 'POST' });
  const second = await request('/certificates/1/revoke', 'east', { method: 'POST' });
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const result = await first.json();
  assert.equal(result.status, 'REVOKED');
  assert.ok(result.revokedAtUtc);
  assert.deepEqual(await second.json(), result);
  assert.equal(scalar("SELECT count(*) AS value FROM audit_events WHERE action = 'REVOKED'"), 1);
});
