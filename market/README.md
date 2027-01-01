# Antumi 插件市场索引与扫描

`plugins.json` 是 Antumi「插件市场」的索引：列出可安装的插件，来源可以是任何 GitHub 仓库。应用只安装索引里列出的版本，并校验 ZIP 的 SHA-256。每个被列出的版本都会经过自动扫描。

**扫描是「已扫描」，不是「安全」。** 它是基于规则的静态检查，不用任何 AI 模型，只抬高做坏事的门槛，不能证明一个插件没问题。应用界面也只会写「已扫描」。

## 提交一个插件

第一次写插件，先看[插件开发入门](https://github.com/flyhero/antumi/blob/main/docs/PLUGIN-DEVELOPMENT.md)（[English](https://github.com/flyhero/antumi/blob/main/docs/PLUGIN-DEVELOPMENT.en.md)），里面有从模板到提交的分步做法和常见拦截的改法。

先在自己的仓库按 Release 发布插件 ZIP：根目录有 `manifest.json`，写明 `name`、`description`（英文描述写在 `translations.en.description`），用 `access` 如实声明它需要的权限、网络、文件和外部程序；`version` 与标签一致（`1.0.0`、`v1.0.0` 或 `<前缀>1.0.0`），ZIP 名为 `<名称>-<version>.zip`。可先在本地扫描：`node market/scan.mjs 你的插件.zip`，退出码 0 表示干净，1 有发现，2 表示包本身无效。

然后任选一种方式提交：

1. **填表（推荐）**：打开[提交插件到插件市场](https://github.com/flyhero/antumi-plugins/issues/new?template=submit-plugin.yml)，填仓库和 Release 标签，Release 有多个 ZIP 时再填文件名。`Market submission` 工作流下载并扫描这个 Release，生成条目，开一个 PR，并在 issue 里回复 PR 链接和扫描结论；不能上架时回复原因，修改 issue 即重新提交。
2. **用脚本生成条目**：`node market/entry.mjs owner/repo 标签 [--asset 文件名.zip] [--write]` 打印条目和扫描结论，`--write` 把它按 `id` 顺序写进 `plugins.json`，然后提 PR。设置 `GITHUB_TOKEN` 可避开 API 限速。
3. **手写条目**：在 `plugins.json` 的 `plugins` 里按 `id` 顺序加一条，字段见下，`sha256` 用 `shasum -a 256` 计算，`scanned.rules` 填当前规则集版本，然后提 PR。

前两种生成同样的条目：`descriptionEn` 取 `translations.en.description`，没有时用 `description`，超过 400 字符的描述会截短；`tagPrefix` 只在标签不是 `version` 或 `v` + `version` 时写。以下情况不生成：manifest 的版本与标签不符、扫描有 `block` 发现、`antumi.` 开头的 id 不来自本仓库、manifest 缺 `name` 或 `description`、Release 是草稿或预发布、有多个 ZIP 却没指明、同一 id 已由别的仓库列出或已列出的版本不比它旧。

PR 上的 Market scan 工作流按条目里的地址下载 Release 资产，核对 SHA-256，扫描并把报告写进任务摘要，同时上传为产物；有 `block` 发现或元数据对不上时任务失败。填表开出的 PR 不会触发它（工作流令牌开的 PR 不触发其他工作流），由提交工作流自己扫描，报告写在 PR 正文里。第一次在本仓库提 PR 的贡献者，工作流要等维护者批准才会运行；填表没有这一步。哪种方式都不会自动合并。

条目示例：

```json
{ "id": "acme.demo", "name": "Demo", "description": "…", "descriptionEn": "…",
  "author": "acme", "repository": "acme/plugins", "tagPrefix": "demo-v",
  "tag": "demo-v1.0.0", "version": "1.0.0", "asset": "antumi-plugin-demo-1.0.0.zip", "sha256": "…",
  "code": true, "contributes": ["sources"],
  "access": { "antumi": [], "network": ["https://api.acme.dev"], "files": [], "processes": [] },
  "scanned": { "at": "2026-12-12", "rules": 5 },
  "icon": { "path": "M4 5h12M4 10h12M4 15h7" } }
```

`author` 必须是仓库所有者；`antumi.` 开头的 id 只属于 `flyhero/antumi-plugins`；`tag` 是 `tagPrefix + version`（没有前缀时为 `version` 或 `v` + `version`）；资产名是 `<名称>-<version>.zip`；`access`、`contributes` 和可选的 `icon` 必须与包内 `manifest.json` 一致：manifest 里有路径图标 `icon` 时原样抄进条目（实心图标带 `"fill": true`，`false` 和不写一样，不写进条目）；是包内的图片文件（`{ "file": … }`，见下）时，条目里写 `{ "data": "data:image/svg+xml;base64,…" }` 或 `{ "data": "data:image/png;base64,…" }`，即该文件原始字节的 base64，必须逐字一致；没有就不写。`contributes` 里有 `fileViewers` 时，条目还要写 `fileExtensions`：各个预览支持的扩展名合在一起，去重后按字母排序，例如 `["docx", "xls", "xlsx"]`；没有 `fileViewers` 就不能写。manifest 里有 `platforms`（支持的系统）时，条目也要写，按字母排序，例如 `["macos", "windows"]`；没有就不写。manifest 的 `env` 不为空时，条目也要写 `env`，去重后按字母排序；没有就不写。`beforeTool` 写了 `"members": true` 时，条目也要写 `"members": true`；没有就不写。`node market/index.mjs` 校验整个索引，`data` 图标解码后同样要过下面的图标文件检查。

**插件图标的两种写法。** 一是一条 SVG 路径 `{ "path": "…", "fill"?: true }`，按应用的主题色画；二是包里自带的标志 `{ "file": "assets/logo.svg" }`，按文件原本的颜色显示，适合多色的平台标志。`file` 必须是包内的 `.svg` 或 `.png`（扩展名小写），路径规则与其他贡献的文件相同（不能是绝对路径、不能含 `..`、`.` 段、反斜杠或 NUL），最大 16 KiB，内容要与扩展名相符：PNG 以 8 字节 PNG 签名开头；SVG 是 UTF-8 的 XML 文本，根元素是 `<svg`（前面只能有 XML 声明、注释和空白）。SVG 里出现以下任一项即被拒绝：`<script`、`foreignObject`、任何 `on…=` 事件属性、指向本文件 `#片段` 以外的 `href`/`xlink:href`（因此 `<use>` 不能引用外部文件）、指向 `#片段` 以外的 `url(`、`<image`、`<!ENTITY` 或 `<!DOCTYPE`、CSS 的 `@import`、任何反斜杠（CSS 转义可以藏起一个 `url(`）。这些检查与应用一致（`manifest-contract.mjs` 的 `iconFileProblem`）；图标文件缺失或不合格时整个包无效（退出码 2），与清单里的图标不是路径时一样。本仓库的构建（`scripts/build.mjs`）把清单声明的图标文件从插件目录的同一路径复制进 `dist/plugin/` 和 ZIP，并在打包前做同样的检查。

## 首次上架：维护者看什么

首次上架必须由人合并。填表提交需要仓库里有 `market-submission` 标签，并在仓库设置里打开「Allow GitHub Actions to create and approve pull requests」。维护者看三件事：

- **扫描报告**：没有 `block`；每条 `review` 都能解释。
- **访问清单**：报告里的「Access it asks for」。每一项权限、域名、文件、外部程序都应当是这个插件的功能确实需要的，`why` 能说明原因。
- **id 不是别人的名字**：插件 id、名称和描述不冒充已有的插件或某个产品，作者与仓库所有者一致。

建议用分支保护或 CODEOWNERS 要求 `market/plugins.json` 的 PR 经维护者批准。

## 之后的版本自动进入

`Market discover` 工作流每天运行一次：对每个已列出的插件，找最新的、非草稿、非预发布的 Release（按 `tagPrefix` 过滤，按同名前缀挑资产），比索引新就下载、核对、与已列出的版本对比扫描。

- 没有 `block`，没有新增的 `review` 发现，且访问清单没有增加：直接更新条目并提交到默认分支。
- 否则开一个 PR，正文是 Markdown 报告，交给维护者。关闭的 PR 视为拒绝，不会重复开。

「访问增加」指新增了权限、域名、文件、外部程序、`networkFromSettings`（访问用户在设置里填的地址）、浏览器站点、环境变量、MCP 服务、一直运行的后台、对成员操作的询问，从无代码变为有代码，或新引入 `fs`、`child_process` 等模块。例外：上一版完全没有 `access` 字段时，首次声明的域名、文件、外部程序不算增加（应用同样这样处理），只有新的 Antumi 权限算。

## 下载量和更新日期

同一个工作流随后运行 `node market/stats.mjs <输出文件>`，把每个插件的下载量和当前上架版本的发布时间写进 `market-stats` 分支的 `stats.json`。这个分支始终只有一个提交，不改 `plugins.json`，也不在 `main` 留下每日提交。

- **下载量**是 GitHub 对这个插件所有版本 ZIP 的下载计数之和（按同名前缀匹配，不含草稿）。更新、重装和市场自己的扫描也计在内，所以应用里写「下载」，不写「安装」。改了 ZIP 的名称前缀或删掉旧 Release，对应的次数就不再计入。
- 应用在详情页始终显示下载量，卡片上满 100 次才显示；市场可按最近更新排序，不按下载量排序。
- 某个仓库读取失败时保留它上次的数字。

## 下载里程碑

统计之后，工作流看第三方插件有没有跨过 50、100、500、1,000、5,000、10,000、50,000、100,000 次下载。跨过时画一张海报，在固定的 [Issue #10](https://github.com/flyhero/antumi-plugins/issues/10) 里发一条评论并 @ 作者；同一天的几个插件合成一条，一次跨过几档只说最高的一档，每一档只说一次。官方插件不参与。海报和已通知的记录（`announced.json`）在 `market-milestones` 分支；删掉这个分支等于从头记录，那一次不会通知任何人。

手动出图：运行 `Milestone poster` 工作流，或在本地 `npm ci` 后运行 `node market/poster.mjs <插件 id> [次数] [输出.png]`（需要 Chrome）。不给次数时取已达到的最高一档，没达到的次数不画。

## 规则

每条规则有固定 id 与级别：`block` 必须修复，`review` 交给人判断。规则集版本 `RULE_SET` 写入报告和索引，规则变化时递增；当前是 24（第 2 版加入宿主调用与事件的范围检查；第 3 版加入 `network/same-site-host`；第 4 版加入视图、`@` 引用、发送前上下文、主题与配色的检查；第 5 版检查插件图标 `icon`：只能是一条 SVG 路径（线条，或带 `fill` 的实心图形，最多 2048 字符），并要与索引条目一致；第 6 版检查页面的 `placement`：只能是 `sidebar` 或 `settings`，最多一个页面是 `settings`；第 7 版允许图标是包内的 `.svg` 或 `.png` 文件，按上面的检查拒绝不合格的文件，索引里以 `data` URL 列出并与包内文件逐字比对；第 8 版不再对后台入口报 `env/whole-object`，`.startsWith('https://')` 这类协议头检查也不再算作地址；第 13 版把技能按“含 `SKILL.md` 的目录”、宠物按目录核对，以前会误拦，并且不再把页面里的 `host.call`（调插件自己的后台）当作宿主方法；第 14 版加入文件预览 `fileViewers`，并用 `viewer/network` 拦下在预览目录里提到 WebRTC 或预连接的包，页面策略管不到这两样；第 15 版加入记忆库 `memory`；第 16 版检查插件设置的 `bindsCredential` 和 `requiredUnless`，并要求用了它们或 `memory` 的插件在 `engines.antumi` 的每个候选范围明确写出 `>=0.23.4-beta.4` 或更高的下限；第 17 版允许按钮放到输入框上方和发送旁边；第 18 版加入读写草稿的命令（`commands[].draft`）；第 19 版加入支持的系统 `platforms`；第 20 版加入通过 Antumi 读取 PR（`pullRequests:read`）；第 21 版把插件读取的环境变量 `env` 写进索引；第 22 版加入选模型和选文件夹；第 23 版加入一直运行的后台和对成员操作的询问；第 24 版加入移交会话和页面徽标的宿主方法；已列出的版本要按新规则集重新扫描）。

| 类别 | 规则 id（级别） | 检查什么 |
| --- | --- | --- |
| 包结构 | `package/path-escape`、`symlink`、`native-binary`、`executable-file`、`entry-missing`、`undeclared-code`、`contributed-path-missing`、`mcp-main-not-script`（block）；`markup-script`（review） | 路径不越界、无符号链接、无原生二进制/可执行文件（按扩展名和 ELF/Mach-O/PE 头判断，含 `.wasm`）；声明的入口和贡献的文件都在包内；没有 `entry` 的包除声明的 `mcpServers[].main` 和文件预览目录外不含 JS；`mcpServers[].main` 是 agent 运行的脚本，算作代码：索引的 `code` 为 true，它必须是 `.js`/`.mjs`/`.cjs`，并和入口一样过下面所有代码规则（可读性、动态代码、网络、文件、进程、环境变量）。包超过 32 MiB、2048 个条目、或 ZIP 目录与内容不符时为无效包（退出码 2）。 |
| 可读性 | `code/parse-error`、`minified`、`obfuscated`（block）；`encoded-blob`（review） | 每个 JS 都能解析；平均行长 > 200 且文件 ≥ 1 KiB，或超过一半字符在 1000 字符以上的长行；`_0x…` 标识符 ≥ 5 个；转义的 ASCII 字符占比 > 5%；几乎只由 `[]()!+` 写成；≥ 1024 字符的 base64 字符串字面量。真实插件的实测值是平均行长 36 到 41，转义 ASCII 占比不超过 0.6%。 |
| 动态代码 | `dynamic/eval`、`function-constructor`、`vm`、`webassembly`、`process-binding`、`module-load`（block）；`import`、`require`（review） | `eval`、`new Function`、`vm` 模块、WebAssembly 编译、`process.binding`/`dlopen`、`Module._load`；参数不是字面量的 `import()`、`require()`（含 esbuild 的 `__require`）。 |
| 网络 | `network/undeclared-host`、`plain-http`、`raw-socket`（block）；`same-site-host`、`mentioned-host`、`mentioned-plain-http`、`dynamic-host`（review） | 见下。 |
| 进程与文件 | `process/undeclared`、`files/undeclared`、`files/antumi-data`（block） | 引入 `child_process`、`worker_threads`、`cluster` 需要非空 `access.processes`；引入 `fs`、`fs/promises` 需要非空 `access.files`。覆盖 `import`、`import()`、`require`、`__require`、`createRequire`、`process.getBuiltinModule`。 `files/antumi-data`：代码或 `access.files` 里出现 Antumi 自己的数据目录（`~/.antumi`）就拦下，插件用自己的 `dataDir` 和宿主方法；带空格的一句话不算路径。 |
| 环境变量 | `env/undeclared`、`env/dynamic-read`（block）；`env/runtime-variable`、`env/whole-object`（review） | 读取的 `process.env.NAME` 必须在 `env` 里；`process.env[x]` 为 block；展开、遍历或整体传递 `process.env` 为 review，后台入口（`entry.main`）除外：Antumi 启动它时只交给它 `env` 里声明的变量，MCP 脚本则带着 agent 的全部环境变量；`NODE_ENV`、`NO_COLOR`、`*_PROXY` 等常见运行时变量为 review。 |
| 宿主调用与事件 | `host/scope-missing`、`events/scope-missing`、`access/backend-without-access`（block）；`host/dynamic-method`、`host/unknown-method`（review） | 插件的后台可以向 Antumi 要数据（任务、会话、代码改动等）。代码里每个宿主调用的方法，对应的范围都必须写在 `access.antumi` 里：扫描找出 `host.call('方法名', …)`（接收者叫 `host`，含 `context.host`）和存储的简写 `host.storage.get/set/delete/keys`，按 `host-methods.mjs` 里的「方法 → 范围」表核对。订阅的每个事件所需的范围同样必须在 `access.antumi` 里。声明了 `events`、`schedules`、`commands` 或 `fileViewers` 却完全没有 `access` 的插件被拦下：带代码的插件都要写访问清单，什么都不用就写空的。方法名不是字符串字面量的调用为 `review`，表里没有的方法也是 `review`（可能是拼错，也可能是表该更新了）。 |
| 界面、钩子与外观 | `prompt/scope-missing`、`memory/scope-missing`、`hook/scope-missing`、`draft/scope-missing`、`styles/palette-invalid`、`styles/theme-invalid`、`package/page-directory`（block） | 见下。 |
| 与索引一致 | `index/mismatch`、`index/previous-mismatch`（block） | `--index-entry` 时，id、版本、`icon`、`access`、`code`、`contributes`、`fileExtensions`、`platforms`、`env`、`members` 必须与条目相同（图标文件按 `data` URL 逐字比较）；`--previous` 的包必须是同一个插件。 |

**网络规则的细节。** 从 AST 的字符串字面量和模板开头里取出 `http(s)://`、`ws(s)://` 地址。主机按「源」精确匹配 `access.network` 与 `browserSites` 的 `origin`/`requestOrigins`：不支持通配，子域名要单独列（`api.acme.dev` 不覆盖 `acme.dev`），显式端口要与声明相同（默认端口等价），`wss` 按 `https`、`ws` 按 `http` 对待。`localhost`、回环地址、`example.*` 等保留域名，以及标准标识用的地址（W3C、JSON Schema、WHATWG、IETF、MDN 等，及 `.dtd`/`.xsd` 路径）不检查。整个字符串就是一个地址时视为请求目标，未声明为 `block`；地址夹在一句话里（多见于依赖的报错或文档链接）只算 `review`，因为无法确定它是不是被请求。`https://${host}` 这类主机在运行时才拼出来的为 `review`（只有协议头、作为 `.startsWith()` 参数的字面量是检查，不算地址），且这类插件（例如用户自填站点地址）无法在静态声明里列全；这类插件可在 `access` 里写 `networkFromSettings: true`，但代码里写死的主机仍须由 `access.network` 或 `browserSites` 覆盖。

**同站点的主机。** 整串是地址、但主机不在声明里时，若它与某个已声明的源属于同一站点，报 `network/same-site-host`（review）而不是 block：多半是展示给用户的链接（如「创建令牌」页面），维护者要确认它没有被请求。同站点指可注册域相同：取最后两段，最后两段是 `com.cn`、`co.uk` 这类常见的二级后缀时取最后三段（表内只列了少数几个）。共享托管或用户内容的域名（`github.io`、`githubusercontent.com`、`pages.dev`、`amazonaws.com` 等，完整列表在 `scan.mjs`）下的子域名属于不同的人，永远不算同站点，所以已声明的 `mine.github.io` 不会放行 `other.github.io`；这张表宁可多拦。IP 地址从不算同站点。与其他 review 一样，上一版已有同样的发现时标为「已存在」，只有首次出现才需要人看。

**宿主调用规则的细节。** 只查后台和 MCP 脚本：页面目录里的 `host.call` 调的是插件自己的后台，不在此列。`host-methods.mjs` 是一份从 Antumi 主仓库协议（`pluginHostMethods`、`PLUGIN_EVENT_SCOPES`）抄来的表，协议改了就要同步；文件开头写了怎么更新，`ANTUMI_REPO=<主仓库路径> npm test` 会把它和协议逐项对比，缺了或不一致时说明是哪一项。没有范围的方法（如 `storage.*`）仍要求有 `access`，因为没有访问清单的插件什么都得不到。包的清单里新增的声明（`settings`、`events`、`schedules`、`commands`、`menus`，以及指向插件命令的斜杠命令 `run`）按应用的格式检查，列在索引的 `contributes` 里。

**与上一版对比。** 带 `--previous` 时，报告列出新增的访问项、主机、Node 内置模块、环境变量、宿主方法和事件、增删的文件，并在 JSON 里设置 `accessWidened`。上一版里已有的 `review` 发现标为「已存在」，不再要求人看。

## 局限

- 这是静态扫描：只看打包后的单个文件里写得出来的东西。拆开拼接的字符串（如 `"ht" + "tps://"`）、间接取到的 `eval`、运行时下载代码、读取别的文件再执行，都可能绕过，故意规避的人总能做到。
- 页面 HTML、技能和提示词的文本内容不在检查范围；`<script>` 只报 `review`。
- `process.env` 经别名或经 SDK 的函数参数读取时，看不到具体变量名。
- 宿主方法名在运行时才拼出来的调用，只能报 `review`，看不到它要的是哪个范围；把 `host` 赋给别的变量名后再 `.call('字面量')` 也只在字面量恰好是已知方法时才看得到。
- 扫描抬高门槛、留下记录，并让每次访问范围的变化被人看到。

## 标记有问题的版本

发现某个已列出的版本有问题时，在 `flagged` 里加一条：`{ "id": "…", "versions": ["1.0.0"], "reason": "…", "reasonEn": "…" }`。这只是在索引里标记，应用会提示用户，不会替用户停用或卸载。

## 本地运行

`npm ci` 后：`node market/scan.mjs <zip> [--previous <旧版.zip>] [--index-entry <json 文件或内联 JSON>] [--json out.json] [--markdown out.md]`，`npm test` 含这些脚本的测试。解析 JS 使用 `typescript` 7 自带的原生服务（`typescript/unstable/sync`），包内容只在内存中解析，不写盘，不执行。

**视图、`@` 引用、发送前上下文、主题与配色（规则集 4）。** 清单的 `contributes` 还认 `views`（最多 8 个，`id` 不重复且不与页面同名；`slot` 为 `panel` 或 `overview`；`render` 为 `declarative` 或 `frame`，`frame` 必须有 `entry`、`declarative` 不能有）、`mentions`（最多 4 个）、`promptContext`（是一个对象，不是列表：`label` 加 `match`，`match` 至少有 `keywords` 或 `pattern`）、`markdownThemes` 与 `palettes`（各最多 8 个 `.json` 路径，不重复）。格式不对的清单是无效包，与应用的检查一致。`mentions` 由后台回答，和 `events`、`schedules`、`commands` 一样，没有 `access` 会被 `access/backend-without-access` 拦下。
- `prompt/scope-missing`：声明了 `promptContext` 却缺 `conversations:content` 或 `conversations:send`（缺哪个报哪个），应用会拒绝这样的清单。`pattern` 必须在应用允许的正则子集内（`prompt-pattern.mjs`，从协议的 `promptPatternProblem` 移植，不允许回溯构造、分组嵌套、反向引用等），否则清单无效。
- `styles/palette-invalid`、`styles/theme-invalid`：包里声明的配色或 Markdown 主题文件不符合应用的检查：超过大小（配色 16 KiB，主题 64 KiB）、不是 JSON、格式字段不对，或配色的值不是纯颜色（`style-files.mjs`，从协议的 `paletteValueProblem`、`PluginPaletteFile`、`PluginThemeShape` 移植）。主题的 CSS 由应用在使用时清理，这里不检查。声明了但包里没有的文件仍由 `package/contributed-path-missing` 报告。
- `frame` 视图的 `entry` 与页面入口一样处理：必须在包内，其中的 `<script>` 报 `package/markup-script`，目录里的 JS 过全部代码规则；另加 `package/page-directory`：入口必须是子目录里的 `.html`，且该目录不能包含插件入口（目录里的东西都会交给框架，后台不该被它读到）。这条也适用于 `pages`。
- `host-methods.mjs` 同步加入了 `ui.refresh`、`ui.setBadge`、`ui.clearBadge`（无需范围）和 `chat.card`（`conversations:send`），来源是协议的 `pluginViewHostMethods`。
- `contributions.test.mjs` 在设置 `ANTUMI_REPO` 时，从主仓库的 `plugin-styles.test.ts` 与 `plugin-prompt-match.test.ts` 里读出应用自己的取值表，逐项核对移植的代码；没有设置时用测试里的副本。

**工具、动手前拦下和按钮（规则集 10）。** `contributes` 还认 `tools`（最多 16 个，`name` 不重复，`inputSchema` 最多 8 KiB、顶层不能有 `oneOf`、`anyOf`、`allOf`、`$ref`）、`beforeTool`（是一个对象：`label` 加 `match`，`match.kinds` 必填，`keywords` 和 `pattern` 的限制同 `promptContext`）、`menus` 的 `titlebar` 与 `composer`（规则集 17 起还有 `composerHeader` 和 `composerActions`），以及命令的 `icon`（只能是一条 SVG 路径）。`tools` 由后台回答，没有 `access` 会被 `access/backend-without-access` 拦下。

- `hook/scope-missing`：声明了 `beforeTool` 却缺 `conversations:content` 或 `tools:refuse`（缺哪个报哪个），应用会拒绝这样的清单。
- 新的范围 `conversations:manage`、`tasks:edit`、`tools:refuse` 和对应的宿主方法已加入；旧版本没有、新版本加上，算扩大访问。
- 扫描不判断工具的说明写得对不对，也不判断标了 `readOnly` 的工具是否真的只读：这两样要人看。

**套餐额度（规则集 11）。** `contributes` 还认 `quotas`（最多 4 个，`id` 不重复，要有 `title`，`icon` 只能是一条 SVG 路径）。它由后台回答，没有 `access` 会被 `access/backend-without-access` 拦下。读额度常要运行命令行工具或请求接口，照常核对 `processes` 和 `network`。

**每日签到（规则集 12）。** `contributes.checkins` 最多 4 项，每项只接受 `id`、`target: { quota }` 和 IANA 时区 `timeZone`。每项指向同包声明的一份额度，签到 ID 和目标额度各自不能重复。额度需要 Node 入口和访问清单。带签到的插件必须在 `engines.antumi` 的每个候选范围明确写出 `>=0.23.4-beta.3` 或更高的下限，以免旧客户端安装后丢掉签到声明。

扫描只核对声明。审核代码时还要确认查询不会发起领取，领取前核对账号和服务日，结果不明时不重试。

**文件预览（规则集 14）。** `contributes.fileViewers` 最多 8 个，每个有 `id`（与页面、视图共用一套，不能重复）、`title`、`extensions`（1 到 32 个，不重复，小写，不带点）和 `entry`。`entry` 与页面入口的规则相同：子目录里的 `.html`，该目录不能包含插件入口，`<script>` 报 `package/markup-script`。

- 只有文件预览的插件可以没有 `entry`，这时预览目录里允许有 JS。索引的 `code` 仍为 true，也仍要有 `access`（可以全空）。从没有代码变为有预览，算扩大访问。
- 只属于预览目录的文件不报网络主机（`network/undeclared-host`、`plain-http`、`same-site-host`、`mentioned-host`、`mentioned-plain-http`、`dynamic-host`）：Antumi 用内容安全策略禁止预览页面联网，解析库里常见的命名空间地址不会被请求。`network/raw-socket` 和其他规则照常适用。
- 不适用这条例外的情况：同一目录也被页面或视图使用；文件是 MCP 脚本或在技能目录里；预览目录之外的代码按相对路径引入了预览目录里的文件，因为那样它会在 Node 里运行，整个包的预览文件都恢复网络检查。
- 扫描不判断预览是否正确显示文件，也看不出它显示的内容有没有误导，要人看。

**记忆库（规则集 15）。** `contributes.memory` 是一个对象，不是列表：`label`（1 到 64 个字符），可带 `translations` 和布尔值 `remember`。它要有 Node 入口；缺 `conversations:content` 或 `conversations:send` 时报 `memory/scope-missing`（缺哪个报哪个），应用会拒绝这样的清单。

**改写草稿的命令（规则集 18）。** 命令可以写 `draft: true`：用户从输入框的按钮运行时，它拿到还没发出的文字，并把改写后的放回去。这样的命令要有范围 `composer:draft`，缺了报 `draft/scope-missing`，应用会拒绝这样的清单。旧版本没有、新版本加上，算扩大访问。审核时看它把草稿发给了谁：`access.network` 不为空，就要在说明里写清会发出去的内容。

**支持的系统（规则集 19）。** manifest 顶层可以写 `platforms`：`windows`、`macos`、`linux` 里的一个或几个，不重复；不写表示都支持。写了别的值或空列表，应用和扫描都会拒绝。认识这个字段的 Antumi 会在市场里标出来，系统不符时不让安装；更早的版本会忽略它。插件要用 `@antumi/plugin-sdk` 0.23.0 或更高版本打包，更早的 SDK 会去掉这一项。扫描不判断插件是否真的只能在这些系统上用，审核时对照说明和代码。

**读取 PR（规则集 20）。** 认识范围 `pullRequests:read` 和它的四个宿主方法 `pullRequests.get`、`pullRequests.checks`、`pullRequests.reviews`、`pullRequests.comments`，缺了范围报 `host/scope-missing`。旧版本没有、新版本加上，算扩大访问。它能读到用户的代码平台账号可见的任何 PR，包括私有仓库的，审核时看它把内容发给了谁。

**选模型和选文件夹（规则集 22）。** 认识宿主方法 `agents.models`（范围 `agents:read`）和 `conversations.setModel`（范围 `conversations:send`）。文本设置可以写 `folder: true`，不能带默认值，`engines.antumi` 的每个候选范围都要从 `>=0.26.0` 或更高写起；面板的 `when` 同样要 `>=0.23.5-beta.1` 或更高。选了文件夹的插件能让智能体在里面干活，审核时看它拿这个文件夹做什么。

**一直运行的后台和成员的操作（规则集 23）。** `contributes` 还认 `background`：一个对象，不是列表，有 `label`（1 到 64 个字符），可带 `translations`；它要有 Node 入口，没有 `access` 的包报 `access/backend-without-access`。`beforeTool` 可以写布尔值 `members`，为 `true` 时团队成员和委派成员操作前也会问它。用了其中任何一个，`engines.antumi` 的每个候选范围都必须明确写出 `>=0.27.0` 或更高的下限。应用按条目的 `contributes`（有没有 `background`）和 `members` 在安装前告诉用户。

**移交会话和页面徽标（规则集 24）。** 认识宿主方法 `conversations.handoff`（范围 `conversations:send`，缺了报 `host/scope-missing`）、`ui.setPageBadge` 和 `ui.clearPageBadge`（不需要范围）。
