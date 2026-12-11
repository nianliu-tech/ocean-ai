import { closeSync, openSync, writeFileSync } from 'node:fs';
import { workerData } from 'node:worker_threads';
import { certificateQuery } from './certificates.ts';
import type { Filters } from './certificates.ts';
import { connect } from './db.ts';

function csvCell(value: unknown) {
  const text = String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

const { databasePath, outputPath, tenantId, filters } = workerData as {
  databasePath: string; outputPath: string; tenantId: number; filters: Filters;
};
const db = connect(databasePath, true);
const file = openSync(outputPath, 'wx', 0o600);
try {
  const query = certificateQuery(tenantId, filters);
  let chunk = 'learner_name,course_title,serial_number,issued_local_date\r\n';
  for (const row of db.prepare(query.select).iterate(...query.parameters)) {
    chunk += [row.learner_name, row.course_title, row.serial_number, row.issued_local_date]
      .map(csvCell).join(',') + '\r\n';
    if (chunk.length >= 64 * 1024) {
      writeFileSync(file, chunk);
      chunk = '';
    }
  }
  if (chunk) writeFileSync(file, chunk);
} finally {
  closeSync(file);
  db.close();
}
