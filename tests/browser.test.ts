import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { chromium } from 'playwright-core';
import type { Locator, Page } from 'playwright-core';
import { connect } from '../backend/db.ts';
import { startTestServer } from './test-server.ts';

async function openConsole(t: TestContext, large = false) {
  const fixture = await startTestServer(t, large);
  const browser = await chromium.launch({ channel: process.env.OCEAN_AI_BROWSER_CHANNEL, timeout: 15_000 });
  t.after(() => browser.close());
  const page = await browser.newPage({ acceptDownloads: true });
  page.setDefaultTimeout(6_000);
  const response = await page.goto(fixture.base);
  assert.equal(response?.status(), 200, 'build the frontend before starting browser verification');
  await page.getByRole('heading', { name: 'Certificates', exact: true }).waitFor();
  return { page, databasePath: fixture.path };
}

async function visibleText(scope: Page | Locator, text: string | RegExp) {
  await scope.getByText(text, { exact: true }).waitFor({ state: 'visible' });
}

function searchInput(page: Page) {
  return page.getByRole('searchbox', { name: 'Learner name or serial number' });
}

function certificate(page: Page, serial: string) {
  return page.getByRole('button', { name: 'Open certificate ' + serial, exact: true });
}

function holdRequest() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  return { wait, release };
}

async function downloadCsv(page: Page) {
  const start = performance.now();
  const downloadPromise = page.waitForEvent('download', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Export CSV', exact: true }).click();
  const download = await downloadPromise;
  assert.equal(download.suggestedFilename(), 'certificates.csv');
  const csv = await readFile(await download.path(), 'utf8');
  const elapsed = performance.now() - start;
  assert.ok(elapsed <= 60_000, 'CSV must reach the browser download within 60 seconds');
  return { csv, elapsed };
}

test('UI: search feedback, loading, empty, retry, actor switch, local details and CSV', { timeout: 35_000 }, async (t) => {
  const { page } = await openConsole(t);
  await certificate(page, 'EAST-0001').waitFor();
  const searchGate = holdRequest();
  await page.route((url) => url.pathname === '/api/certificates' && url.searchParams.get('q') === 'Alex',
    async (route) => {
      await searchGate.wait;
      await route.continue();
    }, { times: 1 });
  try {
    await searchInput(page).fill('Alex');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await visibleText(page, 'Searching for “Alex”…');
    assert.ok(await certificate(page, 'EAST-0001').isVisible(), 'keep the prior result visible while searching');
  } finally { searchGate.release(); }
  await visibleText(page, '1 certificate matching “Alex”');

  await searchInput(page).fill('no-match');
  await searchInput(page).press('Enter');
  await visibleText(page, '0 certificates matching “no-match”');
  await visibleText(page, 'No certificates found.');

  await page.route((url) => url.pathname === '/api/certificates' && url.searchParams.get('q') === 'EAST-0001',
    (route) => route.fulfill({ status: 503, json: { error: { message: 'Please retry the request.' } } }),
    { times: 1 });
  await searchInput(page).fill('EAST-0001');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  assert.match(await page.getByRole('alert').innerText(), /Please retry the request\./);
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await visibleText(page, '1 certificate matching “EAST-0001”');

  await certificate(page, 'EAST-0001').click();
  const detail = page.getByRole('dialog', { name: 'Certificate details' });
  await visibleText(detail, /2026-01-11 00:30:00/);
  await visibleText(detail, 'Australia/Sydney');
  await detail.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('combobox', { name: 'Demo administrator' }).selectOption({ label: 'Bob · West' });
  await certificate(page, 'WEST-0001').click();
  assert.equal(await searchInput(page).inputValue(), '');
  assert.equal(await certificate(page, 'EAST-0001').count(), 0);
  await visibleText(detail, /2026-01-10 21:30:00/);
  await visibleText(detail, 'Australia/Perth');
  await detail.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Course learners', exact: true }).click();
  const learners = page.getByRole('dialog', { name: 'Course learners' });
  await visibleText(learners.getByRole('row', { name: /Taylor Chen/ }), 'Incomplete');
  await visibleText(learners.getByRole('row', { name: /Morgan Singh/ }), 'Eligible to issue');
  assert.equal(await learners.getByRole('row', { name: /Sam Rivera/ }).count(), 0);
  await learners.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Issue certificates', exact: true }).click();
  const issuance = page.getByRole('dialog', { name: 'Issue certificates' });
  const options = issuance.getByRole('option');
  await options.first().waitFor({ state: 'attached' });
  assert.deepEqual(await options.allTextContents(), ['Safety 101']);
  await issuance.getByRole('button', { name: 'Close' }).click();
  const { csv } = await downloadCsv(page);
  assert.equal(csv, 'learner_name,course_title,serial_number,issued_local_date\r\n' +
    'Alex Lee,Safety 101,WEST-0001,2026-01-10\r\n');
});

test('UI: issue once, retry with the same key, cancel revocation and confirm it', { timeout: 35_000 }, async (t) => {
  const { page, databasePath } = await openConsole(t);
  await certificate(page, 'EAST-0001').waitFor();
  const keys: (string | undefined)[] = [];
  const issueGate = holdRequest();
  let lostResponseStatus: number | undefined;
  await page.route('**/api/certificates/bulk-issue', async (route) => {
    keys.push((await route.request().allHeaders())['idempotency-key']);
    if (keys.length === 1) {
      const response = await route.fetch({ timeout: 6_000 });
      lostResponseStatus = response.status();
      await issueGate.wait;
      // The server committed successfully. The browser loses the response and must replay the key.
      await route.abort('failed');
    } else {
      await route.continue();
    }
  });

  await page.getByRole('button', { name: 'Issue certificates', exact: true }).click();
  const issuance = page.getByRole('dialog', { name: 'Issue certificates' });
  await issuance.getByRole('combobox', { name: 'Course' }).selectOption({ label: 'Safety 101' });
  await visibleText(issuance.getByRole('row', { name: /Alex Lee/ }), 'Already certified');
  await visibleText(issuance.getByRole('row', { name: /Jordan Kim/ }), 'Incomplete');
  await visibleText(issuance.getByRole('row', { name: /Sam Rivera/ }), 'Eligible to issue');
  await issuance.getByRole('button', { name: 'Issue certificates', exact: true }).click();
  try {
    const issuing = issuance.getByRole('button', { name: 'Issuing…', exact: true });
    await issuing.waitFor();
    assert.ok(await issuing.isDisabled());
    assert.ok(await issuance.getByRole('combobox', { name: 'Course' }).isDisabled());
    assert.ok(await issuance.getByRole('button', { name: 'Close' }).isDisabled());
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    assert.ok(await issuance.isVisible());
  } finally { issueGate.release(); }
  await issuance.getByRole('button', { name: 'Retry issuance' }).click();
  await visibleText(issuance, '1 issued · 2 skipped · 0 failed');
  const outcomes = issuance.getByRole('listitem');
  assert.equal(await outcomes.count(), 3);
  await visibleText(outcomes.filter({ hasText: 'Alex Lee' }), 'Already certified');
  await visibleText(outcomes.filter({ hasText: 'Jordan Kim' }), 'Course not completed');
  await visibleText(outcomes.filter({ hasText: 'Sam Rivera' }), 'Issued');
  assert.equal(lostResponseStatus, 200);
  assert.ok(keys[0]);
  assert.deepEqual(keys, [keys[0], keys[0]]);
  await issuance.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('row', { name: /Sam Rivera/ }).waitFor();

  let revokeRequests = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith('/revoke')) revokeRequests++;
  });
  await certificate(page, 'EAST-0001').click();
  const detail = page.getByRole('dialog', { name: 'Certificate details' });
  await detail.getByRole('button', { name: 'Revoke certificate', exact: true }).click();
  await detail.getByRole('button', { name: 'Cancel', exact: true }).click();
  await visibleText(detail, 'Active');
  assert.equal(revokeRequests, 0);
  await detail.getByRole('button', { name: 'Revoke certificate', exact: true }).click();
  await detail.getByRole('button', { name: 'Confirm revocation', exact: true }).click();
  await visibleText(detail, 'Revoked');
  await detail.getByRole('button', { name: 'Close' }).click();
  await visibleText(page.getByRole('row', { name: /EAST-0001/ }), 'Revoked');
  await page.reload();
  await visibleText(page.getByRole('row', { name: /EAST-0001/ }), 'Revoked');
  await page.getByRole('button', { name: 'Issue certificates', exact: true }).click();
  await visibleText(issuance.getByRole('row', { name: /Alex Lee/ }), 'Certificate revoked · reissue unavailable');
  await issuance.getByRole('button', { name: 'Issue certificates', exact: true }).click();
  await visibleText(issuance, '0 issued · 3 skipped · 0 failed');
  await visibleText(issuance.getByRole('listitem').filter({ hasText: 'Alex Lee' }),
    'Certificate revoked · reissue unavailable');
  assert.equal(revokeRequests, 1);

  const db = connect(databasePath, true);
  try {
    assert.equal(db.prepare('SELECT count(*) AS total FROM bulk_issue_operations').get()?.total, 2);
    assert.equal(db.prepare("SELECT count(*) AS total FROM audit_events WHERE action = 'ISSUED'").get()?.total, 3);
    assert.equal(db.prepare("SELECT count(*) AS total FROM audit_events WHERE action = 'REVOKED' AND certificate_id = 1").get()?.total, 1);
  } finally { db.close(); }
});

test('UI: sort and paginate real seeded rows; download the full filtered set from page two', { timeout: 145_000 }, async (t) => {
  const { page } = await openConsole(t, true);
  await visibleText(page, '100,001 certificates');
  await searchInput(page).fill('Alex');
  await searchInput(page).press('Enter');
  await visibleText(page, '50,001 certificates matching “Alex”');
  await page.getByRole('combobox', { name: 'Sort by', exact: true }).selectOption({ label: 'Learner' });
  await page.getByRole('combobox', { name: 'Sort direction', exact: true }).selectOption({ label: 'Ascending' });
  await certificate(page, 'EAST-0001').waitFor();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await visibleText(page, 'Page 2 of 5001');
  const links = page.getByRole('button', { name: /^Open certificate / });
  assert.equal(await links.first().textContent(), 'LOAD-000019');
  assert.equal(await links.last().textContent(), 'LOAD-000037');
  const first = await downloadCsv(page);
  const second = await downloadCsv(page);
  assert.equal(first.csv, second.csv);
  const rows = first.csv.trimEnd().split('\r\n');
  assert.equal(rows.length, 50_002);
  assert.equal(rows[0], 'learner_name,course_title,serial_number,issued_local_date');
  assert.equal(rows[1], 'Alex Lee,Safety 101,EAST-0001,2026-01-11');
  assert.equal(rows.at(-1), 'Alex Load,Safety 101,LOAD-099999,2026-01-11');
  await page.getByRole('button', { name: 'Previous', exact: true }).click();
  await visibleText(page, 'Page 1 of 5001');
  await certificate(page, 'EAST-0001').waitFor();
  t.diagnostic('Browser downloads: ' + first.elapsed.toFixed(0) + ' ms and ' + second.elapsed.toFixed(0) + ' ms');
});
