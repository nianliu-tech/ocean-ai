CREATE TABLE tenants (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  time_zone TEXT NOT NULL
) STRICT;

CREATE TABLE admins (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  email TEXT NOT NULL UNIQUE,
  token_hash TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role = 'TENANT_ADMIN'),
  disabled_at_utc TEXT,
  UNIQUE (tenant_id, id)
) STRICT;

CREATE TABLE courses (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  title TEXT NOT NULL,
  UNIQUE (tenant_id, id)
) STRICT;

CREATE TABLE learners (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  name TEXT NOT NULL,
  UNIQUE (tenant_id, id)
) STRICT;

CREATE TABLE enrollments (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL,
  course_id INTEGER NOT NULL,
  learner_id INTEGER NOT NULL,
  completed_at_utc TEXT,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, course_id, learner_id),
  FOREIGN KEY (tenant_id, course_id) REFERENCES courses(tenant_id, id),
  FOREIGN KEY (tenant_id, learner_id) REFERENCES learners(tenant_id, id)
) STRICT;

CREATE TABLE certificates (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL,
  enrollment_id INTEGER NOT NULL,
  serial_number TEXT NOT NULL,
  issued_at_utc TEXT NOT NULL,
  issued_time_zone TEXT NOT NULL,
  issued_local_date TEXT NOT NULL,
  revoked_at_utc TEXT,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, enrollment_id),
  UNIQUE (tenant_id, serial_number),
  FOREIGN KEY (tenant_id, enrollment_id) REFERENCES enrollments(tenant_id, id)
) STRICT;

CREATE TABLE audit_events (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL,
  certificate_id INTEGER NOT NULL,
  actor_id INTEGER NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('ISSUED', 'REVOKED')),
  occurred_at_utc TEXT NOT NULL,
  UNIQUE (tenant_id, certificate_id, action),
  FOREIGN KEY (tenant_id, certificate_id) REFERENCES certificates(tenant_id, id),
  FOREIGN KEY (tenant_id, actor_id) REFERENCES admins(tenant_id, id)
) STRICT;

CREATE TABLE bulk_issue_operations (
  id INTEGER PRIMARY KEY,
  tenant_id INTEGER NOT NULL,
  actor_id INTEGER NOT NULL,
  course_id INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at_utc TEXT NOT NULL,
  UNIQUE (tenant_id, actor_id, idempotency_key),
  FOREIGN KEY (tenant_id, actor_id) REFERENCES admins(tenant_id, id),
  FOREIGN KEY (tenant_id, course_id) REFERENCES courses(tenant_id, id)
) STRICT;

CREATE INDEX certificates_tenant_date_id
  ON certificates (tenant_id, issued_local_date, id);
