# Hindsight

把 [Hindsight](https://hindsight.vectorize.io) 接成 Antumi 的记忆库：你发消息前，带上相关的记忆；发出后，把你说的话交给它保存。要求 Antumi >=0.23.4-beta.4。

可以用 Hindsight 云端（`api.hindsight.ai`），也可以用[自建的 Hindsight](#自建的-hindsight)。云端按它的文档实现，还没有用真实账号验证过。

## 安装与配置

在「设置 → 插件」安装 ZIP 或 `dist/plugin` 目录，然后打开它的设置。同时启用多个记忆库时只有一个生效，见 Antumi 的插件参考。

| 设置 | 说明 |
| --- | --- |
| 服务器地址 | 留空使用 Hindsight 云端；自建的 Hindsight 填完整地址，带上协议和端口。改了它，已保存的 API Key 会清除 |
| 连接安全 | 仅自建的 Hindsight 需要。默认只允许 https，以及本机和内网 IP 地址的 http |
| API Key | 没填服务器地址（用云端）时必填，在 Hindsight 控制台（ui.hindsight.ai）里创建；自建的服务器开启了认证才要填 |
| 记忆库名称 | 默认 `antumi`，对应 Hindsight 的 bank，第一次保存时自动创建。和其他工具填同一个，记忆就能互通 |
| 带回多少记忆 | 默认约 500 token，可选 250 到 2000，最多 4000 个字符 |
| 保存我说的话 | 默认开。关掉后只查找记忆，不保存消息 |
| 允许智能体添加记忆 | 默认关。打开后，读到外部内容的智能体可能被诱导写入你的记忆 |

Hindsight 不按相关程度设下限，会尽量填满「带回多少记忆」。记忆还少的时候，附上的内容里可能有不相关的。

## 自建的 Hindsight

用开源的 Hindsight 1.4.1 验证过。

1. **服务器地址**填接口的地址，例如 `http://localhost:8888`，不是网页控制台的地址（默认 9999 端口）。部署在子路径下时带上路径。
2. **API Key**：服务器默认没有认证，留空即可。设置了 `HINDSIGHT_API_TENANT_API_KEY` 就填它的值。
3. **http**：本机、回环地址和内网 IP（`10.x`、`172.16–31.x`、`192.168.x`、`169.254.x`）可以直接用 http。其他地址用 https，或在「连接安全」里选「允许任意 http 地址」，这时 API Key 和记忆都以明文传输。

记忆保存在你自己的服务器上，插件不再访问 Hindsight 云端。服务器提取记忆时，会把文字发给你给它配置的模型服务，这一步由服务器决定。

**没有 GPU 的服务器可能来不及**。Antumi 发消息前最多等 3 秒，而 Hindsight 查找记忆的时间主要花在重排模型上，消息越长、记忆越多就越慢。所以插件只用消息开头的 200 个字符，并且只查 Hindsight 整理好的观察（observation）。在一台 4 核、没有 GPU 的机器上，300 条记忆时约 1.8 秒；机器忙的时候会来不及，那条消息就多等约 2.5 秒，而且不带记忆。经常超时的话，可以给服务器配上 GPU 或在线的重排服务，或调低 `HINDSIGHT_API_RERANKER_MAX_CANDIDATES_LOW`。

关掉了整理（consolidation）的记忆库没有观察，发消息前什么也查不到，但智能体仍然可以用工具搜索。

## 发给 Hindsight 的内容

- 发消息前：消息开头的 200 个字符和当前时间，用来查找记忆。
- 发出后（开着「保存我说的话」时）：你的消息、发送时间，和一句说明这是用户说的话。不含智能体的回复。
- 不足 4 个字符的消息两样都不做。
- 智能体调用工具时：它给出的查询，或要添加的记忆。

保存是异步的，Hindsight 提取完才查得到，刚说过的话不一定马上能找到。哪些消息会问记忆库由 Antumi 决定。

## 给智能体的工具

| 工具 | 作用 |
| --- | --- |
| `hindsight_recall` | 搜索记忆，包括还没整理成观察的事实 |
| `hindsight_reflect` | 让 Hindsight 的模型综合多条记忆回答一个问题，较慢，会消耗模型用量 |
| `hindsight_retain` | 添加一条记忆，由 Hindsight 提取后保存，需要先允许 |

没有删除工具：Hindsight 不能按 id 删除单条记忆，整理出的观察也不能单独作废。要删除，请到它的控制台操作。

## 开发与验证

在仓库根目录执行：

```sh
npm ci
npm run check --workspace antumi-plugin-hindsight
```

构建产物为 `plugins/hindsight/dist/antumi-plugin-hindsight-<版本>.zip`，构建时会过一遍市场扫描，并用替身接口跑通打包后的后台。

接口依据：自建的以 Hindsight 1.4.1 的实际返回为准；云端见 [Hindsight 文档](https://hindsight.vectorize.io)。
