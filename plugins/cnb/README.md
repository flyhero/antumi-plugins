# CNB

将腾讯 CNB Issue 同步到 Antumi，导入 Markdown 正文与评论，持续同步新评论，并按用户配置关闭、重开 Issue 或发表评论。

插件 ID：`antumi.cnb`；来源 ID：`cnb`；版本：`0.1.0`；宿主要求：`>=0.22.3 <1.0.0`。
使用 SDK 0.8.0，保留 `commentSync`、`writeback`、`commentMentions` 和 `writebackRules`。用户已在 Windows Antumi 0.22.4 完成最终包的桌面与真实账号验收。

## 安装与配置

在 Antumi「设置 → 插件 → 从其他位置安装」选择本插件构建产物 `dist/antumi-plugin-cnb-0.1.0.zip`，再在「集成 → CNB」配置站点、筛选和访问令牌。

| 设置 | 说明 |
| --- | --- |
| 站点地址 | 默认 `https://cnb.cool`；可使用兼容 Open API 的自建站点，支持端口与部署子目录 |
| API 地址 | 公共云留空使用 `https://api.cnb.cool`；自建站点留空使用站点地址，可单独指定 API 域名或路径 |
| 仓库 | 可填多层组织路径或当前站点的仓库 URL；留空跨仓库同步与自己相关的 Issue |
| 事项范围 | 分配给我（默认）、我创建的，或仓库内全部（需指定仓库） |
| 状态 | 打开（默认）或关闭 |
| 标签 | 英文逗号分隔，匹配任意一个标签 |
| 高级筛选参数 | CNB Issues API 参数串，如 `filter=assigned&state=open&priority=P1`；同名参数覆盖结构化筛选 |

站点和 API 地址均与凭据绑定，修改任一地址后需重新登录。自建站点实际 API 入口以其部署文档为准；HTTPS 使用正常证书校验。
分页和更新时间排序由插件管理，最多同步 200 项；高级参数不接受重复键、密钥、自定义分页或排序。

## 访问令牌

在对应 CNB 站点的个人设置中创建访问令牌，私有仓库还需授权对应仓库资源，账号角色也须允许相应操作。

| 权限 | 用途 |
| --- | --- |
| `account-profile:r` | 验证账号，读取当前用户名 |
| `repo-issue:r` | 查询 Issue 列表与详情 |
| `repo-notes:r` | 导入与同步评论 |
| `repo-issue:rw` | 关闭或重新打开 Issue（需要回写时开启） |
| `repo-notes:rw` | 发表评论、@提及（需要回写时开启） |

只用同步时，前三项只读权限即可。Token 由 Antumi 保存，不放进来源设置或仓库。
自动化环境支持 `ANTUMI_CNB_TOKEN`；自建站点同时配置 `ANTUMI_CNB_BASE_URL`、`ANTUMI_CNB_API_BASE_URL`，与来源设置保持一致。
未指定站点的环境凭据只属于公共云，不会用于其他站点。

## 评论与回写

详情导入原始 Markdown、优先级、创建者、处理人、标签和最近 20 条评论。增量同步使用时间边界和评论 ID，处理分页及同一时间戳多评论。
插件提供当前用户、处理人、创建者、仓库归属及评论作者信息，供宿主应用回写与归属规则。

Issue 状态只有打开和关闭：完成阶段提供「关闭 Issue」预设，开始执行和提交验收不自动改状态。
是否启用评论同步与自动回写由 Antumi 设置控制，安装插件本身不会写入 CNB。
CNB API 没有文档化的评论幂等键，发评论不会自动重试；结果不确定时请先检查原事项。
暂不支持 Pull Request 或私有图片下载，正文与评论保留 Markdown 图片链接。

## 开发与验证

在仓库根目录执行：

```sh
npm ci
npm run check
# 仅检查或构建 CNB
npm run check --workspace antumi-plugin-cnb
npm run build --workspace antumi-plugin-cnb
```

本插件有 94 项测试，覆盖站点与凭据绑定、筛选与分页、评论同步及回写。
构建使用仓库公共脚本，并对实际 ZIP 运行独立进程握手、能力声明校验、JSON-lines 与本地 HTTP 全操作验证。
构建产物为 `plugins/cnb/dist/antumi-plugin-cnb-0.1.0.zip`；发布使用 `cnb-v0.1.0` 标签，创建标签须另行执行。

开发检查环境为 Ubuntu 26.04、Node 22.22.1。宿主安装器检查使用 Antumi 0.22.5-beta.2 未修改源码；开发侧未使用真实 CNB 账号。
2026-12-05，用户确认本插件最终 0.1.0 ZIP 在 Windows Antumi 0.22.4 完成验证，并逐项确认安装、登录、Issue 同步、多层组织、私有仓库、>100 条分页、Markdown 与评论导入、增量评论、关闭/重开、发表评论与 @提及，以及内网自建实例。上述真实场景结果来自用户验收，开发侧检查独立记录。

此前个人预研包 `wingood-xu.cnb` 不自动迁移到此身份。若最早个人包已占用 `cnb`，卸载也不会释放来源归属，应用独立测试配置复验。
已有其他 `antumi.cnb` 包时，更新仍受宿主版本重复及配置兼容检查约束；相同 ID 不保证配置兼容。

接口依据：[CNB Open API](https://docs.cnb.cool/zh/develops/openapi.html)、[官方 Swagger](https://api.cnb.cool/swagger.json)、[访问令牌说明](https://docs.cnb.cool/zh/guide/access-token.html)。
