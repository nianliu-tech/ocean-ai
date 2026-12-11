# 证书管理后台设计

实现基线为 Node.js 24、TypeScript、Express、React、Vite 和 SQLite。同一仓库内前后端独立构建，本地由一个 Express 进程提供页面和 API。SQLite 使用 Node 内置的 `node:sqlite`，数据库文件放在前端静态目录之外。项目要求和验收定义见 [GUIDELINE.md](GUIDELINE.md)。

## 1. 租户与权限

- 业务请求统一使用 `Authorization: Bearer <token>`。服务端对 token 计算 SHA-256，以摘要查找已启用的管理员，再得到 `{ actorId, tenantId, role, timeZone }`。演示 token 是预置的高熵值，页面选 Alice 或 Bob 时附带对应凭据。演示凭据只用于本地演示，访问日志不记录 token。面向真实用户部署时应先关闭演示身份，再接入真实认证和租户成员关系。
- 业务 API 只接受当前管理员身份。`tenantId` 和 `actorId` 由服务端解析，查询参数、请求体及自定义请求头均无权指定它们。当前角色只有 `TENANT_ADMIN`，没有跨租户管理员。
- 课程列表、证书列表、详情、颁发、撤销、导出都要经过身份检查。对象查询和写入按 `(tenant_id, id)` 限定。用 Bob 访问 East 的课程或证书，与访问不存在的对象一样返回 `404`，响应无证书或课程详情，且不写入任何业务数据。
- SQL 数据访问函数要求显式提供服务端解析的租户。表的复合外键会拒绝跨租户关联写入。读隔离仍依赖每条查询的租户条件，因此 A1 要逐个入口验证。

## 2. SQLite 表结构

`tenant_id` 表示数据归属。API 中的资源 ID 是正整数。每张业务表都保留租户字段，复合外键用于保证多表关联归属一致。所有 UTC 时间用同一格式保存，例如 `2026-01-10T13:30:00.000Z`。

```sql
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
```

- `completed_at_utc` 为空表示报名未完成。证书是否撤销由 `revoked_at_utc` 推导，对外返回 `ACTIVE` 或 `REVOKED`，避免两个状态字段不一致。撤销后继续保留该报名的证书并视为已获证。本 MVP 未定义重新发证流程。
- 报名上的唯一键让一名学员在同一门课程只有一条报名。证书上的唯一键让同一报名最多发一张。审计上的唯一键让每张证书的实际颁发和撤销各最多记录一次。批量操作表保存原始逐人结果，重试时无需通过证书当前状态重算。
- 启动时将文件数据库设为 WAL。每个连接开启 `foreign_keys`，设置有界 `busy_timeout`。批量发证与撤销使用 `BEGIN IMMEDIATE`，事务内完成检查、证书变更和审计。批量发证还在同一事务保存操作结果。对数据库异常执行整笔回滚。
- 时区用 IANA 名称。颁发时从同一个 UTC 时刻计算租户本地日期并保存当时时区。详情按保存的时区显示当地时间，列表日期排序与 CSV 读取同一个 `issued_local_date`。历史日期按颁发当时的时区解释。

## 3. HTTP API

全部业务路由放在 `/api` 下。使用 JSON，CSV 导出除外。身份缺失、无效或已禁用返回 `401`，身份有效但角色无权操作返回 `403`。输入不合法返回 `400`，目标不存在或不在当前租户返回 `404`。错误体形如 `{"error":{"code":"NOT_FOUND","message":"Resource not found"}}`。

| 方法和路径 | 输入 | 成功响应 |
| --- | --- | --- |
| `GET /api/me` | 当前 token | `200`，返回 `email`、`role` 和租户的 `id`、`name`、`timeZone`。 |
| `GET /api/courses` | 当前 token | `200`，当前租户的 `items`，每条含 `id` 和 `title`。 |
| `GET /api/certificates` | `q`、`sort`、`direction`、`page`、`pageSize` | `200`，`{ items, page, pageSize, total }`。 |
| `GET /api/certificates/:id` | 证书 ID | `200`，证书详情。 |
| `POST /api/certificates/bulk-issue` | `Idempotency-Key` 请求头，JSON `{ "courseId": 12 }` | `200`，`{ operationId, courseId, summary, results }`。重放返回原响应。 |
| `POST /api/certificates/:id/revoke` | 证书 ID，UI 确认后调用 | `200`，返回撤销后的详情。重复调用返回已撤销的详情。 |
| `GET /api/certificates/export` | `q`、`sort`、`direction` | `200` 文件下载，CSV 列为 `learner_name,course_title,serial_number,issued_local_date`。 |

证书列表条目和详情共用字段 `id`、`serialNumber`、`course`（含 `id`、`title`）、`learner`（含 `id`、`name`）、`status`、`issuedAtUtc`、`issuedLocalDate`、`issuedLocalDateTime`、`issuedTimeZone`、`revokedAtUtc`。`issuedLocalDateTime` 是 ISO 风格的当地时间字符串，例如 `2026-01-11T00:30:00`，前端按原时区展示这个值。

### 分页、搜索和排序

- `page` 以 1 开始，默认 1。`pageSize` 默认 25，上限 100。空结果返回 `items: []`，页码超出时仍返回 `total`。需要使用 `COUNT` 和分页两条查询时，在同一读事务完成，让两者使用同一个快照。
- `q` 为姓名或序列号的子串，去掉首尾空白并限制为 100 字符。MVP 对 ASCII 字母不区分大小写，中文字可按原字匹配。搜索值参数化，`%` 和 `_` 作为用户输入的普通字符转义。
- `sort` 允许 `learnerName`、`serialNumber`、`issuedDate`，默认 `issuedDate`。`direction` 为 `asc` 或 `desc`，默认 `desc`。相同主排序值统一按证书 ID 升序排列，姓名及序列号的排序规则与 CSV 一致。导出只接受搜索和排序参数，列表页码不参与导出。
- `/certificates/export` 与 `/certificates/bulk-issue` 作为固定路径注册，放在动态 `:id` 路由之前。业务响应与 CSV 带 `Cache-Control: no-store`，防止切换演示身份后复用缓存数据。

### 批量颁发、重放与撤销

1. 校验必填的幂等键及请求 JSON。幂等键由客户端为一次逻辑操作生成，最大 128 字符。对通过校验后的请求做确定性序列化并计算 SHA-256 摘要。当前允许的请求字段只有 `courseId`。
2. 开启写事务，按当前租户检查课程。课程在租户之外时直接返回 `404`，不创建操作记录。按当前租户、操作者、幂等键查既有操作。摘要匹配时回放结果，摘要不匹配返回 `409 IDEMPOTENCY_CONFLICT`。
3. 首次执行时按报名 ID 稳定遍历。未完成返回 `skipped` 和 `NOT_COMPLETED`。已获证返回 `skipped` 和 `ALREADY_CERTIFIED`。成功返回 `issued` 及证书 ID。对确实可隔离的学员失败，使用保存点回滚该学员的证书及审计写入，返回 `failed`，其余学员可继续。未知完整性错误或数据库级异常回滚整笔操作。
4. 响应中 `summary` 含 `issued`、`skipped`、`failed` 三个计数。`results` 包含每条报名的 `enrollmentId`、`learnerId`、`learnerName`、`outcome`，以及适用的 `certificateId` 或 `reason`。证书、审计及完整响应在提交后同时可见。提交成功后才返回。锁等待超限返回 `503 DB_BUSY`，客户端可用原键重试。
5. 撤销以当前租户、证书 ID 和 `revoked_at_utc IS NULL` 为条件更新。只有更新成功的调用写撤销审计，两者同事务。重复撤销返回原撤销时间与已撤销状态。

### CSV 导出与并发

导出与列表共享同一查询构建逻辑。Express 在主线程完成认证和输入校验，把服务端确定的租户与查询条件交给一个 Node 内置 worker。worker 使用独立只读 SQLite 连接，逐行迭代同一个有序查询并写临时文件，完成后关闭连接。主线程以附件方式发送完整文件，并在完成、失败或客户端断开时清理。临时文件使用独立路径，不放在公开目录。限制同时生成的导出数量，避免多个导出占满资源。

这里选择 worker 是因为 `node:sqlite` 的查询同步执行。即便导出和列表用不同 SQLite 连接，如果都运行在 Express 的事件循环里，长查询和 CSV 编码仍可能挡住列表。独立 worker 和读连接让两条路径可以并行。实测重点是首个导出正在进行时列表成功返回，两个下载都从请求开始到下载完成不超过 60 秒。

## 4. 验证矩阵

| 场景 | 应观察的结果 |
| --- | --- |
| A1 | Bob 的列表和 CSV 无 East 数据。访问 East 详情、发证或撤销返回 `404`。跨租户写入的证书和审计计数增量均为零。 |
| A2 | 同键先后和并发发送，响应体一致，逐个核对新证书及颁发审计只出现一次。 |
| A3 | 同键更换为同租户另一门有效课程返回 `409`，原请求仍可重放。默认演示数据为 Alice 配第二门课程。 |
| A4 | 三种报名状态得到正确逐人结果及跳过原因。 |
| A5 | 两边预置 `2026-01-10T13:30:00.000Z`。East 详情为 `2026-01-11T00:30:00`，West 为 `2026-01-10T21:30:00`，列表和 CSV 对应 `2026-01-11`、`2026-01-10`。 |
| A6 | 独立压测数据库包含 100,000 条 East 证书和有相同排序值的记录。对同一搜索和排序导出两次，核对匹配行数及顺序。第一次下载完成前发列表请求并确认返回。两次分别计时。 |
| A7 | 连续两次撤销返回相同状态和撤销时间，审计新增一条。 |

技术参考：[SQLite 外键](https://sqlite.org/foreignkeys.html)、[SQLite 事务](https://sqlite.org/lang_transaction.html)、[SQLite 保存点](https://sqlite.org/lang_savepoint.html)、[Node.js SQLite](https://nodejs.org/api/sqlite.html)、[Node.js Worker Threads](https://nodejs.org/api/worker_threads.html)。
