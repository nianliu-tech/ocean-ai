import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { demoActors } from '../shared/contracts.ts';

const fixtureIssuedAt = '2026-01-10T13:30:00.000Z';
const completed = '2026-01-09T00:00:00.000Z';
const localFormatters = new Map<string, Intl.DateTimeFormat>();

export function localDateTime(instant: string, timeZone: string) {
  let formatter = localFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('sv-SE', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    localFormatters.set(timeZone, formatter);
  }
  return formatter.format(new Date(instant)).replace(' ', 'T');
}

export function digest(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

export function transaction<T>(db: DatabaseSync, run: () => T, write = false): T {
  db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

export function connect(path: string, readOnly = false) {
  const db = new DatabaseSync(path, { readOnly, enableForeignKeyConstraints: true });
  db.exec('PRAGMA busy_timeout = 250');
  return db;
}

export function initialize(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const db = connect(path);
  try {
    db.exec('PRAGMA journal_mode = WAL');
    transaction(db, () => {
      const version = db.prepare('PRAGMA user_version').get()?.user_version;
      if (version === 1) return;
      if (version !== 0) throw new Error('Unsupported database schema version');
      db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
      db.exec(`
        INSERT INTO tenants VALUES (1, 'East', 'Australia/Sydney'), (2, 'West', 'Australia/Perth');
        INSERT INTO courses VALUES (1, 1, 'Safety 101'), (2, 2, 'Safety 101'), (3, 1, 'Safety 201');
        INSERT INTO learners VALUES (1, 1, 'Alex Lee'), (2, 1, 'Jordan Kim'),
          (3, 1, 'Sam Rivera'), (4, 2, 'Alex Lee'), (5, 2, 'Taylor Chen'), (6, 2, 'Morgan Singh');
      `);
      const admin = db.prepare("INSERT INTO admins VALUES (?, ?, ?, ?, 'TENANT_ADMIN', NULL)");
      admin.run(1, 1, 'alice@east.test', digest(demoActors.east.token));
      admin.run(2, 2, 'bob@west.test', digest(demoActors.west.token));
      const enrollment = db.prepare('INSERT INTO enrollments VALUES (?, ?, ?, ?, ?)');
      enrollment.run(1, 1, 1, 1, completed);
      enrollment.run(2, 1, 1, 2, null);
      enrollment.run(3, 1, 1, 3, completed);
      enrollment.run(4, 2, 2, 4, completed);
      enrollment.run(5, 2, 2, 5, null);
      enrollment.run(6, 2, 2, 6, completed);
      enrollment.run(7, 1, 3, 3, completed);
      const certificate = db.prepare('INSERT INTO certificates VALUES (?, ?, ?, ?, ?, ?, ?, NULL)');
      const audit = db.prepare("INSERT INTO audit_events VALUES (NULL, ?, ?, ?, 'ISSUED', ?)");
      certificate.run(1, 1, 1, 'EAST-0001', fixtureIssuedAt, 'Australia/Sydney', '2026-01-11');
      certificate.run(2, 2, 4, 'WEST-0001', fixtureIssuedAt, 'Australia/Perth', '2026-01-10');
      audit.run(1, 1, 1, fixtureIssuedAt);
      audit.run(2, 2, 2, fixtureIssuedAt);
      db.exec('PRAGMA user_version = 1');
    }, true);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function addExportFixtures(db: DatabaseSync) {
  transaction(db, () => {
    const learner = db.prepare('INSERT INTO learners VALUES (?, 1, ?)');
    const enrollment = db.prepare('INSERT INTO enrollments VALUES (?, 1, 1, ?, ?)');
    const certificate = db.prepare(
      'INSERT INTO certificates VALUES (?, 1, ?, ?, ?, ?, ?, NULL)',
    );
    const audit = db.prepare("INSERT INTO audit_events VALUES (NULL, 1, ?, 1, 'ISSUED', ?)");
    for (let index = 1; index <= 100_000; index++) {
      const id = index + 100;
      learner.run(id, index % 2 ? 'Alex Load' : 'Taylor Load');
      enrollment.run(id, id, completed);
      certificate.run(id, id, `LOAD-${String(index).padStart(6, '0')}`,
        fixtureIssuedAt, 'Australia/Sydney', '2026-01-11');
      audit.run(id, fixtureIssuedAt);
    }
  }, true);
}
