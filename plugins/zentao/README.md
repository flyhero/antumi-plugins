# Antumi 禅道插件

独立的 Antumi 任务来源插件，使用 Antumi Plugin SDK。当前对接 **禅道 RESTful API v1**，支持任务、Bug、需求的列表同步和原文拉取，也可以把状态写回禅道。可配置多个来源实例，分别连接不同站点、执行或产品。

## 在 Antumi 使用

在「设置 → 插件」安装 `dist/antumi-plugin-zentao-0.3.0.zip`，或安装 `dist/plugin` 目录。在「设置 → 集成 → 禅道」填写：

| 设置 | 内容 |
| --- | --- |
| REST API 地址 | 完整地址，例如 `https://example.com/zentao/api.php/v1`，保留部署子目录 |
| 事项类型 | 任务 / Bug / 需求 |
| 执行 / 产品 ID | 任务填执行 ID，留空同步全部可见执行；Bug 和需求填产品 ID |
| 指派给 | 默认 `@me`，也可填禅道账号；留空表示所有人 |
| 状态范围 | 默认未完成，可改为全部 |

登录有两种方式，插件都会调用 `/user` 验证后才保存；修改 API 地址后会自动退出登录：

- **账号密码**（默认）：插件向 `/tokens` 换取 Token，过期后自动换新的，不用再手动登录。密码以明文存在本机 Antumi 的凭据文件里，只有当前系统用户可读，只发给填写的 API 地址，不会交给 Agent；站点是 http 时密码在网络上也是明文。禅道拒绝这个密码时（改过密码、账号被锁），插件立即丢弃它并提示重新登录，不会反复尝试而锁住账号。自动续期需要 Antumi 2027.1.0，更早的版本过期后仍要重新登录。
- **API Token**：适合用单点登录、没有禅道密码的账号。禅道 22.7 及更早版本的 Token 就是网页会话，过期后需要重新登录；23.0 起可由管理员创建长期有效的 API 凭证。

也可用 `ANTUMI_ZENTAO_TOKEN` 配置凭据。

事项使用 `task-123`、`bug-123`、`story-123` 三种编号，避免不同类型的数字 ID 冲突；状态按禅道中文界面的名称显示（如「进行中」「已解决」）。原文中的 HTML 描述转换为 Markdown，保留需求验收标准；详情接口返回 actions 时提取其中最近 20 条评论，未返回时不额外抓取网页评论。

正文、验收标准和这些评论里本站点的图片（`{123.png}`、`index.php?m=file&f=read&fileID=123`、`file-read-123.png`，以及粘贴进来的 `data/upload/…` 路径）会随事项下载，最多 20 张，在 Antumi 里显示在「图片」中并交给 Agent；正文里写作「（图片 1）」，没能下载的写「（图片未能下载）」，其他网站的图片保留为链接、不会下载。带文件编号的图片走 REST 接口 `/files/{id}`（网页的 `file-read` 地址不认 REST Token），`data/upload` 路径直接读取，站点禁止直接访问时这类图片就下载不到。新评论里的图片在交给 Agent 时再下载。

每次最多导入收件箱 200 项，单个执行分页最多扫描 2000 项；大范围且匹配过少时会报错提醒缩小范围。同步任务时，「指派给」为 @me 或自己的账号会让禅道只返回指派给自己的任务（含多人任务），状态范围为「未完成」时只返回未完成的任务，几万条任务的执行也能秒回；留空且选「全部」才需要逐页扫描。任务来源的「执行 ID」留空时，会通过 `/executions` 遍历当前账号可见的执行（状态范围为「未完成」时跳过已关闭、取消或挂起的执行），再逐个执行按相同筛选条件拉取并按更新时间合并去重，因此可以同时收齐来自不同执行的任务；没有权限、已不存在或任务过多的执行会跳过，保留其他执行的结果，全部执行都失败时才报错；网络中断、禅道服务端出错等临时失败，或扫描超出时间预算时，会中止尚未完成的请求并让这次同步报错，收件箱保留上次的结果，不会因为一次失败让这些任务暂时消失。执行很多时建议把「指派给」设为 @me 或把状态范围设为「未完成」。不支持 API v2、自动续期或下载附件（正文和评论里的图片除外）。网页链接按禅道标准 GET 路由构造，使用定制路由的部署需验证跳转。

## 回写

需要支持来源回写的 Antumi。在任务的来源区块里可以**改状态**：禅道按动作流转，插件列出事项当前状态允许的动作，以目标状态命名，规则里写状态名或动作名都可以。

| 类型 | 可用动作 |
| --- | --- |
| 任务 | 开始、暂停、继续、完成、关闭、激活（父任务只能暂停、继续、关闭） |
| Bug | 解决（解决方案「已解决」，解决版本「主干」）、关闭、激活 |
| 需求 | 关闭（关闭原因「已完成」）、激活 |

「设置 → 集成 → 禅道 → 回写」只能从上表的动作里选：开始执行时开始或继续任务；提交验收时完成任务、解决 Bug；验收通过时还可以关闭需求。一个规则写了几种事项的状态名，按事项类型取能用的那个。任务、Bug、需求也可以各设一套规则（任务可以选完成后关闭）；关闭 Bug 是测试的步骤，规则里不再提供，要关可在任务的来源区块里手动改。

按规则回写只写指派给你的事项：每次写入前核对禅道里的「指派给」，不是你就不动。Bug 解决后禅道把它指回创建人，之后规则不再碰它；多人任务取不到指派人，无法核对，仍按规则执行。按类型设规则和这项核对要配合更新后的 Antumi，旧版 Antumi 照旧。

**不能写评论**：RESTful API v1 没有发表评论的接口，所以插件只回写状态，Antumi 里不出现「写评论」，规则里的总结评论也会跳过。

写入以登录 Token 所属账号的身份进行，账号要在禅道权限分组里有对应动作的权限（如「任务 → 开始、完成」「Bug → 解决、关闭」）。只读账号的 Token 照常同步，写入时报「没有权限」并写明缺哪一项，开通后或换有权限的账号重新登录即可。

工时：插件不替你编工时。记过工时的任务，完成时本次消耗报 0；从没记过的，要填「本次消耗工时」才能完成。开始、继续、激活沿用任务的预计剩余（没有就用最初预计），两者都为 0 时要填「预计剩余工时」。缺工时的回写会记为失败，在 Antumi 的回写记录里填好再重试；2027.1.0 之前的 Antumi 没有输入框，要到禅道里填。限制：取消任务没有 v1 接口，不提供。多人任务等禅道额外校验的情况以禅道的提示为准。

## 独立开发

要求 Node >=22.13。SDK 是 npm 上的 `@antumi/plugin-sdk`，不依赖 Antumi 源码或私有 workspace 包：

```sh
# 在仓库根目录安装
npm ci
npm run check --workspace antumi-plugin-zentao
```

`check` 执行类型检查、带模拟 API 的单元测试和构建，得到 `dist/plugin/` 以及 `dist/antumi-plugin-zentao-0.3.0.zip`。ZIP 已打包全部运行时依赖。SDK 正式发布到 npm 后可替换 file 依赖并更新锁文件。

API 地址字段带 `bindsCredential: true`；接口请求禁止跟随 HTTP 重定向，防止 Token 被发到其他站点。图片只从 API 地址所在站点、部署目录之内下载，Token 只发给该站点；跳转到别处时不带 Token，且 https 站点只接受 https 跳转。stdout 专供 SDK 使用，日志写 stderr；不记录 Token 或完整敏感响应。

## GitHub 分发

在 [flyhero/antumi-plugins](https://github.com/flyhero/antumi-plugins) 中独立发布，标签格式为 `zentao-vX.Y.Z`。构建产物仍是 `dist/antumi-plugin-zentao-X.Y.Z.zip`，插件 ID、来源 ID、凭据和配置格式不变。

构建、发布与历史导入说明见 [仓库说明](../../README.md)。旧版 Antumi 可在安装时指定 Release 标签及 ZIP 文件；新版宿主支持按插件标签前缀检查更新。

## API 依据

- 获取 Token（`POST /tokens`）：路由和返回值见禅道源码 `api/v1/entries/tokens.php`
- [我的个人信息](https://www.zentao.net/book/api/665.html)
- [执行任务列表](https://www.zentao.net/book/api/715.html)
- [任务详情](https://www.zentao.net/book/api/717.html)
- [产品 Bug 列表](https://www.zentao.net/book/api/720.html)
- [Bug 详情](https://www.zentao.net/book/api/722.html)
- [产品需求列表](https://www.zentao.net/book/api/691.html)
- [需求详情](https://www.zentao.net/book/api/695.html)
- [开始任务](https://www.zentao.net/book/api/967.html)、[暂停任务](https://www.zentao.net/book/api/968.html)、[继续任务](https://www.zentao.net/book/api/969.html)、[完成任务](https://www.zentao.net/book/api/970.html)、[关闭任务](https://www.zentao.net/book/api/1200.html)
- [解决 Bug](https://www.zentao.net/book/api/1181.html)、[关闭 Bug](https://www.zentao.net/book/api/1121.html)、[激活 Bug](https://www.zentao.net/book/api/1142.html)
- [关闭需求](https://www.zentao.net/book/api/1060.html)；激活任务（`/tasks/{id}/active`）和激活需求（`/stories/{id}/active`）文档未列出，路由见禅道源码 `config/apiv1.php`
