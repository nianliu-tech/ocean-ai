import { closeSync, mkdirSync, openSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { addExportFixtures, initialize } from './db.ts';

const path = resolve(process.argv[2] ?? 'data/acceptance.sqlite');
mkdirSync(dirname(path), { recursive: true });
closeSync(openSync(path, 'wx', 0o600));
try {
  const db = initialize(path);
  try {
    addExportFixtures(db);
  } finally {
    db.close();
  }
} catch (error) {
  for (const suffix of ['', '-shm', '-wal']) rmSync(path + suffix, { force: true });
  throw error;
}
console.log(`Added 100,000 East certificates to ${path}`);
