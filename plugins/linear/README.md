# Antumi Linear 插件

独立的 Antumi 任务来源插件，使用 Antumi Plugin SDK。支持个人 API Key 登录、团队 / 项目 / 指派人筛选、未完成事项同步、按 `ENG-123` 导入，以及描述和最多 20 条最近评论的 Markdown 快照。

## 在 Antumi 使用

在「设置 → 插件」安装 `dist/antumi-plugin-linear-0.3.0.zip`，或安装 `dist/plugin` 目录。在「设置 → 集成 → Linear」配置筛选条件并登录。

- 创建具有 **Read** 和 **Write** 权限的个人 API Key，可以限制为特定团队。只做同步时 Read 就够。
- 团队填写短标识（例如 `ENG`），项目填写 UUID；都可以留空。
- 指派给默认为 `@me`；可以填邮箱或留空同步所有人。
- 默认同步未完成事项，每次最多 200 项；不包含已归档事项。
- 使用 `ENG-123` 格式导入或重新拉取。

也可通过 `ANTUMI_LINEAR_TOKEN` 配置凭据。Token 由 Antumi 单独保存，不写入筛选设置或原文快照。插件不下载附件。

## 回写

在任务页的来源区块可以把进展写回 Linear 事项：

- **改状态**：列出事项所在团队的工作流状态（不含当前状态和「Duplicate」类状态，后者需要先在 Linear 里关联重复事项）。
- **写评论**：Markdown 原样发出，Linear 直接渲染。重试同一次写入不会发出重复评论。

「设置 → 集成 → Linear → 回写」预设了 Linear [默认工作流](https://linear.app/docs/configuring-workflows)的 In Progress 和 Done；默认工作流没有 In Review，团队加了才在提交验收里填。改过状态名的，选「自己填…」。

按规则回写时，Antumi 只改指派给你的事项：事项改派给别人（比如交给测试）后，不再改它的状态，也不再发评论。在任务页手动改状态、写评论不受这条限制；需要更新后的 Antumi。

评论同步会报告每条评论的作者：Linear 用户 ID（和回写时报告的当前账号、创建人、指派人是同一种 ID），以及是否机器人（评论记在集成或自动化名下，或作者是应用账号）。作者账号已删除、或由集成代写而没有 Linear 用户的评论不报告作者 ID。不声明 `commentMentions`：通过 API 发出的 Markdown 里写 `@名字` 是否会变成 Linear 提及没有确认，由 Antumi 在评论前写 `@名字` 文本。

写入需要 API Key 有 **Write** 权限。只有 Read 权限的旧 Key 照常同步，但回写会提示「没有写权限」；到 Linear 新建一个带 Write 权限的 Key，在「设置 → 集成 → Linear」重新登录即可。评论以 API Key 所属账号的身份发出。

## 独立开发

要求 Node >=22.13。仓库包含打包好的 SDK（`../../vendor/antumi-plugin-sdk-0.5.0.tgz`），无需克隆 Antumi，无需等待 SDK 的 npm 首次发布：

```sh
# 在仓库根目录安装
npm ci
npm run check --workspace antumi-plugin-linear
```

`check` 执行类型检查、带模拟 API 的单元测试和构建。生成：

```text
dist/plugin/manifest.json
dist/plugin/main.mjs
dist/antumi-plugin-linear-0.3.0.zip
```

ZIP 内已包含 SDK 和运行时依赖，安装时不需要 Node 或 npm。SDK 正式发布到 npm 后，可把 file 依赖改为发布版本并更新 package-lock.json；构建产物格式不变。

`manifest.json` 是设置字段的唯一来源；API 调用在 `src/linear-client.ts`，登录与设置校验在 `src/linear-source.ts`。日志只能写 stderr，不记录 Token。网络请求必须传递 AbortSignal。

## GitHub 分发

在 [flyhero/antumi-plugins](https://github.com/flyhero/antumi-plugins) 中独立发布，标签格式为 `linear-vX.Y.Z`。构建产物仍是 `dist/antumi-plugin-linear-X.Y.Z.zip`，插件 ID、来源 ID、凭据和配置格式不变。

构建、发布与历史导入说明见 [仓库说明](../../README.md)。旧版 Antumi 可在安装时指定 Release 标签及 ZIP 文件；新版宿主支持按插件标签前缀检查更新。

## API 依据

- [Linear GraphQL 与个人 API Key](https://linear.app/developers/graphql)
- [筛选](https://linear.app/developers/filtering)
- [分页](https://linear.app/developers/pagination)
- [官方 GraphQL Schema](https://github.com/linear/linear/blob/master/packages/sdk/src/schema.graphql)
