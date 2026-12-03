# Antumi GitLab 插件

独立的 Antumi 任务来源插件，使用 Antumi Plugin SDK。通过 GitLab REST API v4，把 gitlab.com 或自建 GitLab 上的 Issue 同步进收件箱，拉取详情和图片、同步新评论，也可以关闭、重新打开 Issue 和发评论。只同步 Issue，不同步 Merge Request。

支持 GitLab 15 及以上（社区版、企业版、gitlab.com）。要求 Antumi >=0.22.3。

> 0.1.0 尚未用真实账号验证：列表、分页、子群组、项目 / 群组切换和上传图片下载已对 gitlab.com 的公开数据实测；需要登录的接口（当前账号、评论、写入）只按 GitLab API 文档和模拟测试实现，见文末「待验证」。

## 在 Antumi 使用

在「设置 → 插件」安装 ZIP 或 `dist/plugin` 目录，然后在「设置 → 集成 → GitLab」填写：

| 设置 | 内容 |
| --- | --- |
| GitLab 地址 | 默认 `https://gitlab.com`。自建实例填它的地址，可以带子目录（`https://example.com/gitlab`）和端口；内网实例可以用 `http://`。粘贴 `…/api/v4` 也行。修改地址后需要重新登录 |
| 项目或群组 | 可选。填路径（`my-group/my-project`，或群组 `my-group`，群组包括子群组），也可以粘贴项目主页地址；留空则同步 Token 能看到的所有项目 |
| 筛选条件 | GitLab Issues API 的参数，用 `&` 或换行隔开。默认 `scope=assigned_to_me&state=opened` |

### 创建 Token

在 GitLab 的「头像 → Edit profile → Access tokens」（`<地址>/-/user_settings/personal_access_tokens`）创建 Personal access token，登录时贴进去。登录框的链接会预填名称和权限。

- 只同步：`read_api` 即可。
- 要回写（关闭 / 重新打开 Issue、发评论）：选 `api`。
- 也可以用项目或群组访问令牌（Project / Group access token），评论会以令牌对应的机器人账号发出。
- 也可以用环境变量 `ANTUMI_GITLAB_TOKEN` 配置。

Token 只发往上面填的 GitLab 地址（同一协议、主机和端口），不跟随跳转；只保存在本机，不会交给 Agent。地址发生跳转（比如 http 跳到 https、换了域名）时会提示改填跳转后的地址。

### 筛选示例

| 想看的 | 筛选条件 |
| --- | --- |
| 分配给我的开放 Issue（默认） | `scope=assigned_to_me&state=opened` |
| 我创建的 | `scope=created_by_me&state=opened` |
| 项目 / 群组里所有开放的 bug | `scope=all&state=opened&labels=bug` |
| 某个里程碑 | `scope=all&milestone=v1.0` |
| 带 `priority::1`、不带 `wontfix` | `scope=all&labels=priority::1&not[labels]=wontfix` |
| 指派给某人 | `assignee_username=ann` |
| 只看事故 | `scope=all&issue_type=incident` |
| 关键词 | `scope=all&search=登录失败` |

可用的参数：`scope`、`state`、`labels`、`milestone`、`milestone_id`、`iteration_id`、`iteration_title`、`assignee_id`、`assignee_username`、`author_id`、`author_username`、`my_reaction_emoji`、`search`、`in`、`issue_type`、`confidential`、`weight`、`epic_id`、`health_status`、`due_date`、`created_after`、`created_before`、`updated_after`、`updated_before`、`non_archived`，以及能取反的 `not[…]`。其他参数（`order_by`、`per_page` 等）保存时会被拒绝：排序固定为按更新时间倒序，分页由插件处理。`scope` 和 `state` 保存时检查取值，其他参数的取值错误由 GitLab 报告，显示为「筛选条件有误」。

注意：不填项目或群组时读的是全局 `/issues`，GitLab 在这里默认 `scope=created_by_me`；去掉 `scope` 就只看到自己创建的。项目或群组里默认是 `all`。

收件箱每 15 分钟同步一次，最多 200 项。

## 事项

- 编号是 `<项目完整路径>#<编号>`，例如 `group/subgroup/project#42`，支持多级子群组。手动导入时按这个格式填。路径以 `_` 或 `.` 开头的项目无法作为编号（Antumi 的编号必须以字母或数字开头）。
- 状态就是 GitLab 的 `opened` / `closed`。类型取 `issue_type`：Issue、Incident、Task 等；GitLab 13 以前没有类型，一律算 Issue。
- 优先级取形如 `P1`、`priority::1`、`priority: high` 的标签。
- 原文快照包含项目、作者、处理人、标签、链接、描述和最近 20 条评论；`/uploads/…` 这样的相对链接改写成完整地址。系统备注（改标签、改指派这类活动记录）不算评论。

## 图片

- 识别描述和最近评论里的 GitLab 上传图片：Markdown 图片、引用式图片和 HTML `<img>`，包括 `/uploads/<secret>/<文件名>`、同一实例上的完整地址，以及 `/-/project/<ID>/uploads/…`。其他站点的图片不下载，链接保留在正文里。
- 先用上传文件接口 `GET /projects/:id/uploads/:secret/:filename`（GitLab 17.4 起）读取，旧版本退回到网页上的上传地址。旧版本的私有项目如果开启了上传鉴权，网页地址不认 Token，这些图片会下载失败，正文照常导入。
- 对象存储开启直链下载时，GitLab 会跳转到存储地址：跟随跳转但不带 Token；目标必须是 https，GitLab 本身用 http 时也允许 http。
- 支持 PNG、JPEG、GIF、WebP；每次最多 20 张、单张不超过 10 MB、合计不超过 50 MB。图片较慢时先读取文字、下载后补发。
- 新评论只记下图片编号，交给 Agent 时重新读取那条评论再下载。

## 评论同步

- 按创建时间倒序分页读取 Issue 的备注，跳过系统备注，读到上次同步的位置为止。
- 每条评论报告作者的 GitLab 数字用户 ID（和回写时报告的当前账号、报告人、处理人同一种，改用户名不影响）。作者带 `bot` 标记，或是项目、群组访问令牌的机器人账号（`project_<ID>_bot…`、`group_<ID>_bot…`）时标为机器人。作者已删除或没有 ID 时不报告作者。

## 回写

- 打开的 Issue 可以关闭，关闭的可以重新打开。
- GitLab 社区版的 Issue 只有打开和关闭，没有「处理中」「待验收」，所以「设置 → 集成 → GitLab → 回写」里开始执行、提交验收两步不出现，验收通过可选「关闭 Issue」。想在合并时自动关闭：在 Merge Request 描述里写 `Closes #42`。
- 回写规则按类型分 Issue、Incident、Task 三类分别设置；其他类型（如 Test case）不自动回写，手动仍可写。
- 评论按 Markdown 原样发出；评论同步读回时认作 Antumi 自己发的。需要 @ 某人时，插件按用户 ID 查到当前用户名写成 `@用户名`，GitLab 会通知对方（声明了 `commentMentions`）。
- 写入需要 `api` 权限范围；关闭或重新打开 Issue 还要在项目里至少是 Reporter，或是 Issue 的作者、处理人。只读的 Token 照常同步，写入时报「没有写权限」；讨论已锁定的 Issue 只有项目成员能评论。
- GitLab 没有防重复提交的机制，`writeId` 不传给 GitLab；结果不明的评论不会自动重发。

## 自建实例

- 地址规范为 `协议://主机[:端口][/子目录]`，主机名转小写，去掉结尾的 `/`，不能带账号密码、查询参数或 `#`。
- 项目路径在请求里编码为 `group%2Fproject`。如果 GitLab 前面的反向代理会解码 `%2F`，读取会报找不到项目，需要按 GitLab 文档配置代理保留编码。
- 自签名证书需要让运行 Antumi 的系统信任它；插件不提供跳过证书校验的选项。
- 各版本返回的字段不完全相同，插件只依赖编号、标题、状态和地址，其余字段缺失时略过。

## 待验证

没有真实账号时只能对 gitlab.com 的公开数据做只读请求。下面这些只按 API 文档和模拟测试实现，发布前要用真实账号确认：

- 登录（`GET /user`）、全局 `/issues`；
- 评论读取（`/notes`，未登录时 gitlab.com 返回 401）、系统备注过滤、`bot` 字段；
- 关闭 / 重新打开（`PUT state_event`）、发评论、按 ID 查用户名；
- 只读 Token 写入时的 403 `insufficient_scope`、讨论锁定时的报错文字；
- GitLab 17.4 以前的私有项目上传图片退回网页地址的效果、对象存储直链跳转。

## 独立开发

要求 Node >=22.13。在仓库根目录：

```sh
npm ci
npm run check --workspace antumi-plugin-gitlab
```

`check` 执行类型检查、带模拟 API 的测试和构建，产物为 `dist/plugin/manifest.json`、`dist/plugin/main.mjs` 和 `dist/antumi-plugin-gitlab-0.1.0.zip`。ZIP 打包了 SDK 和全部运行时依赖，用户安装时不需要 Node 或 npm。

在 [flyhero/antumi-plugins](https://github.com/flyhero/antumi-plugins) 中独立发布，标签格式为 `gitlab-vX.Y.Z`。
