import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { connect } from '../backend/db.ts';
import { demoActors } from '../shared/contracts.ts';
import type { BulkResult, Certificate, CertificatePage, CourseLearnerPage } from '../shared/contracts.ts';
import { startTestServer } from './test-server.ts';

async function fixture(t: TestContext, large = false) {
  const { base, path, server } = await startTestServer(t, large);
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
  return { base, path, server, request, issue, scalar };
}

async function readJson<T>(response: Response, status = 200): Promise<T> {
  assert.equal(response.status, status);
  return await response.json() as T;
}

const csvHeader = 'learner_name,course_title,serial_number,issued_local_date';

test('A1: administrator identity scopes all access and cross-tenant writes have no side effects', async (t) => {
  const { base, request, issue, scalar } = await fixture(t);
  assert.equal((await fetch(base + '/api/certificates')).status, 401);
  assert.equal((await fetch(base + '/api/me', { headers: { Authorization: 'Bearer invalid' } })).status, 401);
  const bob = await readJson(await request('/me', 'west'));
  assert.deepEqual(bob, { email: 'bob@west.test', role: 'TENANT_ADMIN',
    tenant: { id: 2, name: 'West', timeZone: 'Australia/Perth' } });
  const courses = await readJson(await request('/courses', 'west'));
  assert.deepEqual(courses, { items: [{ id: 2, title: 'Safety 101' }] });
  assert.deepEqual(await readJson(await request('/courses/1/learners', 'west'), 404),
    await readJson(await request('/courses/999/learners', 'west'), 404));
  const westLearners = await readJson<CourseLearnerPage>(await request('/courses/2/learners', 'west'));
  assert.deepEqual(westLearners.items.map((item) => item.learnerName), ['Alex Lee', 'Taylor Chen', 'Morgan Singh']);
  const list = await readJson<CertificatePage>(await request('/certificates?q=alex', 'west'));
  assert.deepEqual(list.items.map((item) => item.serialNumber), ['WEST-0001']);
  const eastSearch = await readJson<CertificatePage>(await request('/certificates?q=EAST-0001', 'west'));
  assert.equal(eastSearch.total, 0);
  assert.equal((await request('/certificates?tenantId=1', 'west')).status, 400);
  const unknownCertificate = await readJson(await request('/certificates/999', 'west'), 404);
  assert.deepEqual(await readJson(await request('/certificates/1', 'west'), 404), unknownCertificate);
  assert.deepEqual(await readJson(await request('/certificates/1/revoke', 'west', { method: 'POST' }), 404), unknownCertificate);
  assert.deepEqual(await readJson(await issue(1, 'cross-tenant', 'west'), 404),
    await readJson(await issue(999, 'missing-course', 'west'), 404));
  const exportResponse = await request('/certificates/export?q=Alex', 'west');
  assert.equal(exportResponse.status, 200);
  assert.deepEqual((await exportResponse.text()).trimEnd().split('\r\n'), [
    csvHeader, 'Alex Lee,Safety 101,WEST-0001,2026-01-10',
  ]);
  assert.equal(scalar('SELECT count(*) AS value FROM certificates'), 2);
  assert.equal(scalar('SELECT count(*) AS value FROM audit_events'), 2);
  assert.equal(scalar('SELECT count(*) AS value FROM bulk_issue_operations'), 0);
  assert.equal(scalar('SELECT revoked_at_utc AS value FROM certificates WHERE id = 1'), null);
});

test('A2–A4: concurrent retries replay, key conflicts return 409, eligibility is per learner', async (t) => {
  const { request, issue, scalar } = await fixture(t);
  const roster = await readJson<CourseLearnerPage>(await request('/courses/1/learners'));
  assert.deepEqual(roster.items.map(({ learnerName, completed, status }) => [learnerName, completed, status]), [
    ['Alex Lee', true, 'ALREADY_CERTIFIED'], ['Jordan Kim', false, 'NOT_COMPLETED'], ['Sam Rivera', true, 'ELIGIBLE'],
  ]);
  const secondPage = await readJson<CourseLearnerPage>(await request('/courses/1/learners?page=2&pageSize=2'));
  assert.equal(secondPage.total, 3);
  assert.deepEqual(secondPage.items, [roster.items[2]]);
  assert.equal((await request('/courses/1/learners?pageSize=101')).status, 400);
  const calls = await Promise.all(Array.from({ length: 6 }, () => issue(1, 'same-operation')));
  const [result, ...replays] = await Promise.all(calls.map((call) => readJson<BulkResult>(call)));
  for (const replay of replays) assert.deepEqual(replay, result);
  assert.deepEqual(await readJson(await issue(1, 'same-operation')), result);
  const updatedRoster = await readJson<CourseLearnerPage>(await request('/courses/1/learners'));
  assert.equal(updatedRoster.items[2].status, 'ALREADY_CERTIFIED');
  assert.deepEqual(result.summary, { issued: 1, skipped: 2, failed: 0 });
  assert.deepEqual(result.results.map((item) => [item.learnerName, item.outcome,
    item.outcome === 'issued' ? undefined : item.reason]), [
    ['Alex Lee', 'skipped', 'ALREADY_CERTIFIED'], ['Jordan Kim', 'skipped', 'NOT_COMPLETED'],
    ['Sam Rivera', 'issued', undefined],
  ]);
  const issued = result.results.find((item) => item.outcome === 'issued');
  assert.ok(issued);
  assert.equal(scalar(`SELECT count(*) AS value FROM audit_events WHERE action = 'ISSUED'
    AND certificate_id = ${issued.certificateId} AND actor_id = 1 AND tenant_id = 1`), 1);
  const conflict = await readJson<{ error: { code: string } }>(await issue(3, 'same-operation'), 409);
  assert.equal(conflict.error.code, 'IDEMPOTENCY_CONFLICT');
  assert.deepEqual(await readJson(await issue(1, 'same-operation')), result);
  assert.equal(scalar('SELECT count(*) AS value FROM certificates'), 3);
  assert.equal(scalar("SELECT count(*) AS value FROM audit_events WHERE action = 'ISSUED'"), 3);
  assert.equal(scalar('SELECT count(*) AS value FROM bulk_issue_operations'), 1);
});

test('A4: a serial collision reports a learner failure without adding a certificate or audit', async (t) => {
  const { path, issue, scalar } = await fixture(t);
  const duplicateUuid = '00000000-0000-4000-8000-000000000001';
  const db = connect(path);
  try {
    db.prepare('UPDATE certificates SET serial_number = ? WHERE id = 1').run('CERT-' + duplicateUuid);
  } finally { db.close(); }
  const replacement = t.mock.method(crypto, 'randomUUID', () => duplicateUuid);
  syncBuiltinESMExports();
  try {
    const result = await readJson<BulkResult>(await issue(1, 'colliding-serial'));
    assert.deepEqual(result.summary, { issued: 0, skipped: 2, failed: 1 });
    assert.deepEqual(result.results.find((item) => item.learnerName === 'Sam Rivera'), {
      enrollmentId: 3, learnerId: 3, learnerName: 'Sam Rivera', outcome: 'failed', reason: 'SERIAL_UNAVAILABLE',
    });
    assert.deepEqual(await readJson(await issue(1, 'colliding-serial')), result);
    assert.equal(scalar('SELECT count(*) AS value FROM certificates'), 2);
    assert.equal(scalar('SELECT count(*) AS value FROM audit_events'), 2);
  } finally {
    replacement.mock.restore();
    syncBuiltinESMExports();
  }
});

test('A5: local display, CSV dates and calendar-date sorting across tenants', async (t) => {
  const { path, request } = await fixture(t);
  const db = connect(path);
  try {
    db.exec(`INSERT INTO certificates VALUES
      (3, 1, 3, 'EAST-SAME-DATE', '2026-01-10T13:05:00.000Z', 'Australia/Sydney', '2026-01-11', NULL),
      (4, 1, 7, 'EAST-PRIOR-DATE', '2026-01-10T12:45:00.000Z', 'Australia/Sydney', '2026-01-10', NULL),
      (5, 2, 6, 'WEST-NEXT-DATE', '2026-01-10T16:15:00.000Z', 'Australia/Perth', '2026-01-11', NULL)`);
  } finally { db.close(); }
  const east = await readJson<Certificate>(await request('/certificates/1'));
  const west = await readJson<Certificate>(await request('/certificates/2', 'west'));
  assert.equal(east.issuedAtUtc, '2026-01-10T13:30:00.000Z');
  assert.equal(west.issuedAtUtc, east.issuedAtUtc);
  assert.equal(east.issuedLocalDateTime, '2026-01-11T00:30:00');
  assert.equal(west.issuedLocalDateTime, '2026-01-10T21:30:00');
  for (const [tenant, expected] of [
    ['east', ['Alex Lee,Safety 101,EAST-0001,2026-01-11', 'Sam Rivera,Safety 101,EAST-SAME-DATE,2026-01-11',
      'Sam Rivera,Safety 201,EAST-PRIOR-DATE,2026-01-10']],
    ['west', ['Morgan Singh,Safety 101,WEST-NEXT-DATE,2026-01-11', 'Alex Lee,Safety 101,WEST-0001,2026-01-10']],
  ] as const) {
    const filters = '?sort=issuedDate&direction=desc';
    const list = await readJson<CertificatePage>(await request('/certificates' + filters, tenant));
    assert.deepEqual(list.items.map((item) => [item.learner.name, item.course.title, item.serialNumber,
      item.issuedLocalDate].join(',')), expected);
    const csv = await request('/certificates/export' + filters, tenant);
    assert.equal(csv.status, 200);
    assert.deepEqual((await csv.text()).trimEnd().split('\r\n'), [csvHeader, ...expected]);
  }
});

test('A6: 100,000 seeded rows, filtered stable exports and concurrent pagination', { timeout: 190_000 }, async (t) => {
  const { request, scalar, server } = await fixture(t, true);
  assert.equal(scalar('SELECT count(*) AS value FROM certificates WHERE tenant_id = 1'), 100_001);
  const filters = 'q=Alex&sort=learnerName&direction=asc';
  const exportRoute = '/certificates/export?' + filters;
  const start = performance.now();
  let exportCompleted = false;
  const exportEnteredServer = once(server, 'request', { signal: AbortSignal.timeout(10_000) });
  const first = request(exportRoute, 'east', { signal: AbortSignal.timeout(60_000) }).then(async (response) => {
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-disposition') ?? '', /attachment/);
    const csv = await response.text();
    exportCompleted = true;
    return { csv, elapsed: performance.now() - start };
  });
  const duringExport = exportEnteredServer.then(async ([incoming]) => {
    assert.equal(incoming.originalUrl, '/api' + exportRoute);
    const response = await request('/certificates?' + filters + '&page=2&pageSize=3', 'east',
      { signal: AbortSignal.timeout(60_000) });
    const list = await readJson<CertificatePage>(response);
    assert.equal(exportCompleted, false, 'list must finish before the first CSV body has been downloaded');
    return list;
  });
  const [{ csv, elapsed: firstElapsed }, list] = await Promise.all([first, duringExport]);
  const secondStart = performance.now();
  const second = await request(exportRoute, 'east', { signal: AbortSignal.timeout(60_000) });
  assert.equal(second.status, 200);
  assert.equal(await second.text(), csv);
  const secondElapsed = performance.now() - secondStart;
  const rows = csv.trimEnd().split('\r\n');
  assert.equal(list.total, 50_001);
  assert.equal(rows.length, list.total + 1);
  assert.equal(rows[0], csvHeader);
  assert.equal(rows[1], 'Alex Lee,Safety 101,EAST-0001,2026-01-11');
  for (let index = 2; index < rows.length; index++) {
    const serial = String((index - 2) * 2 + 1).padStart(6, '0');
    assert.equal(rows[index], `Alex Load,Safety 101,LOAD-${serial},2026-01-11`);
  }
  assert.deepEqual(list.items.map((item: { serialNumber: string }) => item.serialNumber),
    ['LOAD-000005', 'LOAD-000007', 'LOAD-000009']);
  assert.ok(firstElapsed < 60_000 && secondElapsed < 60_000);
  const fullStart = performance.now();
  const allLoadRows = await request('/certificates/export?q=LOAD-&sort=serialNumber&direction=asc', 'east',
    { signal: AbortSignal.timeout(60_000) });
  assert.equal(allLoadRows.status, 200);
  const fullRows = (await allLoadRows.text()).trimEnd().split('\r\n');
  const fullElapsed = performance.now() - fullStart;
  assert.equal(fullRows.length, 100_001);
  assert.equal(fullRows[0], csvHeader);
  for (let index = 1; index < fullRows.length; index++) {
    const learner = index % 2 === 0 ? 'Taylor Load' : 'Alex Load';
    const serial = String(index).padStart(6, '0');
    assert.equal(fullRows[index], learner + ',Safety 101,LOAD-' + serial + ',2026-01-11');
  }
  assert.ok(fullElapsed < 60_000);
  t.diagnostic(`Export times: ${firstElapsed.toFixed(0)} ms and ${secondElapsed.toFixed(0)} ms (50,001 rows each), ${fullElapsed.toFixed(0)} ms (100,000 rows)`);
});

test('A7: repeat revocation returns the same state with one audit event', async (t) => {
  const { request, issue, scalar } = await fixture(t);
  const originalIssue = await readJson<BulkResult>(await issue(1, 'first-issuance'));
  assert.equal((await readJson<Certificate>(await request('/certificates/1'))).status, 'ACTIVE');
  const first = await request('/certificates/1/revoke', 'east', { method: 'POST' });
  const second = await request('/certificates/1/revoke', 'east', { method: 'POST' });
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const result = await first.json();
  assert.equal(result.status, 'REVOKED');
  assert.ok(result.revokedAtUtc);
  assert.deepEqual(await second.json(), result);
  assert.deepEqual(await readJson(await request('/certificates/1')), result);
  assert.equal(scalar("SELECT count(*) AS value FROM audit_events WHERE action = 'REVOKED'"), 1);
  assert.equal(scalar("SELECT occurred_at_utc AS value FROM audit_events WHERE action = 'REVOKED'\n    AND tenant_id = 1 AND certificate_id = 1 AND actor_id = 1"), result.revokedAtUtc);
  const roster = await readJson<CourseLearnerPage>(await request('/courses/1/learners'));
  assert.equal(roster.items[0].status, 'CERTIFICATE_REVOKED');
  const laterIssue = await readJson<BulkResult>(await issue(1, 'after-revocation'));
  assert.deepEqual(laterIssue.summary, { issued: 0, skipped: 3, failed: 0 });
  assert.deepEqual(laterIssue.results[0], { enrollmentId: 1, learnerId: 1, learnerName: 'Alex Lee',
    outcome: 'skipped', reason: 'CERTIFICATE_REVOKED' });
  assert.deepEqual(await readJson(await issue(1, 'first-issuance')), originalIssue);
  assert.deepEqual(await readJson(await request('/certificates/1')), result);
  assert.equal(scalar('SELECT count(*) AS value FROM certificates'), 3);
  assert.equal(scalar('SELECT count(*) AS value FROM audit_events'), 4);
});
