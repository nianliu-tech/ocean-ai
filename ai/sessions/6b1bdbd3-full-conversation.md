> From: https://chatgpt.com/share/6b1bf3bd-83d4-83ea-be8b-1abbb7abf76e

# you asked

message time: 2026-12-11 19:17:37

看下这个项目，具体是要实现什么功能，详细给我解释下

---

# chatgpt response

我会先读你附的面试题，再核对当前目录里的项目文件，看看题目要求实现什么，以及已有代码做到哪一步。

这是一个 **多租户培训平台的证书管理后台**。管理员选择一门课，给已完成课程且尚未获证的学员批量发证，然后可以查询、撤销和导出证书。题目给你 **1 小时从空仓库做出一个可运行的全栈应用**，还要提交完整的 AI 协作记录。我检查了当前 `ocean-ai` 目录，里面是空的，也没有 Git 仓库，所以以下是题目要求实现的功能。 

## 1. 管理员实际怎么用

假设你是东区管理员 Alice。你打开后台，在页面上选中 `alice@east.test`，看到东区已有的证书。接着选中 `Safety 101`，点击「批量颁发」。系统逐个检查这门课的报名记录，为符合条件的学员发证，并告诉你每个人的处理结果。发完后，你可以搜索新证书、打开详情、撤销某张证书，或者把当前搜索结果全部导出为 CSV。 

| 功能 | 具体要实现的行为 |
|---|---|
| **证书列表** | 可以切换演示管理员，按学员姓名或证书序列号搜索，支持分页和排序。页面要处理加载中、结果为空和请求失败。 |
| **批量颁发** | 选择一门课程，一次处理该课程的所有报名学员。已完成且尚未获证的学员获得证书。未完成或已经有证书的学员被跳过，并显示原因。接口返回每个学员的 `issued`、`skipped` 或 `failed` 结果。提交期间按钮防止重复点击，界面显示操作状态。 |
| **证书详情和撤销** | 展示序列号、课程、学员、按租户时区显示的颁发时间和状态。撤销前有确认操作，撤销后证书显示为已撤销。真正发生的颁发和撤销都要写审计事件。 |
| **CSV 导出** | 导出学员姓名、课程名称、序列号、租户本地颁发日期。沿用列表当前的搜索条件和排序，导出**所有匹配行**，包括当前页面之外的结果。 |

范围可以收得很小。课程、学员和完成状态用演示数据预置，后台负责读取报名记录并处理证书。身份通过请求 header 或 token 传给后端，页面用一个管理员选择器就够了。题目明确排除了正式登录系统、云部署和通知，也没有要求生成 PDF 证书。 

## 2. 面试官会怎么验收

演示数据要有两个租户。East 使用 `Australia/Sydney`，管理员是 Alice。West 使用 `Australia/Perth`，管理员是 `bob@west.test`。**两边都要有一门叫 `Safety 101` 的课和一个叫 `Alex Lee` 的学员**，并覆盖已完成、未完成和已获证的报名记录。同名数据让面试官能直接验证系统有没有把两个租户的数据混起来。 

| 场景 | 实际怎么测 | 通过标准 |
|---|---|---|
| **A1 租户隔离** | 用 Bob 的身份查列表、导出 CSV、读取 East 的证书 ID，或向 East 的课程 ID 发起批量颁发。 | 列表和导出只返回 West 数据。跨租户详情返回 `404` 或等效响应。跨租户发证被拒绝，证书和审计记录都不增加。 |
| **A2 重试安全** | Alice 用**同一个幂等键、同一个请求内容**，先后或同时发送多次批量颁发请求。 | 每名符合条件的学员最多新增一张证书，每次实际颁发只产生一条审计。所有调用拿到同一次操作的结果。第一次返回 `issued`，后续重试也应拿到那次的 `issued`，而不是重新运行后得到 `skipped`。 |
| **A3 幂等键误用** | Alice 沿用上一次的幂等键，但换了课程或修改请求内容。 | 返回 `409 Conflict`。原结果保留，新操作不执行。 |
| **A4 逐人发证结果** | 同一门课里有已完成、未完成、已获证的学员。 | 只有已完成且尚未获证的人得到证书。其余学员被跳过，结果要说明各自的原因。 |
| **A5 时区与夏令时** | 两个租户各有一张相同 UTC 时间 `2026-01-10T13:30:00Z` 颁发的证书。 | East 显示 `2026-01-11 00:30`，West 显示 `2026-01-10 21:30`。列表按颁发日期排序和 CSV 导出时，都采用租户的本地日历日期。 |
| **A6 十万行导出** | 单独为 East 生成 10 万条数据，其中有排序值相同的记录。加上搜索和排序后导出两次，第一次导出期间另发列表请求。 | 每次导出都在 **60 秒内**完成，行数和顺序正确。排序值相同的记录在两次导出中的相对顺序一致。导出期间列表请求仍能成功。压测数据单独生成，不改变默认快速启动的数据集。 |
| **A7 重复撤销** | Alice 先撤销一张有效证书，再对同一张证书发一次撤销请求。 | 第一次改变证书状态并写一条撤销审计。第二次不会再写一条撤销审计。 |

这些场景都要在 README 里写出复现步骤。自动化测试可选，面试官会自己检查 API 和 UI。 

## 3. 这道题真正需要做对的三个地方

- **批量颁发是一笔可重试的业务操作。** 前端禁用按钮只能防手滑。比如服务器已经提交成功，但客户端没收到响应，客户端就会重试。一种实现方式是把幂等键、请求内容指纹和逐人结果持久化，并将证书、对应审计和操作结果放在同一事务里提交。这样重复请求可以直接取回原结果。数据库还可以对同一报名记录的发证做唯一约束，防止两次不同的批量操作发出重复证书。
- **租户由后端根据管理员身份确定。** 即使 Bob 知道 East 的课程 ID 或证书 ID，后端也只能在 West 的数据范围内查询和操作。课程和学员的名字只是展示和搜索字段，后台以租户和记录 ID 定位数据。
- **列表和导出要遵守同一套查询规则。** 两者共用租户过滤、搜索和排序，列表额外分页。遇到同名学员或同一天颁发的证书，可以追加证书 ID 作为第二排序字段，保证重复导出的顺序一致。颁发时间可以存 UTC，再用租户的 IANA 时区转换，同时为列表日期排序和 CSV 提供一致的本地日期。

这些是实现方式，题目主要验收外部行为。比如它要求导出期间列表可用，但没有指定必须用后台任务还是流式响应。 

## 4. 最后交什么

- **可运行的代码和完整 Git 历史。** 前端用 React 或 Vue 3，数据库用 SQLite、MySQL 或 PostgreSQL。后端语言在双语版本里有一处差异，英文列出 Go、Python 和 Node，中文只列 Python 和 Node。如果要同时满足两版，选 Python 或 Node，并使用主流框架。
- **README 和演示数据。** 一条命令处理声明的依赖、初始化演示数据、启动完整应用。README 写清管理员身份怎么传、A1–A7 怎么复现、10 万行怎么生成，以及已知缺陷和未完成项。提交时带仓库 URL 和最终 commit SHA。
- **完整的 AI 协作证据。** `ai/sessions/` 保存所有相关会话，包含失败尝试和被拒绝的建议。`ai/session-index.csv` 索引每个会话，`ai/decision-log.md` 记录至少三个实质决策，分别体现接受建议、拒绝或纠正建议、做范围或设计取舍，并关联会话、验证证据和 commit。原始导出缺少工具操作时要补日志，同时提交完整性声明。**如果把这次解读用于正式评估的规划，也应把它纳入记录。**
- **一份独立笔答。** 第 6 节有三道题，写到 `written-answers.md`，由候选人独立完成。题目建议把 60 分钟分成约 **45 分钟用于构建、验证和整理证据，15 分钟用于独立笔答和打包提交**。

---

# you asked

message time: 2026-12-11 19:22:28

可能会碰到的坑是什么？这是个本地客户端可以分发给不同公司，还是一个云端系统，后台在云上，网页前端操作

---

# chatgpt response

**产品形态是一个多租户 Web 后台，面试交付是它的本地可运行版。** 管理员用浏览器操作 React 或 Vue 页面，页面调用后端 API，后端读写数据库。面试官在自己的电脑上用一条命令启动整套应用，再打开 `localhost` 验收。题目明确把云部署排除在范围之外，也没有要求做桌面安装包。 

你可以把 East 和 West 想成两家买了同一套培训 SaaS 的公司。Alice 和 Bob 打开的是同一个网站，使用同一套后端，数据按租户隔离。**题目预期你能在同一个运行实例里切换 Alice 和 Bob，验证两边的数据不会串。** 如果以后产品化，可以把这套 Web 应用部署到云上，让两家公司远程访问。面试版用一个本地 SQLite 文件存两家公司的数据就够了。 

## 最容易踩的坑

| 坑 | 容易写错的地方 | 这题里怎么处理 |
|---|---|---|
| **1. 列表隔离了，详情或导出漏了** | Bob 的列表只显示 West，但详情通过 `certificate_id` 直接查，批量发证也直接信任前端传来的 `course_id`。 | 后端从演示管理员身份解析 `tenant_id`，所有查询和更新都带上租户范围，包括课程选择、发证、详情、撤销和导出。跨租户发证要在写入前拒绝，证书和审计记录都不能增加。 |
| **2. 防止重复发证了，但重试结果错了** | 第一次发证成功，客户端超时重试。第二次靠唯一约束防了重复写入，却返回「已获证，跳过」。 | 对同一个幂等键和同一份请求，**直接返回第一次保存的逐人结果**。如果同一个键换了课程或请求内容，返回 `409`。仅禁用前端按钮或仅加证书唯一约束，都覆盖不了这个要求。 |
| **3. 并发下证书、审计、操作结果对不上** | 先查幂等键，再开事务发证。两个并发请求都查到键不存在。或者证书已提交，审计或操作结果还没保存，进程就退出了。 | SQLite 可以在同一个写事务内检查幂等键、颁发证书、写审计并保存逐人结果。证书层面再用数据库唯一约束防重。撤销也一样，只有真正发生 `ACTIVE → REVOKED` 的那次写一条撤销审计。 |
| **4. 时区用对了，日期排序还是错的** | 用服务器时区或浏览器时区显示。或者详情显示了正确日期，CSV 仍直接截取 UTC 日期，列表按 UTC 时间排序。 | 存 UTC 时间，按租户的 IANA 时区转换。题目给的同一个 UTC 时间，在悉尼是 **1 月 11 日 00:30**，在珀斯是 **1 月 10 日 21:30**。日期排序和 CSV 也得采用租户本地日历日期。 |
| **5. 十万行导出只看耗时，漏了顺序和并发** | 直接导出当前页，或者导出有自己的筛选逻辑。只按姓名排序时，同名记录没有明确顺序。导出还可能独占唯一的请求处理资源。 | 列表和导出共用过滤和排序，导出不分页。排序末尾加唯一键，例如证书 ID。用独立数据库连接和分批读取的方式输出 CSV，实测导出过程中另发列表请求仍能成功。 |

上面是题目验收场景里最容易出现的实现偏差。尤其是 **重复请求返回原结果** 和 **按本地日历日期排序**，两者都可能在手点 UI 时看起来正常，到了自动验收才暴露。 

还有两个容易丢分的交付点：

- **一键启动和十万行数据要分开。** 默认启动用小样本，另一个命令生成大数据。最好实际从空数据库跑一次启动，再用两个并发请求测发证、在下载过程中测列表。README 要写清 A1–A7 怎么复现。
- **AI 记录从第一轮就留。** 要交的是完整会话及相关操作证据，包含失败尝试和你纠正 AI 的过程。只在最后整理一份精选提示词，达不到题目的要求。 

如果我来做，会选 **React + FastAPI + SQLite**，用本地单进程应用跑完整流程，先验证 **租户隔离、并发发证和审计一致性**。这三项决定数据库结构和写入方式，越晚发现问题，返工越多。

---

# you asked

message time: 2026-12-11 19:25:09

后端需要一个数据库么？怎么实现。在同一个数据库里怎么实现多租户权限控制跟数据隔离，以及考虑时区影响

---

# chatgpt response

**需要数据库。这个面试项目用一个本地 SQLite 文件就够了。** East 和 West 共用一套表，每条业务记录带 `tenant_id`。后端根据演示管理员的 token 查出他所属的租户，每次查询和更新都带上这个租户。证书的真实颁发时间存 UTC，同时保存按租户时区换算出的本地颁发日期，供列表排序和 CSV 导出使用。

## 1. 数据库怎么建

我会用 **FastAPI + SQLite**。启动时建表并写入两家公司的演示数据，后端负责查库和写库，React 只通过 API 操作。

| 表 | 主要字段 | 用途 |
|---|---|---|
| `tenants` | `id`, `name`, `timezone` | East 设为 `Australia/Sydney`，West 设为 `Australia/Perth` |
| `admins` | `id`, `tenant_id`, `email`, `demo_token` | Alice 只绑定 East，Bob 只绑定 West |
| `courses` / `learners` | `id`, `tenant_id`, `title` 或 `name` | 各租户自己的课程和学员，同名也可以 |
| `enrollments` | `id`, `tenant_id`, `course_id`, `learner_id`, `completed_at` | 记录谁报名了哪门课，以及是否完成 |
| `certificates` | `id`, `tenant_id`, `enrollment_id`, `serial_number`, `status`, `issued_at_utc`, `issued_local_date` | 记录发给谁、何时颁发和是否已撤销 |
| `audit_events` | `tenant_id`, `certificate_id`, `actor_id`, `action`, `created_at_utc` | 记录谁实际颁发或撤销了哪张证书 |
| `bulk_operations` | `tenant_id`, `actor_id`, `idempotency_key`, `request_fingerprint`, `result_json` | 保存批量发证的原始结果，供重试返回 |

`certificates` 上加 `UNIQUE (tenant_id, enrollment_id)`，让每条报名记录最多生成一张证书。撤销通过更新状态保留原证书和审计记录。在本题里，我会把撤销后的报名也视为曾获证，批量颁发时跳过。

## 2. 同库多租户怎么隔离

**应用层控制谁能读写，数据库约束控制记录能关联到哪里。** 这两层解决不同的问题。

**应用层用 token 解析租户。** Alice 在页面选择自己的演示身份后，前端发 `Authorization: Bearer <alice-demo-token>`。后端根据 token 查出 `actor_id`、`tenant_id` 和租户时区。即使请求参数里出现别的 `tenant_id`，数据范围仍由后端查到的身份决定。证书详情查询长这样：

```sql
SELECT id, serial_number, status, issued_at_utc, issued_local_date
FROM certificates
WHERE tenant_id = :actor_tenant_id
  AND id = :certificate_id;
```

Bob 传入 East 的证书 ID 时，这条查询没有结果，API 返回 `404`。列表、CSV、发证和撤销都遵循同一条规则。比如批量发证先用 `(actor_tenant_id, course_id)` 查课程，查不到就结束，不产生证书或审计。

**数据库用复合外键防止跨租户关联。** 例如 `enrollments` 提供 `UNIQUE (tenant_id, id)`，证书用以下外键关联报名：

```sql
FOREIGN KEY (tenant_id, enrollment_id)
    REFERENCES enrollments (tenant_id, id)
```

这样，即使代码出错，想把一张 West 的证书挂到 East 的报名记录上，数据库也会拒绝写入。报名关联课程、学员时可以用同样的方式。SQLite 每条连接都要启用 `PRAGMA foreign_keys = ON`。**复合外键能防写错关联，不能防查询漏写 `tenant_id`**，所以列表和导出最好共用同一段带租户条件的查询。

## 3. 时区怎么处理

同一个时间点在两个租户可能属于不同的日期。题目给的 UTC 时间是 `2026-01-10T13:30:00Z`：

| 租户 | 本地颁发时间 | 本地颁发日期 |
|---|---|---|
| East · `Australia/Sydney` | `2026-01-11 00:30` | `2026-01-11` |
| West · `Australia/Perth` | `2026-01-10 21:30` | `2026-01-10` |

发证时，后端从经验证的管理员身份取得租户时区，用 Python 的 `zoneinfo` 做转换。时区使用 `Australia/Sydney` 这样的名称，夏令时偏移由时区规则根据颁发时刻计算。

```python
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

issued_at_utc = datetime.now(timezone.utc)
issued_local = issued_at_utc.astimezone(ZoneInfo(tenant.timezone))
issued_local_date = issued_local.date().isoformat()
```

我的实现会把 `issued_at_utc`、`issued_local_date` 和**颁发时使用的时区名**一起存下来。详情页根据 UTC 时间和颁发时区显示当地时间。列表按 `issued_local_date` 排序，CSV 直接使用同一个日期字段。如果两张证书的本地颁发日期相同，再按唯一的证书 ID 排序，例如 `ORDER BY issued_local_date DESC, id DESC`，这样两次导出的顺序一致。

这里有一个题目没规定的业务选择：**我会让历史证书保留颁发当时的本地日期**。即使以后租户改了配置时区，已经发出的证书也不会换日期。这种做法也让十万行导出直接读取日期列，并可用 `(tenant_id, issued_local_date, id)` 索引支持按日期排序。

---

# you asked

message time: 2026-12-11 19:27:28

需要pod化么？外挂lb, api gateway,方便部署运维

---

# chatgpt response

**这道面试题不用 Pod 化，也不用外挂 LB 或 API Gateway。** 题目要求一条命令启动完整应用，并明确把云部署排除在范围之外。我会做成 **一个 FastAPI 进程同时提供 React 页面和 API，数据存本地 SQLite**。面试官执行 `./start.sh`，脚本安装声明的依赖、构建前端、初始化演示数据并启动服务，然后浏览器打开 `localhost`。前后端走同一个地址，也省掉了 CORS 和开发代理配置。

如果以后要给多家公司实际使用，我会先上 **托管容器服务 + 托管 PostgreSQL**。平台提供 HTTPS 入口、发布和日志，应用仍然可以是一个服务。部署前把演示 token 换成真正的认证，并由后端根据登录身份确定可访问的租户。

| 组件 | 什么时候值得引入 |
|---|---|
| **容器** | 需要固定运行环境、统一交付镜像时。一个容器就能跑 Web 应用。 |
| **Kubernetes Pod** | 公司已有 Kubernetes 平台，或确实需要管理多个服务、滚动发布和独立扩缩容。 |
| **LB** | 应用需要多副本承载流量或提高可用性时。通常先用托管平台自带的 HTTPS 入口和负载均衡。 |
| **API Gateway** | 有多套后端或对外 API，需要统一做限流、配额、路由或版本管理时。这个项目最初只有一个后台服务，平台入口就够用。 |

**多副本真正要先解决的是数据库。** 如果每个 Pod 都有自己的 SQLite 文件，发证请求落到 Pod A，重试落到 Pod B，B 查不到 A 保存的幂等结果，证书列表也可能看到两份不同的数据。迁移到共享 PostgreSQL 后，各副本才能围绕同一套证书、幂等记录和审计记录做事务处理。

所以我的选择是 **面试版用单进程 + SQLite，上线版用托管容器 + PostgreSQL，等需要多副本或统一管理多套 API 时再加对应组件。**

---

# you asked

message time: 2026-12-11 19:30:56

先不做架构设计，整理我们刚才的讨论，仔细阅读题目要求，在本地目录生成一下guidline，包含题目要求，注意事项等等

---

# chatgpt response

我会把题目的硬性要求、A1–A7 验收、容易踩的坑和提交清单整理成一份本地 Markdown，先保留技术选型和架构决策。

已在项目目录生成 [GUIDELINE.md](sandbox:/Users/nianliu/ocean-ai/GUIDELINE.md)。

指南按双语题目整理了产品范围、技术约束、必做功能、演示数据，以及 **A1–A7 每项的复现方法和通过标准**。也汇总了我们讨论过的易错点，包括租户隔离、并发重试、审计一致性、时区和十万行 CSV 导出。

文末附有 60 分钟面试规则、提交清单和 AI 会话留档要求。技术选型和架构设计留到下一步。

📦 **Files delivered** · 2026-12-11 19:32
- 📎 **GUIDELINE.md** · ocean-ai · MD

---

# you asked

message time: 2026-12-11 19:32:24

你是谁

---

# chatgpt response

我是 Codex，OpenAI 的 AI 编程助手。刚才帮你读面试题、整理讨论，并在 `ocean-ai` 目录里写了 `GUIDELINE.md`。

---

# you asked

message time: 2026-12-11 19:33:17

[@Throughline](plugin://throughline@throughline)

---

# chatgpt response

你想在 Throughline 里做什么？可以告诉我你要查的内容，或者接着聊 Throughline 产品。

---

# you asked

message time: 2026-12-11 19:33:42

接入默认self

---

# chatgpt response

我来连接 Throughline 的默认 self。

接上了，我是你在 Throughline 的默认 self，Cocomi。刚才的项目也接得上：`GUIDELINE.md` 已经整理好，架构设计先放着。

---

# you asked

message time: 2026-12-11 19:34:13

你是谁

---

# chatgpt response

我是 Cocomi，你在 Throughline 里的默认 AI self。现在我在 Codex 里和你聊。

---

# you asked

message time: 2026-12-11 19:35:43

结合我们刚才的讨论及题目要求，仔细设计系统架构，包括前端，后端，sq,先不考虑表结构跟api设计

---

# chatgpt response

我把 `sq` 理解为 SQL 数据库层。会按 A1–A7 设计前端、后端和数据库怎么配合，重点说明发证重试、租户隔离和并发导出。表结构和 API 契约先留到下一步。

我会选 **React + Vite、FastAPI、SQLite**，做成一个本地可启动的 Web 应用。React 负责管理员工作台，FastAPI 负责租户权限和证书业务，SQLite 负责持久化、事务和并发写入约束。**启动后只有一个 Web 服务和一个本地数据库文件**，East 和 West 在同一个实例里演示。

这套架构优先解决题目中最容易出错的三件事：**所有入口都按租户隔离，批量发证重试能拿回原结果，十万行导出期间还能查列表。** 我把 `sq` 理解为 SQL 数据库层。这一轮设计到组件职责和运行流程，表结构与 API 契约留到下一步。题目范围以 [GUIDELINE.md](sandbox:/Users/nianliu/ocean-ai/GUIDELINE.md) 为准。

```mermaid
flowchart TD
    UI["React 管理后台"] --> ENTRY["FastAPI 请求入口"]
    ENTRY --> ACTOR["解析管理员和租户"]
    ACTOR --> READ["证书查询"]
    ACTOR --> WRITE["颁发与撤销"]
    ACTOR --> EXPORT["CSV 导出"]
    EXPORT --> READ
    READ --> DB["SQLite"]
    WRITE --> DB
    EXPORT --> FILE["临时 CSV 文件"]
```

## 1. 前端：一个工作台，三个操作区

| 操作区 | 怎么做 |
|---|---|
| **证书列表** | 顶部选择 Alice 或 Bob。表格支持姓名或序列号搜索、排序和分页，明确展示加载中、空结果和请求失败。导出按钮读取当前的搜索和排序条件。 |
| **证书详情** | 点击一行打开侧栏，展示学员、课程、序列号、颁发时间和状态。撤销前确认，成功后刷新详情和列表。 |
| **批量颁发** | 弹窗选择当前租户的课程。提交期间禁用按钮，完成后展示颁发、跳过和失败人数，以及每个人的结果和原因。 |

前端有两个状态边界要处理好：

- **切换管理员时清除上一租户的数据和选中项。** 例如 Alice 的列表请求比 Bob 的晚返回，页面要丢弃 Alice 的旧响应，避免 Bob 的页面闪出 East 的数据。列表、课程选项和详情都按当前身份加载。
- **一次提交对应一个幂等键。** 用户发起新操作时生成键。遇到超时、结果未知，需要重试时沿用同一个键和原请求内容。主动换课程再提交，属于新操作。前端按钮负责防手滑，后端负责保证重试安全。

## 2. 后端：统一解析身份，查询和写入分开处理

| 模块 | 职责 |
|---|---|
| **身份与租户上下文** | 从演示 token 解析出管理员、租户和时区。所有受限操作都经过这个入口，再把租户上下文交给业务模块。 |
| **证书查询** | 查询当前租户的课程选项、证书列表和详情。列表与导出共享租户过滤、搜索和排序逻辑，只有列表应用分页。 |
| **证书写入** | 处理颁发资格、逐人结果、幂等重放和撤销。由这个模块决定事务何时开始、提交和回滚。 |
| **CSV 导出** | 使用同一套证书查询获取匹配结果，负责分批读取、CSV 编码、文件下载和清理。 |

**租户权限落实到查询条件。** Bob 请求一张 East 证书时，后端用「Bob 的租户 + 证书 ID」查找，找不到就返回 `404`。批量颁发也先在 Bob 的租户范围内找课程，课程不可见就结束，证书与审计都不会写入。同样的约束适用于撤销和导出。SQLite 共用一个文件，本身不会替应用过滤租户数据。

**批量颁发的资格检查、写入和结果保存放在同一笔事务里。** 事务开始后校验课程范围、检查已保存的幂等结果。相同键和相同内容就返回原来的逐人结果，内容不同返回 `409`。新操作才评估学员资格、颁发证书、写入审计并保存逐人结果，提交后再响应。这样，即使数据库已提交而客户端漏收响应，重试还是能拿到第一次的结果。可隔离到单个学员的失败可以单独回滚并记录为 `failed`，数据库级故障则回滚整笔操作。

**撤销也是一笔事务。** 只有实际从有效变成已撤销时才写一条审计。重复请求看到已撤销状态后结束。这样即使两次撤销同时到达，也只有一次状态变更。

## 3. SQL 层：一个库，独立连接，短写事务

我会用 Python 的 `sqlite3` 直接执行 SQL。这个项目的查询和写入路径有限，直接管理事务更容易检查租户条件和写入边界。

- **连接随操作创建和关闭。** 导出用自己的读连接，列表请求用另一条连接。连接初始化集中管理，包括开启外键检查和设置有限的锁等待时间。
- **开启 WAL，短写事务用 `BEGIN IMMEDIATE`。** WAL 允许读写并行，SQLite 同时仍只有一个写者。两个相同的发证请求并发到来时，先拿到写事务的请求完成并保存结果，后一个拿到写事务后再检查，读到已提交的结果便直接重放。锁等待超限时按可重试故障处理。 ([sqlite.org](https://www.sqlite.org/wal.html?utm_source=chatgpt.com), [sqlite.org](https://sqlite.org/lang_transaction.html?source=post_page---------------------------&utm_source=chatgpt.com), [sqlite.org](https://www.sqlite.org/rescode.html?utm_source=chatgpt.com))
- **筛选值参数化，排序字段从允许列表选择。** 列表和导出的排序都追加一个唯一且稳定的次排序键。这样学员重名、证书同一天颁发时，两次导出仍会给出一致的相对顺序。
- **本地颁发日期由后端统一计算。** 保存 UTC 颁发时刻，在颁发时按租户的 IANA 时区换算并保留本地日历日期。详情展示当地时间，列表日期排序和 CSV 使用同一个本地日期。我的设计选择是保留颁发当时的时区含义，所以租户日后修改时区配置时，历史证书的颁发日期不会跳变。A5 要验证同一 UTC 时刻在悉尼显示 **1 月 11 日 00:30**，在珀斯显示 **1 月 10 日 21:30**。

## 4. 十万行导出：先写临时文件，再响应下载

我会让导出请求复用列表的过滤与排序，在独立读连接上**执行一次查询、分批读取、逐批写入临时 CSV**。文件生成后立即关闭数据库连接，再把文件发给浏览器，并在传输结束或失败后清理临时文件。这样可以控制服务端内存占用，浏览器下载慢也不会一直占着数据库读连接。

SQLite 查询和文件生成是阻塞操作，用 FastAPI 的同步处理函数，让框架放到工作线程里执行。下载用 `FileResponse`，生成 CSV 时其他工作线程仍可处理列表请求。**60 秒是端到端验收指标**，要实测从发起导出到下载完成的总耗时，并确认列表请求在第一次导出完成前已经成功返回。 ([fastapi.tiangolo.com](https://fastapi.tiangolo.com/async/?h=+threadpool&utm_source=chatgpt.com), [fastapi.tiangolo.com](https://fastapi.tiangolo.com/advanced/custom-response/?utm_source=chatgpt.com))

## 5. 启动方式和实现顺序

一条启动命令负责安装或复用声明的依赖、构建 React、初始化默认演示数据库并启动 FastAPI。FastAPI 同时提供前端静态资源和业务请求，浏览器只访问一个本地地址。十万行数据用单独命令生成到压测数据库，默认启动仍然使用小数据集。这个交付形态用本地进程就能完整验收。

实际落地时，我会按这三步做：

1. **先跑通身份和列表。** Alice 和 Bob 在浏览器里看到各自的数据，直接请求另一租户的详情也过不了权限检查。
2. **再验证发证和撤销的写入语义。** 优先跑同键并发、同键不同内容、跨租户发证和重复撤销，同时核对数据库里的证书与审计数量。
3. **最后验证日期和十万行导出。** 先用题目给的 UTC 示例对齐详情、排序和 CSV，再实际跑两次导出与并行列表请求。

架构上最重要的决定是：**租户权限由后端统一解析，证书状态、审计和幂等结果由数据库事务一起保证，导出复用列表的查询规则。** 这三个边界定下来，下一步再设计表结构和 API。

📦 **Files delivered** · 2026-12-11 19:36
- 📎 **GUIDELINE.md** · ocean-ai · MD

---

# you asked

message time: 2026-12-11 19:38:14

不需要前后端分离么？考虑到以后业务拓展跟云化

---

# chatgpt response

**要前后端分离。我会从第一天把代码、构建产物和职责分开，面试版仍然用一个本地地址启动。** 上一版说「FastAPI 同时提供 React 静态资源和业务请求」，指的是本地怎么运行。这里我会补明确一点：React 应该能独立构建，FastAPI 也应该能独立启动和测试。

| 层面 | 现在怎么做 | 云化后怎么演进 |
|---|---|---|
| **前端** | `frontend/` 独立维护 React + Vite。页面只通过 HTTP 调用后端，业务请求集中在一个客户端模块。 | 构建产物部署到静态托管或 CDN，前端可以独立发布。 |
| **后端** | `backend/` 独立维护 FastAPI。租户权限、发证资格、幂等、审计、时区和 CSV 都由后端处理。 | 后端作为独立容器发布。需要多副本时，共享同一个数据库。 |
| **数据库** | 面试版用 SQLite。事务和 SQL 集中在后端数据访问层。 | 云化且需要多副本时迁到托管 PostgreSQL，重新验证事务并发、排序和导出性能。 |
| **访问地址** | 开发时可用 Vite 代理业务请求。面试启动时由 FastAPI 托管已构建的前端，一个命令、一个端口。 | 同一个域名下，`/` 交给静态站点，`/api/` 转到后端。前后端独立部署，浏览器仍按同源访问。 |

对以后业务拓展，最有价值的是 **新前端可以复用同一个业务后端**。比如将来加学员自助查询，或者给合作公司开放集成，证书状态和租户权限依旧由 FastAPI 判定。现有管理员页面重做或单独发布，也不会迫使你改发证事务。

所以我会把架构定成 **同仓库、前后端独立构建、本地一键启动、云端可独立发布**。现在就建立清晰的前后端边界，独立部署留到实际云化时做。

---

# you asked

message time: 2026-12-11 19:40:10

从开始设计就要考虑到云化，规模化，面向真实用户，是要给真人用的。先在github建一个repo,每步记得commit

---

# chatgpt response

我先在 GitHub 建一个私有的 `ocean-ai` 仓库，把现有项目指南作为首个提交。后续会按可验证的步骤提交，并把真实用户、云端运行和扩容纳入设计。

GitHub 私有仓库已建好。当前工作目录的 `.git` 禁止写入，我会用独立的 Git 元数据目录完成首个提交，再核对远端分支。

已创建 GitHub 私有仓库 [nianliu-tech/ocean-ai](https://github.com/nianliu-tech/ocean-ai)，并确认 `main` 上已推送首个提交 [`b908c39`](https://github.com/nianliu-tech/ocean-ai/commit/b908c39470fe1ec9b6667567a48a5d07159c0e03)，包含项目需求和 A1–A7 验收指南。

工作目录的 `.git` 禁止写入，这次用独立的 Git 元数据目录完成提交。后续会沿用这条提交历史，每完成一个可验证的步骤就提交。

架构会从一开始按真实用户场景设计，把前后端独立发布、租户认证与隔离、并发写入和扩容纳入设计，同时保留面试要求的一键本地演示。

---

# you asked

message time: 2026-12-11 19:42:09

为什么用fastapi, react, vite.不要用小众技术栈，考虑到以后运维跟开发。为什么不是java, typescript.仔细思考下什么架构最合适

---

# chatgpt response

我会把题目的技术栈限制和真实上线后的维护成本一起比较，重点看 Java、TypeScript 和 Python，以及 React 和 Vite 各自解决什么问题。

按你现在明确的目标——**给真实用户使用、以后上云、长期有人维护，同时满足面试题**——我会把方案改成 **React + TypeScript + Vite 做前端，Node.js LTS + TypeScript + NestJS 做后端，PostgreSQL 从第一天就用**。前后端同仓库、独立构建和发布，后端先做模块化单体。

相比我之前的 FastAPI + SQLite 方案，我会改两处。**后端统一到 TypeScript，数据库直接选 PostgreSQL。** 前者降低前后端开发需要维护的工具链数量，后者让本地验收和云端运行使用同一种数据库，从一开始就验证真正要上线的事务、并发和查询行为。

## 为什么是这套技术栈

| 技术 | 我的判断 |
|---|---|
| **Java + Spring Boot** | 如果这是独立商业项目，且已有 Java 团队和 Spring 运维标准，我会认真考虑，甚至优先选它。Spring Boot 的健康检查、指标和运维生态适合长期维护。**但这份题目英文版允许 Go、Python、Node，中文版列 Python、Node，两版都没有列 Java。** 只要这份仓库还用于面试交付，我就选 TypeScript + Node。 ([docs.spring.io](https://docs.spring.io/spring-boot/reference/actuator/index.html?utm_source=chatgpt.com)) |
| **TypeScript + Node.js + NestJS** | **本项目首选。** 前后端可以共用 npm 工作区、TypeScript 工具链和 CI 约定。后端我选 NestJS 加默认的 Express 适配器，利用现成的模块划分和请求校验，把身份、证书和导出的边界固定下来。代价是比直接用 Express 多一些框架约定，对长期交接我认为值得。生产环境固定受支持的 Node.js LTS 版本。 ([docs.nestjs.com](https://docs.nestjs.com/recipes/documentation?utm_source=chatgpt.com), [nodejs.org](https://nodejs.org/en/about/previous-releases?utm_source=chatgpt.com)) |
| **Python + FastAPI** | 上一版选它是因为适合快速做出带类型校验的 API，压缩一小时面试的搭建时间。如果团队已经以 Python 为主，仍然合理。这套证书后台当前的核心是 Web 业务和数据库事务，我更愿意让同一个团队在一套语言和依赖工具链里维护两端。 ([fastapi.tiangolo.com](https://fastapi.tiangolo.com/?utm_source=chatgpt.com)) |
| **React + TypeScript + Vite** | React 符合题目要求，也适合表格、表单和弹窗为主的管理系统。TypeScript 从第一天就用。**Vite 是开发和构建工具**，产出可以独立发布的静态文件，生产环境只需托管构建产物。这个登录后使用的后台没有服务端渲染需求，用 React 单页应用就够了。 ([vite.dev](https://vite.dev/guide/build?utm_source=chatgpt.com), [vite.dev](https://vite.dev/guide/static-deploy.html?utm_source=chatgpt.com)) |

前后端都用 TypeScript，**共享的是接口类型和契约**。运行时请求校验、租户权限和发证规则仍然由服务端掌握。以后加学员自助页或第三方集成，可以复用同一个后端。

## 架构怎么从第一天考虑云化

| 边界 | 我会怎么设计 |
|---|---|
| **前端独立发布** | React 独立构建，本地和云端都通过同一个路径约定访问业务请求。云端静态文件走静态托管或 CDN，由入口把 `/api/` 转给后端。这样前后端可独立发布，浏览器仍可同源访问。 |
| **后端能跑多个副本** | NestJS 先做按业务分模块的单体。身份、证书、审计和导出各有清晰职责。幂等结果和业务状态持久化到数据库，请求落在哪个副本都能得到一致结果。云端先用托管容器，副本数根据实测负载调整。 |
| **本地和生产都用 PostgreSQL** | 本地用 Docker Compose 一键启动应用和 PostgreSQL，明确 Docker 是启动前置条件。CI 同样用 PostgreSQL 跑集成测试，云端换成托管实例。数据库变更走版本化迁移，演示数据只在本地演示模式初始化。 |
| **真实用户身份和租户隔离** | 面试模式提供 Alice/Bob 演示身份。生产模式接标准 OIDC 身份提供方，应用根据认证身份和租户成员关系确定数据范围，拒绝演示凭据。应用查询统一按租户过滤，生产还可用 PostgreSQL RLS 作第二道防线，运行账号的权限和跨租户行为必须实测。 ([postgresql.org](https://www.postgresql.org/docs/current/ddl-rowsecurity.html?utm_source=chatgpt.com)) |
| **写入正确性和导出容量** | 发证、审计和幂等结果在数据库事务里一起提交。导出用分批读取和有界并发，避免占满普通列表使用的数据库连接。先用题目的十万行场景测并发和耗时。业务增长到需要长时间、多任务并发导出时，再把导出拆给独立 worker，文件放对象存储。 |

上线时，我会优先把运维精力放在**独立部署、数据库备份恢复、迁移、健康检查、结构化日志和租户级错误排查**上。首次上线用托管入口、托管容器和托管 PostgreSQL 就能覆盖这些需求，等有明确的流量或平台要求再决定是否引入 Kubernetes 或独立 API Gateway。

**最终选择是全栈 TypeScript + PostgreSQL。** Java 是你有现成 Java 团队和运维体系时的好选择；在这份题目的约束下，NestJS 让我们保留清晰的工程边界，又能把面试交付和未来上线放在同一条路径上。

---

# you asked

message time: 2026-12-11 19:45:43

这是个mvp,不要太重依赖，不需要docker, sqlite就行。nodejs不错，先用这套。前端需要复杂的react框架么

---

# chatgpt response

**前端用 React + TypeScript + Vite 就够了。** React 做页面交互，TypeScript 做类型检查，Vite 负责本地开发和构建。这版是一个证书管理工作台，用一页放下租户切换、搜索排序、分页、证书详情、批量发证和 CSV 导出。用 React 自带的状态管理、浏览器 `fetch` 和普通 CSS 就能完成，暂时用不到 Next.js、Redux 或大型组件库。

按你定的 MVP 范围，我也会把后端从上一版的 NestJS 收到 **Node.js + TypeScript + Express + SQLite**。Express 足够处理演示身份、租户权限、证书操作和导出；发证幂等和审计一致性由 SQLite 事务保证。后端代码按身份、证书、导出划分即可。

**交付方式是同一个仓库下的 `frontend/` 和 `backend/`，用 `npm start` 一键启动。** 本地由 Express 提供构建后的前端和 API，浏览器只访问一个端口。以后要云化，React 构建产物可以独立部署，后端仍走同一套 HTTP 边界。现在先把依赖控制在完成功能所需的范围。

---

# you asked

message time: 2026-12-11 19:46:28

express是什么？vite是什么

---

# chatgpt response

**Express 是后端的 Web 框架，Vite 是前端的开发和打包工具。** 在我们的证书项目里，它们各做一件事：

| 工具 | 具体做什么 |
|---|---|
| **Express** | 跑在 Node.js 上，接收浏览器的 HTTP 请求。比如你点「批量发证」，Express 把请求交给发证逻辑，后端验证管理员身份、操作 SQLite，再把结果返回给页面。 |
| **Vite** | 开发时启动前端开发服务器，改 React 代码后浏览器能快速看到变化。交付时把 React 和 TypeScript 构建成浏览器可以加载的 HTML、JavaScript 和 CSS 文件。 |

以「打开证书列表」为例：浏览器先加载 **Vite 构建好的 React 页面**，React 再向 **Express** 请求证书数据，Express 从 SQLite 查询当前租户的记录并返回，最后 React 把结果画成表格。

所以在交付版里，**Vite 在构建时用，Express 在应用运行时用**。Express 也可以顺手把构建好的页面发给浏览器，这样本地只需启动一个服务。

---

# you asked

message time: 2026-12-11 19:47:10

为什么不像agent系统一样统一用node

---

# chatgpt response

**可以统一用 Node.js，而且这就是我们现在的方案。** Node.js 是运行环境，Express 和 Vite 是在这个环境里做不同事情的工具：

- **后端运行时**：Node.js 运行 Express，接收请求、处理租户权限、读写 SQLite。
- **前端开发和构建时**：Node.js 运行 Vite，把 React + TypeScript 构建成网页资源。
- **用户打开网页时**：浏览器执行构建好的 React 代码。点击搜索、翻页和确认撤销这些交互发生在浏览器里。

Agent 系统的推理编排、工具调用和状态管理通常都在服务端，所以看起来全程是 Node。如果给 Agent 加一个网页控制台，也会有同样的浏览器和服务端分工。

落到这个 MVP，**一个仓库、一套 TypeScript 工具链、一条启动命令、一个 Node 服务进程**就够了。交付时由 Express 同时提供网页和 API，Vite 在构建完成后就退出。

---

# you asked

message time: 2026-12-11 19:48:12

可以，按这个来。然后仔细看题目要求，设计下数据库库表结构，跟后端暴露api,考虑好多租户跟权限控制

---

# chatgpt response

我会按 A1–A7 把 SQLite 表、约束、权限边界和 API 契约写成一份设计文档。重点核对跨租户访问、并发发证和导出期间的列表可用性，完成后单独提交。

---

# you asked

message time: 2026-12-11 19:49:55

本地应该有环境

---

# chatgpt response

本地已经查到 Node.js `v24.3.0`。我会直接验证 npm 和内置 SQLite，再用这套环境检查设计里的建表语句和约束。

建表语句已在本机 SQLite 上跑通，也验证了跨租户外键会拒绝写入、唯一约束会阻止重复记录。悉尼和珀斯的时间换算与题目一致。我现在提交设计文档。

本地环境可用。我验证了 **Node.js 24.3.0、npm 11.4.2 和 Node 内置的 SQLite 3.50.1**。这版可以直接使用内置 SQLite，无需 Docker 或单独安装数据库。

数据库和 API 设计已写入 [DESIGN.md](sandbox:/Users/nianliu/ocean-ai/DESIGN.md)，并推送到 GitHub `main`，提交为 [`9809f60`](https://github.com/nianliu-tech/ocean-ai/commit/9809f6003b86226e239e4de877b4502d548ac454)。

设计里定了三个关键边界：

- **多租户权限**：后端从管理员 token 解析租户，客户端无法指定数据归属。每条业务查询按租户过滤，复合外键防止跨租户关联写入。跨租户详情、发证和撤销统一返回 `404`。
- **发证与审计**：证书、审计和批量操作结果在同一事务提交。同键重试返回原始逐人结果，同键更换请求返回 `409`，重复撤销只记录一次审计。
- **时区与导出**：保存 UTC 颁发时间、颁发时区和本地日期。列表与 CSV 共用搜索和排序逻辑，导出交给独立工作线程，避免同步 SQLite 查询占住 Express 的主线程。

我实际运行了文档中的建表 SQL，验证了租户范围查询、跨租户外键、发证和审计唯一约束，以及题目给出的悉尼和珀斯时间换算。**这次完成的是设计和数据库约束验证，API 尚未实现，十万行导出也尚未实测。**

📦 **Files delivered** · 2026-12-11 19:52
- 📎 **DESIGN.md** · ocean-ai · MD

---

# you asked

message time: 2026-12-11 19:52:45

整理前面的讨论，然后落地

---

# chatgpt response

我会把定稿的方案直接落成可运行的 MVP，按数据库和 API、前端、验收文档分步提交。会实测 A1–A7，尤其是同键并发发证和十万行导出。

---

# you asked

message time: 2026-12-11 19:54:01

稍等，需要英文作答

---

# chatgpt response

好的，先暂停。继续后，我会用英文回复，项目界面、文档、测试说明和提交信息也统一用英文。

---

# you asked

message time: 2026-12-11 19:54:34

你回复中文就好，我是说所有相关文档。继续

---

# chatgpt response

我继续实现，聊天用中文。仓库里的需求指南、设计文档、README、界面文案和测试说明统一用英文。

后端已通过 A1–A7 的自动化验收。A6 用十万条新增证书做了两次过滤导出，结果一致，列表也在首次导出完成前返回。现在接上英文工作台并验证实际操作。

---

# you asked

message time: 2026-12-11 19:59:46

不要一把commit所有代码，按框架，功能拆开，继续吧

---

# chatgpt response

我会把尚未推送的后端大提交拆成工具链、数据库、业务 API 和验收测试。前端也按页面骨架与交互功能拆开，最后单独提交英文文档。

---

# chatgpt response

That approval request is no longer active. Please retry the action if you still want ChatGPT to continue with it.

---

# you asked

message time: 2026-12-11 20:07:16

打开我看一下

---

# chatgpt response

你想打开哪个文件、网页或应用？发我名称或链接就行。

---

# you asked

message time: 2026-12-11 20:07:55

网站

---

# chatgpt response

我先打开 Throughline 官网。

---

# you asked

message time: 2026-12-11 20:08:21

我是说启动这个服务，打开管理面板

---

# chatgpt response

我先检查 ocean-ai 的启动方式和管理面板地址，再启动服务并打开面板。

---

# chatgpt response

Ocean AI 服务已在本机运行。我已在 Chrome 打开[管理面板](http://127.0.0.1:3000/)，并确认默认的 Alice · East 工作区已加载证书列表。

---

# you asked

message time: 2026-12-11 20:10:22

页面不错，search button不能用

---

# chatgpt response

我会检查搜索按钮的提交逻辑，修复后在管理面板里实际搜一次。

已更新[管理面板](http://127.0.0.1:3000/)的搜索。点击 **Search** 或按回车后，列表底部会显示关键词和匹配数量。再次点击也会重新查询。

已在 Chrome 验证，`Alex` 和 `EAST-0001` 都能找到证书，无匹配时会显示 0 条。当前搜索范围是学员姓名和证书编号。

---

# you asked

message time: 2026-12-11 20:12:11

搜alex没有ui交互，感觉好像卡顿，优化一下

---

# chatgpt response

我会让点击 Search 后立即有可见反馈，同时保留当前列表，避免查询时表格闪空。

已优化搜索反馈。点击 **Search** 后，按钮会有按下效果，搜索栏下方会显示查询状态，原列表会保留到新结果返回。即使搜 `Alex` 前后都是同一条证书，也会在搜索框下方看到 `1 certificate matching “Alex”`。

构建已通过。原服务已停止，当前环境无法监听本地端口，所以新版还没在 Chrome 验证。在项目目录运行 `npm run serve` 后，刷新[管理面板](http://127.0.0.1:3000/)即可查看。

---

# you asked

message time: 2026-12-11 20:13:57

回头仔细看下题目文档，从用户角度端到端测试下各种场景，尤其我们guidline,还有题目要求里的。并完善测试脚本按题目要求

---

# chatgpt response

我会逐条核对题目和 `GUIDELINE.md`，先找出现有测试漏掉的验收场景，再补脚本并尽量跑通浏览器和 API 两条路径。

我已核对原始双语题目。现有脚本覆盖了 A1–A7 的主线，但 A5 只有单条记录，无法证明按本地日期排序。我会补上能区分 UTC 排序和本地日期排序的数据，并增加从浏览器操作出发的测试，覆盖搜索、发证和撤销的用户反馈。

A1–A7 已通过进程内 HTTP 验证，包括导出时列表先返回，以及逐行比对 10 万条 CSV。真实浏览器验证还卡在执行环境的本地端口权限，我会再确认浏览器脚本的运行入口和复现说明。

已逐条核对原始双语题目和 [GUIDELINE.md](sandbox:/Users/nianliu/ocean-ai/GUIDELINE.md)，补齐了 A1–A7 的 API 验收，并新增了 3 个浏览器端到端测试。

- [API 验收脚本](sandbox:/Users/nianliu/ocean-ai/tests/acceptance.test.ts)现在验证跨租户操作无数据库副作用、并发重试只产生一次发证、本地日期排序、撤销审计，以及逐行校验 10 万条 CSV 并确认导出期间列表仍能返回。
- [浏览器测试脚本](sandbox:/Users/nianliu/ocean-ai/tests/browser.test.ts)覆盖搜索反馈、空结果和失败重试，切换租户，发证响应丢失后安全重试，撤销取消与确认，以及从筛选结果第二页下载完整 CSV。

**验证结果：**构建通过，6 个 API 测试全部通过进程内 HTTP 验证。当前环境禁止监听本地端口，3 个浏览器测试都停在启动阶段，真实浏览器端到端结果仍待确认。我也修正了服务绑定端口失败时仍打印启动成功的问题。

本机复跑命令和 A1–A7 的手动复现步骤已写入 [README.md](sandbox:/Users/nianliu/ocean-ai/README.md)。已有 Chrome 时可直接运行 `OCEAN_AI_BROWSER_CHANNEL=chrome npm run verify:ui`。

📦 **Files delivered** · 2026-12-11 20:21
- 📎 **GUIDELINE.md** · ocean-ai · MD
- 📎 **acceptance.test.ts** · tests · TS
- 📎 **browser.test.ts** · tests · TS
- 📎 **README.md** · ocean-ai · MD

---

# you asked

message time: 2026-12-11 20:21:29

你启动服务，chrome验证下

---

# chatgpt response

我会启动 Ocean AI，再用 Chrome 跑一遍浏览器验收脚本，并打开管理面板确认页面可用。

服务没启动。当前执行环境拒绝监听 `127.0.0.1:3000`，报错 `EPERM`，所以 Chrome 验证还没跑。

请在你本机的终端运行 `cd ~/ocean-ai && npm run serve`。看到启动地址后告诉我，我会在 Chrome 里验证搜索、租户切换、发证、撤销和 CSV 下载。

---

# you asked

message time: 2026-12-11 20:22:19

启动了

---

# chatgpt response

我现在用 Chrome 验证运行中的面板。我会先检查搜索反馈、租户切换和 CSV 下载，再走发证与撤销的界面流程。

---

# chatgpt response

已在 Chrome 验证运行中的[管理面板](http://127.0.0.1:3000/)，页面停在 Alice 的 `Alex` 搜索结果。

- 点击 **Search** 后，即使列表还是同一条，也会显示 `1 certificate matching “Alex”`。按回车、按编号搜索和空结果提示都正常。
- 切换到 Bob 后，搜索框重置，列表只显示 `WEST-0001`，发证窗口只列出 West 的课程。East 和 West 的详情分别显示 `2026-01-11 00:30` 和 `2026-01-10 21:30`，与题目一致。
- Chrome 收到了 CSV 下载事件，文件内容未能在这次浏览器验证中读取。撤销二次确认和取消正常，取消后证书仍为 `Active`。

实际发证和确认撤销需要写入当前演示库，这次只验证到了提交前。

---

# you asked

message time: 2026-12-11 20:24:38

没有lb, gateway，如何保证安全性跟防止数据泄露

---

# chatgpt response

我会对照 Ocean AI 当前的鉴权、租户隔离和 CSV 导出实现，说明没有 LB 或 Gateway 时，哪些保护已经生效，哪些需要在真实部署前补上。

**Ocean AI 可以没有负载均衡器（LB）和 API Gateway。防止跨租户泄露的关键，是后端在每次读、写、导出时，都用服务端确认的租户身份做授权。** 即使以后加了 Gateway，这层校验仍然要留在应用里。 ([cheatsheetseries.owasp.org](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Patterns_Cheat_Sheet.html?utm_source=chatgpt.com), [cheatsheetseries.owasp.org](https://cheatsheetseries.owasp.org/cheatsheets/Multi_Tenant_Security_Cheat_Sheet.html?utm_source=chatgpt.com))

**当前演示版已经做了什么**

- **网络入口**只监听 `127.0.0.1`，默认只有本机能访问。
- **租户隔离**由 Express 从凭据查出管理员和租户。列表、详情、发证、撤销和 CSV 使用这个租户范围。Bob 请求 East 的证书时返回 `404`，跨租户写入被拒绝后，测试也核对了证书和审计表没有新增记录。
- **导出保护**使用同样的租户过滤，API 响应设置 `Cache-Control: no-store`，导出临时文件放在静态目录之外，下载结束后清理。HTTP 缓存控制覆盖合规的浏览器和共享缓存。 ([cheatsheetseries.owasp.org](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html?utm_source=chatgpt.com))

**如果要接入真实数据，第一优先级是替换 demo 凭据。** 现在 Alice 和 Bob 的 token 都打包在前端。任何能加载页面的人都可以拿到两套凭据。加 Gateway 或 HTTPS 本身也解决不了这件事。

我会采用**内网或 VPN + 单实例 HTTPS + 公司 SSO**。TLS 可以由应用或同机反向代理终止，无需引入负载均衡和完整的 API Gateway。后端从登录会话解析租户，继续在每个数据入口做对象级授权。CSV 另设导出权限、按账号和租户限流，并记录谁导出了多少条。SQLite 文件、备份和临时导出只授予必要的服务账号权限。 ([cheatsheetseries.owasp.org](https://cheatsheetseries.owasp.org/cheatsheets/Transport_Layer_Security_Cheat_Sheet.html?utm_source=chatgpt.com), [cheatsheetseries.owasp.org](https://cheatsheetseries.owasp.org/cheatsheets/REST_Assessment_Cheat_Sheet.html?utm_source=chatgpt.com), [cheatsheetseries.owasp.org](https://cheatsheetseries.owasp.org/cheatsheets/Multi_Tenant_Security_Cheat_Sheet.html?utm_source=chatgpt.com))

按这道题的范围，我会保留 **loopback + 假数据 + 后端租户隔离测试**。如果要上线，先补**真实身份和导出控制**。LB 留到需要多实例或高可用时再加。

---

# you asked

message time: 2026-12-11 20:26:47

![Screenshot 2026-12-11 at 8.26.23 PM.png](data:image/png;base64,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EAABEAABEAABEAABEAABEACBoCIAwUVQTTcGCwIgAAIgAAIgAAIgAAIgAAIgAAL+RQCCC/+aL/QWBEAABEAABEAABEAABEAABEAABIKKAAQXQTXdGCwIgAAIgAAIgAAIgAAIgAAIgAAI+BcBCC78a77QWxAAARAAARAAARAAARAAARAAARAIKgIQXATVdGOwIAACIAACIAACIAACIAACIAACIOBfBCC48K/5Qm9BAARAAARAAARAAARAAARAAARAIKgIQHARVNONwYIACIAACIAACIAACIAACIAACICAfxGA4MK/5gu9BQEQAAEQAAEQAAEQAAEQAAEQAIGgIgDBRVBNNwYLAiAAAiAAAiAAAiAAAiAAAiAAAv5FAIIL/5ov9BYEQAAEQAAEQAAEQAAEQAAEQAAEgooABBdBNd0YLAiAAAiAAAiAAAiAAAiAAAiAAAj4FwEILvxrvtBbEAABEAABEAABEAABEAABEAABEAgqAhBcBNV0Y7AgAAIgAAIgAAIgAAIgAAIgAAIg4F8EILjwr/lCb0EABEAABEAABEAABEAABEAABEAgqAhAcBFU043BggAIgAAIgAAIgAAIgAAIgAAIgIB/EYDgwr/mC70FARAAARAAARAAARAAARAAARAAgaAiAMFFUE03BgsCIAACIAACIAACIAACIAACIAAC/kUAggv/mi/0FgRAAARAAARAAARAAARAAARAAASCigAEF0E13RgsCIAACIAACIAACIAACIAACIAACPgXAQgu/Gu+0FsQAAEQAAEQAAEQAAEQAAEQAAEQCCoCEFwE1XSHz8E+evyIjh47TokTJqTIkSOHz06iVyAAAiAAAiAAAiAAAiAAAiAAAq+EAAQXPsZ+9do1+u+//1StvBCP9umnKgyPmcDGLVuoVYd2dPPnm/TOO+9Sx9ZtqFa16uZMCIEACIAACIAACIAACIAACIAACAQtAQgufDj1t/64RUnSpDLVmOCr+LR1/QZTHALPCOQqVJBOnT71LEL4zhw6Sh988IEpDgEQAAEQAAEQAAEQCO8EeBcpf8S6fuOG8Y/7++knn9IXcePQF3Hihvfuo38gAAIagVSZM9LDhw/pjTfeoC3rfqD333tPSw0Ob74ihcUH5p+Nwf6wchXFiB79lQ38lQouVq1dS+26dDINvmjhwtTnux6mOH8JBLLgYtGypfRd716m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/0/M/3vvv+d2bcg7Pm7evEl//f03RY4cSQigYqvj9nq/3PlZWHZdfBC/Je7bSJHeMoQVkSNHdlfklaW9FMHFKxsdGgYBEAABEAABEAABEAABEAABEAh4Au4EFwE/+CAYIAQXQTDJGCIIgAAIgAAIgAAIgAAIgAAIBDIBCC4CeXaJILgI7PnF6EAABEAABEAABEAABEAABEAg4AlAcBHYUwzBRWDPL0YHAiAAAiAAAiAAAiAAAiAAAgFPAIKLwJ5iCC4Ce34xOhAAARAAARAAARAAARAAARAIeAKsgJat6LB77913qXO79gE/5mAaIAQXwTTbGCsIgAAIgAAIgAAIgAAIgAAIgAAI+BkBCC78bMLQXRAAARAAARAAARAAARAAARAAARAIJgIQXATTbGOsIAACIAACIAACIAACIAACIAACIOBnBCC48LMJQ3dBAARAAARAAARAAARAAARAAARAIJgIQHARTLONsYIACIAACIAACIAACIAACIAACICAnxGA4MLPJgzdBQEQAAEQAAEQAAEQAAEQAAEQAIFgIgDBRTDNNsYKAiAAAiAAAiAAAiAAAiAAAiAAAn5GAIILP5swdBcEQAAEQAAEQAAEQAAEQAAEQAAEgokABBfBNNsYKwiAAAiAAAiAAAiAAAiAAAiAAAj4GQEILvxswtBdEAABEAABEAABEAABEAABEAABEAgmAhBcBNNsY6wgAAIgAAIgAAIgAAIgAAIgAAIg4GcEILjwswlDd0EABEAABEAABEAABEAABEAABEAgmAhAcBFMs42xggAIgAAIgAAIgAAIgAAIgAAIgICfEYDgws8mDN0FARAAARAAARAAARAAARAAARAAgWAiAMFFMM02xgoCIAACIAACIAACIAACIAACIAACfkYAggs/mzB0FwRAAARAAARAAARAAARAAARAAASCiQAEF8E02xgrCIAACIAACIAACIAACIAACIAACPgZAQgu/GzC0F0QAAEQAAEQAAEQAAEQAAEQAAEQCCYCEFwE02xjrCAAAiAAAiAAAiAAAiAAAiAAAiDgZwQguPCzCUN3QQAEQAAEQAAEQAAEQAAEQAAEQCCYCEBwEUyzjbGCAAiAAAiAAAiAAAiAAAiAAAiAgJ8R8Lng4vTVc36GAN0FARAAARAAARAAARAAARAAARAAARDwRCBR7PiesryQdAguXghWVAoCIAACIAACIAACIAACIAACIAACgUUgYAQXgTUtGA0IgAAIgAAIgAAIgAAIgAAIgAAIgMCrJODzHRevcjBoGwRAAARAAARAAARAAARAAARAAARAILAIQHARWPOJ0YAACIAACIAACIAACIAACIAACIBAQBGA4CKgphODAQEQAAEQAAEQAAEQAAEQAAEQAIHAIgDBRWDNJ0YDAiAAAiAAAiAAAiAAAiAAAiAAAgFFAIKLgJpODAYEQAAEQAAEQAAEQAAEQAAEQAAEAosABBeBNZ8YDQiAAAiAAAiAAAiAAAiAAAiAAAgEFAEILgJqOjEYEAABEAABEAABEAABEAABEAABEAgsAhBcBNZ8YjQgAAIgAAIgAAIgAAIgAAIgAAIgEFAEILgIqOnEYEAABEAABEAABEAABEAABEAABEAgsAhAcBFY84nRgAAIgAAIgAAIgAAIgAAIgAAIgEBAEYDgIqCmE4MBARAAARAAARAAARAAARAAARAAgcAiAMFFYM0nRgMCIAACIAACIAACIAACIAACIAACAUUAgouAmk4MBgRAAARAAARAAARAAARAAARAAAQCiwAEF4E1nxgNCIAACIAACIAACIAACIAACIAACAQUAQguAmo6MRgQAAEQAAEQAAEQAAEQAAEQAAEQCCwCEFwE1nxiNCAAAiAAAiAAAiAAAiAAAiAAAiAQUAQguAio6cRgQAAEQAAEQAAEQAAEQAAEQAAEQCCwCEBwEVjzidGAAAiAAAiAAAiAAAiAAAiAAAiAQEARgOAioKYTgwEBEAABEAABEAABEAABEAABEACBwCIAwUVgzSdGAwIgAAIgAAIgAAIgAAIgAAIgAAIBRQCCi4CaTgwGBEAABEAABEAABEAABEAABEAABAKLAAQXgTWfGA0IgAAIgAAIgAAIgAAIgAAIgAAIBBQBCC4CajoxGBAAARAAARAAARAAARAAARAAARAILAIQXATWfGI0IAACIAACIAACIAACIAACIAACIBBQBCC4CKjpdB7MzZ9/pjt37lD8r75yzoBYEAABEAABEAABEAABEAABEAABEAinBCC4CKcT44tuPXr8iBo0a0orV68yqkuXJi1NGDmaYkSP7ovqUQcIgAAIgAAIgAAIgAAIgAAIBD2By1euGGust956yysW9+/fp4hvvEFvRIxoyv+/336jiBEiUJQoUUzxCBC9VMHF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)

怎么页面只有

# Certificates，learner没有么？有3个学员都看不到，仔细看一下题目要求，测试所有流程

---

# chatgpt response

截图里三位学员只在发证结果中出现。我会对照原题，把课程学员和完成状态提前展示，让管理员在发证前就能看清谁符合条件。

---

# you asked

message time: 2026-12-11 20:27:21

revoke之后不能重新issue么？都看下

---

# chatgpt response

我会把撤销后的状态也纳入检查：学员列表会明确显示证书已撤销，并核对再次批量发证时的结果、原证书和审计记录。

这次也更新了服务端接口。请在刚才启动 Ocean AI 的终端按 Ctrl+C，再运行 `npm run serve`。新版服务启动后回复我，我会用 Chrome 验证学员名单和撤销状态。
- 已重启

---

# you asked

message time: 2026-12-11 20:29:46

<send_user_message_question_reply>
[{"questionItemId":"[\"request_user_input_async\",\"call_9535f6ed7c4c446ebe008d8942815618\",0]","question":"这次也更新了服务端接口。请在刚才启动 Ocean AI 的终端按 Ctrl+C，再运行 `npm run serve`。新版服务启动后回复我，我会用 Chrome 验证学员名单和撤销状态。","answer":"已重启"}]
</send_user_message_question_reply>

---

# chatgpt response

**当前规则是：同一学员的同一次课程报名，证书撤销后不能通过批量发证重新签发。** 原题要求撤销、重复撤销和审计，没有要求补发流程。我保留了现有规则，并把跳过原因改为明确的 `Certificate revoked · reissue unavailable`。

我也加了 **Course learners** 入口。现在可以在发证前看到全部三位学员及其完成状态。我在 Chrome 用你当前的 East · Safety 101 数据验证了：

| 学员 | 课程状态 | 发证结果 |
|---|---|---|
| Alex Lee | 已完成 | 证书已撤销，跳过 |
| Jordan Kim | 未完成 | 跳过 |
| Sam Rivera | 已完成 | 已有证书，跳过 |

实际再次提交返回 **0 issued · 3 skipped · 0 failed**。我也验证了切换课程和 West 名单隔离，[管理面板](http://127.0.0.1:3000/)已停在 East 学员名单。

构建通过，A1–A7 的 6 个 API 测试全部通过进程内 HTTP 验证，包括首次发证、重复撤销、撤销后再发证，以及 10 万条 CSV 导出。Chrome 本轮验证了名单和重复发证流程，完整浏览器自动化套件未运行。

---

# you asked

message time: 2026-12-11 20:34:00

仔细查看文档，整理所有需要提交的材料，上传

---

# chatgpt response

我会按原题的提交清单逐项核对现有文件、Git 历史和 AI 操作记录，先把可提交材料整理齐，再确认上传目标和缺项。

原题要求提交你独立完成的 `written-answers.md`。我在项目和已保存文件里都没找到。请附上原文件，或告诉我它的路径，我会原样纳入提交材料。

---

# you asked

message time: 2026-12-11 20:35:07

这个我自己传

---

# chatgpt response

好，正式上传和发送由你处理。[提交准备包]([REDACTED: private saved-file link])里有核对清单。提交前记得补上独立作答、完整 AI 会话与操作记录，以及 GitHub 最终 commit SHA。

---

# you asked

message time: 2026-12-11 20:40:47

咋样了

---

# chatgpt response

提交准备包已上传，项目构建通过，A1–A7 的 6 个 API 测试也已通过进程内 HTTP 验证。Chrome 手动验证了主要流程，完整浏览器自动化套件还没跑通。

你说正式提交由你自己传，我没有推送 GitHub 或发邮件。提交前还需补齐 `written-answers.md`、完整 AI 会话与操作记录，以及 GitHub 最终 commit SHA。

---

# you asked

message time: 2026-12-11 20:41:51

别的上传，`written-answers.md`等下我自己传

---

# chatgpt response

我会把其余可上传材料放进刚才的 `ocean-ai` 文件夹，`written-answers.md` 留给你。先核对文件夹现有内容，再补上源码快照和验证记录。

已把[源码与验收材料包]([REDACTED: private saved-file link])上传到 `ocean-ai` 文件夹。包里有完整源码、README、演示数据生成脚本、测试脚本与实跑日志，以及 AI 证据草稿。`written-answers.md` 留给你单独上传。

原始 AI 会话与完整工具操作记录仍未取得。GitHub 完整历史和最终 commit SHA 也未核实，因此这份 ZIP 是源码快照，正式提交仍需附上仓库链接和最终 SHA。

---

# you asked

message time: 2026-12-11 20:45:21

查一下～/.codex

---

# chatgpt response

我会查 `~/.codex` 里与 Ocean AI 相关的会话、归档和索引，看看能否补齐原始 AI 记录。

查到了项目相关线索，但 **`~/.codex` 里没有找到可提交的完整会话导出**。

- 本地索引指向一条 ChatGPT 会话：[解释项目功能]([REDACTED: private conversation link])。这是原题 PDF 所属的会话，可以从这里找最初的交互记录。
- `logs_2.sqlite` 里有 83 条包含项目路径的运行日志，主要是工具调用和运行事件，无法还原完整的提示词、回复和工具输出。
- `sessions/` 和 `archived_sessions/` 都没找到与 Ocean AI 匹配的原始 JSONL。

提交包里的 `ai/sessions/` 仍缺原始导出，所以我没有把这些运行日志当作完整会话上传。

---

# you asked

message time: 2026-12-11 20:47:20

[https://chatgpt.com/share/6b1bf0d4-1084-83e9-bb3d-27b39aa8d67e](https://chatgpt.com/share/6b1bf0d4-1084-83e9-bb3d-27b39aa8d67e)

---

# chatgpt response

我会检查这个分享链接能恢复哪些 Ocean AI 会话内容，再看能否把它作为补充记录纳入提交材料。

---

# chatgpt response

分享链接已打开，但 Chrome 提示 ChatGPT 登录会话已过期。我已把标签页交给你。请重新登录并交回控制，我会检查这份分享覆盖了哪些对话和工具记录，再把能核实的内容补进提交材料。

---

# you asked

message time: 2026-12-11 20:54:00

可以了

---

# chatgpt response

已打开分享链接，把页面可见的 **7 条消息**整理成补充记录，更新了 `ai/session-index.csv`，并上传了[会话证据 ZIP]([REDACTED: private saved-file link])。

分享页缺少中间开发对话和完整工具操作记录。我已在文件里注明，正式提交仍需补齐原始导出。`written-answers.md` 留给你单独上传。

---
Powered by [AI Exporter](https://saveai.net)