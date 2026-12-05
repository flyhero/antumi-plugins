# 腾讯 TAPD 任务来源插件：开发设计

来源：[flyhero/antumi#13](https://github.com/flyhero/antumi/issues/13)。提问人用 tapd.cn 云端，能在「我的设置 → 个人访问令牌」创建令牌，并已用它连通官方 TAPD MCP（2026-11-24 在 issue 里确认）。他希望把需求、缺陷和任务同步进 Antumi，让 Agent 读取上下文排查或开发。

## 1. 目标与范围

**做**：把一个 TAPD 项目里的需求、缺陷或任务同步进收件箱，导入成任务，拉取详情（标题、状态、优先级、处理人、描述、评论、附件清单），保留原始链接。评论增量同步（`commentSync: 1`）。配合 Antumi 已有的「新问题自动排查」，事项一指派给自己就自动开排查会话。

**不做（v1）**：
- 写回 TAPD：0.1.0 不做。0.2.0 起按 SDK 0.5.0 的来源回写协议支持流转状态（`GET /workflows/all_transitions` 取当前状态的下一步，`POST /stories|bugs|tasks` 写 `status`）和发评论（`POST /comments`，Markdown 转 HTML），见 README「回写」。
- 公司 API 账号（Basic）和开放平台应用 OAuth：前者要公司管理员在企业版里开通，后者 token 2 小时过期，而 `list`、`fetch` 交不回新凭据。
- 私有部署和腾讯内网版（`tapd.woa.com`、`apiv2.tapd.tencent.com`）：只接受 `api.tapd.cn`，Token 不会被发到任意地址。有人提出再加。
- 下载附件：快照里只列附件名和返回 TAPD 查看的链接。描述和评论里粘贴的图片从 0.6.0 起下载（见第 7 节）。

主仓库不用改。插件放在 `flyhero/antumi-plugins` 的 `plugins/tapd`。发版后，主仓库在 `plugins-recommended.json` 加一条推荐，`CHANGELOG.md` 和 `docs/PLUGINS.md` 各加一行。

## 2. 方案选择

| 方式 | 结论 |
|---|---|
| 公司 API 账号（`api_user:api_password`，HTTP Basic） | 不用。管理员在「公司管理 → 开放集成 → API 账号管理」申请，属企业版商业化模块，普通成员拿不到 |
| 开放平台应用 OAuth（`/tokens/request_token`） | 不用。要注册应用，token 7200 秒过期，要刷新 |
| **个人访问令牌**（`Authorization: Bearer`） | **采用**。任何成员在「我的设置 → 个人访问令牌」自建，只显示一次。官方 `mcp-server-tapd` 和 `go-tapd/tapd` 都用它调 `api.tapd.cn`；提问人已实测可用 |

## 3. 已确认的事实

依据有四类：
- **实测**：2026-11-24 从本机发的请求，只有无效令牌和不带令牌两种。
- **官方文档**：open.tapd.cn 的 API 文档（下称 OD）。
- **官方实现**：PyPI 上的 `mcp-server-tapd` 8.0.84（`mcp_server_tapd/tapd.py`、`server.py`，下称 MCP）。
- **第三方 SDK**：`github.com/go-tapd/tapd`（下称 SDK），含真实响应的测试数据。

尚未用真实账号调过，见第 9 节。

### 3.1 地址与鉴权

- 接口 `https://api.tapd.cn`，网页 `https://www.tapd.cn`（OD；MCP 的 `TAPD_API_BASE_URL` / `TAPD_BASE_URL`）。
- 请求头 `Authorization: Bearer <个人访问令牌>`（MCP `tapd.py`；SDK `client.go` 的 `authTypePAT`）。
- 令牌的有效期和权限范围官方没写。
- 鉴权失败（实测）：
  - Bearer 令牌无效：**HTTP 422**，`{"status":422,"data":"","info":"The access token provided is invalid","meta":{"request_id":"…"}}`。不是 401，按 401 处理的话登录时输错令牌不会让人重输。
  - 不带令牌，或 Basic 账号不对：HTTP 401，`info` 是 `401 Unauthorized`。
  - 不存在的接口：HTTP 404。
- 限流：默认每分钟 60 次，429 的文案是 `max request rates is 6000req/10min`；并发过高或响应过大时可能返回 500、502（OD `API错误码`）。

### 3.2 响应格式

- 统一信封：`{status: 1, info: "success", data}`，`status` 不为 1 即失败（OD `使用必读`）。失败时 `status` 等于 HTTP 状态码，另有 `meta.request_id`（实测）。
- 列表的每一项再包一层：`[{"Story":{…}}]`、`{"Bug":…}`、`{"Task":…}`、`{"Comment":…}`、`{"Attachment":…}`。

### 3.3 接口

| 接口 | 用途 | 参数 | 说明 |
|---|---|---|---|
| `GET /users/info` | 登录校验，取当前用户的 `nick` | 无 | 返回 `{id, nick, name, …}`。OD 说只认用户态 OAuth token，MCP 实际拿个人令牌调用 |
| `GET /workspaces/get_workspace_info` | 校验项目、取项目名，判断是否轻量项目 | `workspace_id` | `data.Workspace`，`category: "mini_project"` 是轻量项目 |
| `GET /stories`、`/bugs`、`/tasks` | 同步和拉取详情 | `workspace_id`（必填）、`fields`、`limit`（最大 200）、`page`、`order`；`id` 取单条 | 不点名 `description` 就不返回它 |
| `GET /workflows/status_map` | 状态 key 转中文名 | `workspace_id`、`system=story\|bug` | `data: {"planning": "规划中", …}` |
| `GET /workflows/last_steps` | 工作流的结束状态，用于判断「已完成」 | `workspace_id`、`system` | **待确认**是否存在、返回格式 |
| `GET /comments` | 评论 | `workspace_id`、`entry_type=stories\|bug\|tasks`、`entry_id`、`limit`、`page`、`order` | `{"Comment": {id, description, author, created, modified}}` |
| `GET /attachments` | 附件清单 | `workspace_id`、`type`、`entry_id` | `{"Attachment": {id, filename, …}}` |
| `GET /files/get_image` | 富文本里一张图片的下载地址 | `workspace_id`、`image_path`（如 `/tfl/captures/…`） | `{"Attachment": {type, value, workspace_id, filename, download_url}}`，地址 300 秒有效（[文档](https://open.tapd.cn/document/api-doc/API文档/api_reference/attachment/get_image.html)） |

查询写法（OD `使用必读`）：
- 时间用 `<`、`>`、`~`，如 `modified=>2026-01-01 00:00:00`。
- 多个 ID 逗号分隔；`status` 支持枚举 `a|b` 和不等于 `<>`。
- 人员字段是模糊匹配。
- `page × limit` 最多 20000。

### 3.4 字段

- `id`：19 位数字字符串，例如 `1010104801124922063`。它由前缀、`workspace_id` 和补零到 9 位的短编号拼成；界面上看到的是去掉前导 0 的短编号。前缀规则有分歧（MCP 在 `api.tapd.cn` 上用 `11`，OD 示例是 `10`），所以**只用接口返回的长 ID，不自己拼**。提问人的真实数据（2026-11-24）是 `1164208216001042393` = `11` + 项目 `64208216` + `001042393`，0.1.1 起用它从 ID 里反推项目（见第 7 节），推不出或推错时依次去配置的项目里找。
- 标题：需求和任务是 `name`，缺陷是 `title`。
- `description`：HTML。
- `status`：工作流 key，如 `planning`、`developing`、`new`、`resolved`，自定义工作流里可能是 `status_1` 之类。任务只有 `open`、`progressing`、`done`。
- 处理人：需求和任务用 `owner`，格式是分号结尾的昵称串，如 `张三;李四;`；缺陷用 `current_owner`。
- 优先级：优先用 `priority_label`（High、Middle、Low、Nice To Have），没有时用 `priority`，缺陷的 `priority` 是 `high`、`medium` 等。
- 时间：`modified`、`created` 是 `YYYY-MM-DD HH:MM:SS`，按北京时间解析。

### 3.5 网页链接（MCP `server.py`）

- 需求：`https://www.tapd.cn/{ws}/prong/stories/view/{id}`；轻量项目是 `https://www.tapd.cn/tapd_fe/t/index/{ws}?workitemId={id}`
- 任务：`https://www.tapd.cn/{ws}/prong/tasks/view/{id}`
- 缺陷：`https://www.tapd.cn/{ws}/bugtrace/bugs/view/{id}`

## 4. 设置

照禅道插件的写法，同一个来源实例只同步一种事项：

| key | 类型 | 说明 |
|---|---|---|
| `workspace` | text | 项目 ID，也接受项目里任意页面的地址。0.1.1 起可填多个（逗号、空格、分号或换行分隔，最多 10 个），保存时归一成 `id1,id2` |

**多个项目（0.1.1）**：提问人要同时跟进好几个项目（issue #13，2026-11-24）。Antumi 的设置页只编辑来源的默认实例，没有「再加一个 TAPD」的入口；就算有，每个实例也要各登录一次。TAPD 一个个人令牌能访问用户所有的项目，所以由插件在一个实例里同步多个项目：只登录一次，事项进同一个收件箱。只填一个项目时与 0.1.0 完全一样；0.1.0 保存的设置不用迁移。
| `kind` | select | `story` 需求（默认）、`bug` 缺陷、`task` 任务 |
| `assignee` | text | 默认 `@me`（处理人是我）；留空表示所有人；也可填 TAPD 昵称 |
| `state` | select | `active` 未完成（默认）、`all` 全部 |

## 5. 登录

- 只问一次令牌，提示写清路径：「我的设置 → 个人访问令牌」，令牌只显示一次。
- 调 `/users/info` 校验，账号显示为 `name (nick)`。401 或 `status` 不为 1 时提示「令牌无效或已失效」，最多重输 3 次，同禅道。
- 环境变量 `ANTUMI_TAPD_TOKEN`。
- 项目权限在第一次同步时由 `get_workspace_info` 校验，403 提示「这个令牌看不到该项目」。

## 6. 同步（`list`）

1. `@me` 时先调 `/users/info` 取 `nick`，多个项目也只调一次。之后按项目逐个同步（第 2 到 4 步），某个项目失败时整次同步失败，错误信息前加「项目 <ID>：」。
2. 按 `modified desc` 拉列表，每页 200 条，最多 5 页。不传 `fields`：三种事项的字段名不同，点名一个不存在的字段会怎样没有记录；不点名时 `description` 本来就不返回，响应不会太大。
3. 处理人过滤：服务端先按 `owner`/`current_owner` 粗筛（模糊匹配），客户端再把字段按 `;` 拆开，精确比对昵称。
4. 状态：
   - 显示名：需求和缺陷用 `status_map`，任务用固定的「未开始 / 进行中 / 已完成」；同一次同步内缓存。
   - `statusCategory`：在 `last_steps` 里的是 `done`；没有这个接口时，按常见 key 归类（`closed`、`done`、`resolved`、`rejected`、`suspended` 等归 `done`，`developing`、`progressing`、`in_progress`、`testing` 等归 `doing`，`planning`、`new`、`open`、`reopened` 等归 `todo`），其余是 `unknown`。
   - `state=active` 时去掉 `done`。
5. 各项目的结果合并，按 `updatedAt` 倒序，最多 200 条。

返回的 `SourceIssue`：

| 字段 | 取值 |
|---|---|
| `key` | `story-<长ID>`、`bug-<长ID>`、`task-<长ID>` |
| `title` | `name` 或 `title` |
| `status` | 中文状态名，没有映射时用 key |
| `type` | 需求 / 缺陷 / 任务；填了多个项目时加上项目名，如「需求 · 招聘系统」，收件箱里能分出是哪个项目的 |
| `priority` | `priority_label`，没有时用 `priority`，空则 `null` |
| `updatedAt` | `modified` 的毫秒数 |
| `url` | 按 3.5 节的格式拼 |

想让事项指派给自己后自动进 Antumi：处理人保持 `@me`，在 Antumi 里打开「新问题自动排查」。事项流转到开发、处理人变成自己后，下一轮同步就会进入结果。

一次同步每个项目大约需要 3 + 页数次请求（项目、状态映射、结束状态、列表），再加一次用户。收件箱每 15 分钟同步一次，10 个项目也在 60 次/分钟的限流内，这是项目数上限的由来。

## 7. 拉取（`fetch`）和评论

- `normalizeKey` 接受：`story-<长ID>` 这种编号；需求、缺陷、任务详情页的地址（含轻量项目的 `workitemId`），从中取出类型和 ID。编号里不带项目，0.1.0 导入的任务不受多项目影响。
- 找项目：先用 ID 里反推出的项目（在配置里时），再依次试配置的其他项目，最后试反推出的项目（不在配置里，比如手动粘贴了别的项目的链接）。某个项目返回「找不到」或 403 就换下一个。评论增量同步不发多余请求，直接用第一个候选。
- 拉取：列表接口加 `id=<长ID>`；没带回 `description` 时，再用 `fields=id,description` 取一次。再调 `/comments`（按 `created asc`，每页 200 条，最多 5 页）和 `/attachments`。评论或附件失败不影响正文，在快照里注明。
- 缺陷的评论在 `entry_type=bug` 还是 `bug_remark` 下没有定论，两种都查，按评论 ID 合并。
- 快照（Markdown，最多 50,000 字符）：
  - 标题行
  - 状态、类型、优先级、处理人、创建人、迭代、创建和更新时间
  - 描述（HTML 转 Markdown，图片写成「（图片 1）」这样的说明，见下）
  - 附件清单：文件名，加一句「在 TAPD 查看」的原始链接
  - 最近评论（作者、时间、正文）
- 图片：描述和快照里最近评论中 TAPD 自己的图片（`/tfl/…` 路径，或 `www.tapd.cn`、`tapd.cn` 上的这种路径）按出现顺序去重，最多 20 张，逐张调 `/files/get_image` 取下载地址，再不带令牌下载（只走 https，最多 3 次重定向，单张 10 MiB、合计 50 MiB，只收 PNG、JPEG、GIF、WebP，30 秒超时，全部图片最多 60 秒），放进 `images`。正文里下载到的图片写成「（图片 n）」，n 是它在 `images` 里的序号；没下载到的写「（图片未能下载）」，超出数量或大小的写「（图片未下载：超出数量或大小限制）」。别的网站的图片不下载，写成「[图片：说明](地址)」链接。`fetch` 收到 `images: false` 时不下载，返回 `images: []` 和 `imagesDeferred`。一张图片失败不影响拉取。
- 评论同步时每条评论用 `images` 列出它的 TAPD 图片（`id` 是图片路径），正文按本条评论编号；Antumi 要图片时调 `image()`，它校验路径后到事项所在项目调 `get_image`。
- 评论同步：评论 `id` 稳定，`fetch` 返回 `commentState` 作为基线，`comments` 用 SDK 的 `commentPage` 分页补拉。评论的 `url` 用事项链接。评论的 `authorId` 是 `author`（昵称）去掉首尾空白，和 `transitions()` 的 `viewer`、`assignees`、`reporter` 同一种 ID，空则不报；不报 `bot`（接口没有可靠信号），不声明 `commentMentions`（@ 的写法和通知效果未确认）。

## 8. 客户端细节与安全

- 令牌只发给 `https://api.tapd.cn`，不跟随重定向。图片的下载地址由 `get_image` 返回，带签名，下载时不带令牌。每次请求超时 15 秒，响应最多 5 MiB，同禅道。
- 所有请求串行发送。遇到 429、500、502、503 时退避重试，最多 2 次（1 秒、3 秒）；重试后仍是 429，提示「TAPD 接口限流，请稍后再试」。
- 错误映射：401，以及 `info` 提到 access token 的 422，都是 `auth-failed`；403 是 `forbidden`；404 是 `not-found`；其余是 `request-failed`。
- 错误信息带上信封里的 `info`（其中的令牌替换成 `***`，最多 200 字符）和 `request_id`，方便向 TAPD 报障；不带完整的响应正文。
- 文件划分：
  - `tapd-client.ts`：请求、信封、各个接口
  - `tapd-status.ts`：状态映射和归类
  - `tapd-url.ts`：项目地址解析、事项地址解析、链接拼接
  - `tapd-markdown.ts`：TAPD 的 HTML 转 Markdown
  - `tapd-images.ts`：富文本里的图片和正文里的图片说明
  - `tapd-image-download.ts`：按签名地址下载图片
  - `tapd-source.ts`：插件接口

## 9. 还需要真实账号确认的

确认方法：在一次性的 `ANTUMI_HOME` 里装上插件，用真实令牌同步和拉取一次（参照 Jira 插件的做法）。

| 项 | 现在的假设 | 确认不了时的退路 |
|---|---|---|
| 个人令牌调 `/users/info` | **已确认**：提问人登录后显示账号，`@me` 同步出了他的事项 | — |
| `/workflows/last_steps` | 存在，返回结束状态的 key | 只按常见 key 归类 |
| 状态中文名 | **已确认**：`status_map` 给出了「开发中、已拒绝、已实现、规划中」 | — |
| 自定义工作流的状态 key | `status_N` 这种形式，`status_map` 能覆盖 | 显示原始 key，归为 `unknown`，`state=active` 时保留 |
| 长 ID 里的项目 | **一例已确认**（`11` + 项目 + 9 位） | 推错时依次试配置的项目 |
| `owner` 服务端过滤 | 模糊匹配，客户端再精确比对 | 不传给服务端，全部在客户端过滤（页数会变多） |
| 缺陷评论的 `entry_type` | `bug`、`bug_remark` 都查 | 只留有数据的那个，省一次请求 |
| 拉列表不传 `fields` 时 `description` 是否返回 | 不返回，详情时单独取 | 已兼容两种情况 |
| 个人令牌的有效期 | 长期有效，或到期时间由用户自选 | 过期时提示重新登录（无效令牌返回 422 已实测） |
| 图片下载 `/files/get_image` | 按文档实现：个人令牌能调，返回 `Attachment.download_url`，不带令牌能下载，内容是图片 | 下载失败的图片在正文里注明，事项照常拉取 |
| 附件下载 `/attachments/down` | 返回 300 秒有效的下载地址 | 只列清单 |
| 轻量项目的列表和链接 | 接口相同，链接用 `tapd_fe` 格式 | 仍用 `prong` 链接 |

**我们自己需要一个 TAPD 账号**来联调，免费版即可。

## 10. 测试与交付

- 单元测试用模拟的 `fetch`：
  - 信封解析，`status` 不为 1、401、403、429 重试
  - 三种事项的字段差异（`name`/`title`、`owner`/`current_owner`）
  - 处理人精确比对，状态映射和归类
  - 地址解析和链接拼接，含轻量项目
  - 评论分页和 `commentState`
  - 令牌不出现在任何错误里
- 示例数据按 SDK 测试数据的结构编写，联调后换成脱敏的真实响应。
- 交付顺序：
  1. 插件 0.1.0（这份设计的范围）
  2. 真实账号联调，修正第 9 节的各项
  3. 打 `tapd-v0.1.0` 标签发布
  4. 主仓库加推荐条目、CHANGELOG 和 PLUGINS.md
  5. 第二期：回写评论和流转状态要先扩 SDK（0.2.0 已做）；描述和评论里的图片（0.6.0 已做）

## 11. 归属事实（0.4.0）

Antumi 按规则回写前要知道事项是不是归当前用户（主仓库 `docs/SOURCE-AUTOMATION.md`）。插件只报告 TAPD 上的事实，不做判断；SDK 0.7.0 没有新方法，事实随 `transitions()` 返回：

| 事实 | 取值 |
|---|---|
| `statusId` | 事项的 `status`（工作流 key）；选项的 `toStatusId` 是目标状态的 key，和选项 `id` 相同 |
| `viewer` | `/users/info` 的 `nick` 作 `id`，`name` 作显示名（没有时用 `nick`） |
| `assignees` | 需求和任务的 `owner`、缺陷的 `current_owner`，按 `;` 拆开、去掉空白和重复，每人 `{ id: nick, name: nick }`；字段为空是 `[]` |
| `reporter` | 缺陷的 `reporter`，需求和任务的 `creator`；为空是 `null` |
| `type` | `story` / `bug` / `task`，名字是需求 / 缺陷 / 任务（不带项目名） |
| `scope` | 项目 ID 和项目名；项目名取不到时用 ID |

- TAPD 的人员字段只有昵称，所以 `viewer.id` 和 `assignees[].id` 都是去掉首尾空白的昵称，和 `@me` 过滤用的是同一种拆法。
- 取不到就不返回：响应里没有处理人字段时不报告 `assignees`（空字符串或 `null` 才是没人处理）；超出协议上限（50 人、500 字符）的名单整个不报告，免得少报成「只有我」。
- `/users/info` 失败时整个 `transitions()` 失败，不退成「归属未知」：流转和评论本来就要用它取昵称，而归属未知时规则会照旧执行。
- 多一次 `/users/info`、一次 `get_workspace_info`，一次 `transitions()` 共 6 个请求（任务 4 个）。
- `list` / `fetch` 的事项带 `typeId` 和 `scope`；`type` 仍是给人看的标签（多项目时带项目名）。
- manifest 的 `writebackTypes` 列出三种事项各自的预设：任务是固定的三个状态；需求是默认工作流的「开发中」「已实现」；缺陷是默认工作流的「接受/处理」「已解决」，「由我关闭」不给预设（验证和关闭是测试的事）。顶层的 `writebackRules` 留给旧版 Antumi。
- 待真实账号确认：按 `id` 查单条时处理人字段总会返回；`nick` 和处理人字段里的昵称写法一致；缺陷默认工作流里 `in_progress` 的名字是「接受/处理」。
