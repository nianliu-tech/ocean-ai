import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { sortFields } from '../shared/contracts.ts';
import type { BulkResult, Certificate, CourseLearnerPage, IssueResult, LearnerIssuanceStatus, SortField } from '../shared/contracts.ts';
import { digest, localDateTime, transaction } from './db.ts';

export class HttpError extends Error {
  constructor(publicStatus: number, publicCode: string, message: string) {
    super(message);
    this.status = publicStatus;
    this.code = publicCode;
  }

  readonly status: number;
  readonly code: string;
}

export function notFound(): never {
  throw new HttpError(404, 'NOT_FOUND', 'Resource not found.');
}

export function positiveInt(value: unknown) {
  if (typeof value === 'string' && !/^[1-9][0-9]*$/.test(value)) return invalid();
  const number = typeof value === 'string' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) return invalid();
  return number;
}

function invalid(): never {
  throw new HttpError(400, 'INVALID_INPUT', 'Invalid request parameters.');
}

export type Filters = { q: string; sort: SortField; direction: 'asc' | 'desc' };
export type ActorContext = { actorId: number; tenantId: number; timeZone: string };

export function readFilters(query: Record<string, unknown>, paged: boolean): Filters {
  const accepted = paged ? ['q', 'sort', 'direction', 'page', 'pageSize'] : ['q', 'sort', 'direction'];
  if (Object.keys(query).some((key) => !accepted.includes(key))) return invalid();
  const { q = '', sort = 'issuedDate', direction = 'desc' } = query;
  if (typeof q !== 'string' || q.trim().length > 100 ||
      typeof sort !== 'string' || !sortFields.some((field) => field === sort) ||
      (direction !== 'asc' && direction !== 'desc')) return invalid();
  return { q: q.trim(), sort: sort as SortField, direction };
}

const from = `
  FROM certificates AS cert
  JOIN enrollments AS enrollment
    ON enrollment.tenant_id = cert.tenant_id AND enrollment.id = cert.enrollment_id
  JOIN courses AS course
    ON course.tenant_id = enrollment.tenant_id AND course.id = enrollment.course_id
  JOIN learners AS learner
    ON learner.tenant_id = enrollment.tenant_id AND learner.id = enrollment.learner_id`;

const selection = `
  SELECT cert.*, course.id AS course_id, course.title AS course_title,
         learner.id AS learner_id, learner.name AS learner_name`;

const orderColumns: Record<SortField, string> = {
  learnerName: 'learner.name COLLATE NOCASE',
  serialNumber: 'cert.serial_number COLLATE NOCASE',
  issuedDate: 'cert.issued_local_date',
};

type CertificateRow = {
  id: number; serial_number: string; course_id: number; course_title: string;
  learner_id: number; learner_name: string; issued_at_utc: string; issued_time_zone: string;
  issued_local_date: string; revoked_at_utc: string | null;
};

export function certificateQuery(tenantId: number, filters: Filters) {
  let predicate = `${from} WHERE cert.tenant_id = ?`;
  const parameters: (number | string)[] = [tenantId];
  if (filters.q) {
    const pattern = '%' + filters.q.replace(/[!%_]/g, '!$&') + '%';
    predicate += " AND (learner.name LIKE ? ESCAPE '!' OR cert.serial_number LIKE ? ESCAPE '!')";
    parameters.push(pattern, pattern);
  }
  const direction = filters.direction === 'asc' ? 'ASC' : 'DESC';
  return {
    count: `SELECT COUNT(*) AS total ${predicate}`,
    select: `${selection} ${predicate} ORDER BY ${orderColumns[filters.sort]} ${direction}, cert.id ASC`,
    parameters,
  };
}

function present(row: CertificateRow): Certificate {
  return {
    id: row.id, serialNumber: row.serial_number,
    learner: { id: row.learner_id, name: row.learner_name },
    course: { id: row.course_id, title: row.course_title },
    status: row.revoked_at_utc ? 'REVOKED' : 'ACTIVE',
    issuedAtUtc: row.issued_at_utc, issuedLocalDate: row.issued_local_date,
    issuedLocalDateTime: localDateTime(row.issued_at_utc, row.issued_time_zone),
    issuedTimeZone: row.issued_time_zone, revokedAtUtc: row.revoked_at_utc,
  };
}

export function listCertificates(db: DatabaseSync, actor: ActorContext, filters: Filters,
  page: number, pageSize: number) {
  const offset = (page - 1) * pageSize;
  if (pageSize > 100 || !Number.isSafeInteger(offset)) return invalid();
  const query = certificateQuery(actor.tenantId, filters);
  return transaction(db, () => {
    const total = Number(db.prepare(query.count).get(...query.parameters)?.total);
    const rows = db.prepare(query.select + ' LIMIT ? OFFSET ?')
      .all(...query.parameters, pageSize, offset) as CertificateRow[];
    return { items: rows.map(present), total, page, pageSize };
  });
}

export function getCertificate(db: DatabaseSync, actor: ActorContext, id: number) {
  const row = db.prepare(`${selection} ${from} WHERE cert.tenant_id = ? AND cert.id = ?`)
    .get(actor.tenantId, id) as CertificateRow | undefined;
  if (!row) return notFound();
  return present(row);
}

export function revoke(db: DatabaseSync, actor: ActorContext, id: number) {
  return transaction(db, () => {
    const at = new Date().toISOString();
    const change = db.prepare(
      'UPDATE certificates SET revoked_at_utc = ? WHERE tenant_id = ? AND id = ? AND revoked_at_utc IS NULL',
    ).run(at, actor.tenantId, id);
    if (change.changes) {
      db.prepare("INSERT INTO audit_events VALUES (NULL, ?, ?, ?, 'REVOKED', ?)")
        .run(actor.tenantId, id, actor.actorId, at);
    }
    return getCertificate(db, actor, id);
  }, true);
}

const courseEnrollments = `FROM enrollments e
  JOIN learners l ON l.id = e.learner_id AND l.tenant_id = e.tenant_id
  LEFT JOIN certificates cert ON cert.tenant_id = e.tenant_id AND cert.enrollment_id = e.id
  WHERE e.tenant_id = ? AND e.course_id = ?`;
const enrollmentColumns = 'e.id, e.learner_id, l.name, e.completed_at_utc, cert.id AS certificate_id, cert.revoked_at_utc';

function issuanceStatus(row: { completed_at_utc?: unknown; certificate_id?: unknown; revoked_at_utc?: unknown }): LearnerIssuanceStatus {
  if (!row.completed_at_utc) return 'NOT_COMPLETED';
  if (row.revoked_at_utc) return 'CERTIFICATE_REVOKED';
  return row.certificate_id === null ? 'ELIGIBLE' : 'ALREADY_CERTIFIED';
}

function requireCourse(db: DatabaseSync, tenantId: number, courseId: number) {
  if (!db.prepare('SELECT 1 FROM courses WHERE tenant_id = ? AND id = ?').get(tenantId, courseId)) notFound();
}

export function listCourseLearners(db: DatabaseSync, tenantId: number, courseId: number, page: number, pageSize: number): CourseLearnerPage {
  const offset = (page - 1) * pageSize;
  if (pageSize > 100 || !Number.isSafeInteger(offset)) return invalid();
  return transaction(db, () => {
    requireCourse(db, tenantId, courseId);
    const total = Number(db.prepare('SELECT count(*) AS total FROM enrollments WHERE tenant_id = ? AND course_id = ?')
      .get(tenantId, courseId)?.total);
    const rows = db.prepare('SELECT ' + enrollmentColumns + ' ' + courseEnrollments + ' ORDER BY e.id LIMIT ? OFFSET ?')
      .all(tenantId, courseId, pageSize, offset);
    return { total, items: rows.map((row) => ({ enrollmentId: Number(row.id), learnerName: String(row.name),
      completed: Boolean(row.completed_at_utc), status: issuanceStatus(row) })) };
  });
}

export function bulkIssue(db: DatabaseSync, actor: ActorContext, key: unknown, body: unknown): BulkResult {
  if (typeof key !== 'string' || !/^[!-~]{1,128}$/.test(key) ||
      !body || typeof body !== 'object' || Object.keys(body).length !== 1 ||
      !('courseId' in body) || typeof body.courseId !== 'number') return invalid();
  const courseId = positiveInt(body.courseId);
  const { tenantId, actorId, timeZone } = actor;
  const hash = digest(JSON.stringify({ courseId }));
  return transaction(db, () => {
    requireCourse(db, tenantId, courseId);
    const existing = db.prepare(`
      SELECT request_hash, result_json FROM bulk_issue_operations
      WHERE tenant_id = ? AND actor_id = ? AND idempotency_key = ?`).get(tenantId, actorId, key);
    if (existing) {
      if (existing.request_hash !== hash) {
        throw new HttpError(409, 'IDEMPOTENCY_CONFLICT', 'This key belongs to a different request.');
      }
      return JSON.parse(String(existing.result_json)) as BulkResult;
    }
    const enrollments = db.prepare('SELECT ' + enrollmentColumns + ' ' + courseEnrollments + ' ORDER BY e.id')
      .all(tenantId, courseId);
    const at = new Date().toISOString();
    const date = localDateTime(at, timeZone).slice(0, 10);
    const insertCertificate = db.prepare(`
      INSERT INTO certificates
        (tenant_id, enrollment_id, serial_number, issued_at_utc, issued_time_zone, issued_local_date)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (tenant_id, serial_number) DO NOTHING RETURNING id`);
    const insertAudit = db.prepare("INSERT INTO audit_events VALUES (NULL, ?, ?, ?, 'ISSUED', ?)");
    const results = enrollments.map((row): IssueResult => {
      const learner = {
        enrollmentId: Number(row.id), learnerId: Number(row.learner_id), learnerName: String(row.name),
      };
      const status = issuanceStatus(row);
      if (status !== 'ELIGIBLE') return { ...learner, outcome: 'skipped', reason: status };
      const created = insertCertificate.get(tenantId, learner.enrollmentId,
        `CERT-${randomUUID()}`, at, timeZone, date);
      if (!created) return { ...learner, outcome: 'failed', reason: 'SERIAL_UNAVAILABLE' };
      const certificateId = Number(created.id);
      insertAudit.run(tenantId, certificateId, actorId, at);
      return { ...learner, outcome: 'issued', certificateId };
    });
    const summary = { issued: 0, skipped: 0, failed: 0 };
    for (const result of results) summary[result.outcome]++;
    const operation = db.prepare(`
      INSERT INTO bulk_issue_operations
        (tenant_id, actor_id, course_id, idempotency_key, request_hash, result_json, created_at_utc)
      VALUES (?, ?, ?, ?, ?, '{}', ?)`).run(tenantId, actorId, courseId, key, hash, at);
    const result = { operationId: Number(operation.lastInsertRowid), courseId, summary, results };
    db.prepare('UPDATE bulk_issue_operations SET result_json = ? WHERE tenant_id = ? AND id = ?')
      .run(JSON.stringify(result), tenantId, result.operationId);
    return result;
  }, true);
}
