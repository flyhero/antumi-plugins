import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { builtinModules } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { PackageError, isSafePath, readArchive } from './plugin-archive.mjs'
import { analyzeSource, isAntumiPath, readability } from './code-facts.mjs'
import { parseScripts } from './js-syntax.mjs'
import { BACKEND_KINDS, BEFORE_TOOL_SCOPES, DRAFT_SCOPE, MEMORY_SCOPES, PROMPT_CONTEXT_SCOPES, accessItems, asksMembers, contributedFiles, contributedFolders, contributionKinds, declaredOrigins, envNames, fileExtensions, frameDirectory, framedEntries, hasCode, iconDataUrl, iconFileProblem, iconOf, indexAccess, mcpMains, pageEntries, readManifest, viewerEntries } from './manifest-contract.mjs'
import { styleFileProblem } from './style-files.mjs'
import { EVENT_SCOPES, HOST_METHODS } from './host-methods.mjs'
import { renderMarkdown } from './scan-report.mjs'

// Bump when a rule is added, removed or changes what it flags; the index records it per version.
// 2: the host methods and events a plugin uses must be covered by access.antumi.
// 3: a host of a declared site that the list does not name is a review, not a block.
// 4: views, mentions, promptContext and shipped themes and palettes: a promptContext needs its two scopes,
//    a theme or palette must pass the app's checks, and a frame's entry is held to a page's directory rules.
// 5: the plugin's icon is one SVG path and must agree with the index. 6: a page's placement.
// 7: an icon may be an .svg or .png the package ships, held to the app's file checks and listed as a data URL.
// 8: the backend entry may use process.env as a whole, and value.startsWith('https://') is not a URL.
// 9: a path into Antumi's own data folder is a block.
// 10: tools for agents, beforeTool (which needs its two scopes), title bar and composer buttons, and the
//     host methods that manage conversations and edit tasks.
// 11: quotas shown in the status bar.
// 12: manual daily check-ins for plugin quotas.
// 13: a skill is a folder with a SKILL.md and a pet a folder, as the app requires; both used to be blocked.
//     A page's host.call is a call to the plugin's own backend, not a host method.
// 14: file viewers. Their frame has no network, so what lies only in their directories gets no host findings,
//     and the ways past that policy (viewer/network) are refused.
// 15: a plugin as the external memory store (contributes.memory), which needs its two scopes.
// 16: how a plugin's settings relate: bindsCredential and requiredUnless. engines.antumi must keep out
//     hosts that would drop either or a memory store, as it has for check-ins.
// 17: buttons above the input and beside send (menus.composerHeader, menus.composerActions).
// 18: commands that rewrite the message being written (commands[].draft), which need composer:draft.
// 19: the systems a plugin is limited to (platforms), which must be known names and agree with the index.
// 20: reading pull requests through Antumi (pullRequests.*), which needs pullRequests:read.
// 21: the environment variables a plugin reads (env), which must agree with the index.
// 22: choosing a model (agents.models, conversations.setModel) and a setting that is a folder, which
//     engines.antumi must keep older hosts out of, as it now does for a panel's when.
// 23: a process that stays (background) and a beforeTool asked about members too, which engines.antumi must
//     keep older hosts out of. Either one new is a widening, and members must agree with the index.
// 24: handing a conversation to another agent (conversations.handoff), which needs conversations:send, and page badges.
export const RULE_SET = 24

export const RULES = {
  'package/path-escape': ['block', 'An entry path is absolute, uses "..", or contains a backslash or NUL'],
  'package/symlink': ['block', 'A symbolic link in the package'],
  'package/native-binary': ['block', 'A native binary, library or WebAssembly module'],
  'package/executable-file': ['block', 'An executable or shell script file'],
  'package/entry-missing': ['block', 'The declared entry file is not in the package'],
  'package/mcp-main-not-script': ['block', 'An MCP server script that is not a .js, .mjs or .cjs file, so it would run unscanned'],
  'package/undeclared-code': ['block', 'JavaScript in a package that declares no entry, MCP server or file viewer for it'],
  'package/contributed-path-missing': ['block', 'A path the manifest contributes is not in the package'],
  'package/page-directory': ['block', 'A page, frame view or file viewer entry that is not an .html file in a subdirectory, or whose directory holds the plugin entry'],
  'viewer/network': ['block', 'A file viewer names WebRTC or a preconnect, which reach the network past its frame\'s policy'],
  'package/markup-script': ['review', 'A page or image holds a <script> that this scan does not read'],
  'code/parse-error': ['block', 'JavaScript that does not parse'],
  'code/minified': ['block', 'Minified code: lines far longer than hand-written or bundled source'],
  'code/obfuscated': ['block', 'Obfuscated code: mangled names, escaped ASCII strings or symbol-only code'],
  'code/encoded-blob': ['review', 'A very large base64-looking string literal'],
  'dynamic/eval': ['block', 'eval() builds code at run time'],
  'dynamic/function-constructor': ['block', 'The Function constructor builds code at run time'],
  'dynamic/vm': ['block', 'Imports the vm module'],
  'dynamic/webassembly': ['block', 'Compiles or instantiates WebAssembly'],
  'dynamic/process-binding': ['block', 'Reaches into process internals (binding, dlopen)'],
  'dynamic/module-load': ['block', 'Loads a module through Module._load'],
  'dynamic/import': ['review', 'import() with an argument that is not a string literal'],
  'dynamic/require': ['review', 'require() with an argument that is not a string literal'],
  'network/undeclared-host': ['block', 'A host the code talks to is not in access.network or browserSites'],
  'network/same-site-host': ['review', 'A host of a declared site that access.network does not name, typically a link shown to the user: a maintainer should confirm it is not requested'],
  'network/mentioned-host': ['review', 'A host named inside a longer string is not declared'],
  'network/plain-http': ['block', 'A plain http:// or ws:// host other than localhost'],
  'network/mentioned-plain-http': ['review', 'A plain http:// host named inside a longer string'],
  'network/dynamic-host': ['review', 'A URL whose host is assembled at run time'],
  'network/raw-socket': ['block', 'Imports net, tls, dgram, dns or http2, which no origin list can bound'],
  'process/undeclared': ['block', 'Imports child_process, worker_threads or cluster without access.processes'],
  'files/undeclared': ['block', 'Imports fs without access.files'],
  'files/antumi-data': ['block', "Names Antumi's own data folder (~/.antumi): a plugin keeps its files in dataDir and reads the rest through the host"],
  'env/undeclared': ['block', 'Reads an environment variable the manifest does not list'],
  'env/runtime-variable': ['review', 'Reads a common runtime variable the manifest does not list'],
  'env/dynamic-read': ['block', 'Reads process.env with a name computed at run time'],
  'env/whole-object': ['review', 'Uses process.env as a whole: spread, iteration, aliasing or passing it on'],
  'host/scope-missing': ['block', 'The code calls a host method whose scope access.antumi does not list (or the plugin has no access at all)'],
  'host/dynamic-method': ['review', 'A host call whose method is not a string literal, so its scope cannot be checked'],
  'host/unknown-method': ['review', 'A host method this scan does not know: a typo, one Antumi does not have, or one newer than the scan table'],
  'events/scope-missing': ['block', 'A subscribed event needs a scope that access.antumi does not list'],
  'prompt/scope-missing': ['block', 'A promptContext needs conversations:content and conversations:send in access.antumi'],
  'memory/scope-missing': ['block', 'A memory store needs conversations:content and conversations:send in access.antumi'],
  'hook/scope-missing': ['block', 'A beforeTool needs conversations:content and tools:refuse in access.antumi'],
  'draft/scope-missing': ['block', 'A command that rewrites the draft needs composer:draft in access.antumi'],
  'styles/palette-invalid': ['block', 'A palette file the app would refuse: too large, not JSON, the wrong shape, or a value that is not a plain colour'],
  'styles/theme-invalid': ['block', 'A Markdown theme file the app would refuse: too large, not JSON, or the wrong shape'],
  'access/backend-without-access': ['block', 'Declares events, schedules, commands, mentions, tools, quotas, check-ins or file viewers but has no access list'],
  'index/mismatch': ['block', 'The manifest does not match the index entry'],
  'index/previous-mismatch': ['block', 'The previous package is another plugin']
}

const SCRIPT = /\.(?:mjs|cjs|js)$/i
// What a frame's policy does not stop: WebRTC, and a connection opened ahead to a host whose name can carry data.
const PAST_POLICY = /RTCPeerConnection|\bpreconnect\b|\bdns-prefetch\b/i
const NATIVE_EXT = /\.(?:node|dll|so|dylib|exe|wasm)$/i
const EXECUTABLE_EXT = /\.(?:sh|bash|zsh|bat|cmd|ps1|command|com|msi|scr)$/i
const MARKUP = /\.(?:html?|svg)$/i
const PROCESS_MODULES = new Set(['child_process', 'worker_threads', 'cluster'])
const SOCKET_MODULES = new Set(['net', 'tls', 'dgram', 'dns', 'dns/promises', 'http2'])
const RUNTIME_ENV = /^(?:NODE_ENV|NODE_DEBUG|NO_COLOR|FORCE_COLOR|TERM|COLORTERM|CI|TZ|DEBUG|(?:HTTPS?|ALL|NO)_PROXY)$/i
// Hosts that identify a standard, never a service to call; nothing can be sent to them and read back.
const REFERENCE_HOSTS = /(?:^|\.)(?:w3\.org|json-schema\.org|spec\.whatwg\.org|ietf\.org|rfc-editor\.org|ecma-international\.org|tc39\.es|developer\.mozilla\.org|xmlsoap\.org|openxmlformats\.org|purl\.org)$/
const RESERVED_HOSTS = /(?:^|\.)(?:example\.(?:com|org|net)|example|test|invalid|localhost)$/
const BUILTINS = new Set(builtinModules)

export const THRESHOLDS = {
  minifiedAverageLine: 200,
  minifiedMinBytes: 1024,
  minifiedLongLineShare: 0.5,
  escapedAsciiShare: 0.05,
  mangledNames: 5,
  symbolOnlyShare: 0.8,
  blobLength: 1024
}

const isLoopback = (host) => host === 'localhost' || host.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(host) || host === '[::1]' || host === '0.0.0.0'
const isBuiltin = (name) => BUILTINS.has(name) || BUILTINS.has(name.split('/')[0])

function originOf(url) {
  try {
    const scheme = url.scheme === 'wss' ? 'https' : url.scheme === 'ws' ? 'http' : url.scheme
    return new URL(`${scheme}://${url.host}${url.port && url.port !== 'dynamic' ? ':' + url.port : ''}`).origin
  } catch {
    return `${url.scheme}://${url.host}`
  }
}

function covered(url, origins) {
  if (url.port === 'dynamic') {
    const scheme = url.scheme === 'wss' ? 'https' : url.scheme === 'ws' ? 'http' : url.scheme
    return [...origins].some((origin) => URL.canParse(origin) && new URL(origin).protocol === `${scheme}:` && new URL(origin).hostname === url.host)
  }
  return origins.has(originOf(url))
}

// Two-level public suffixes, so example.com.cn is one site and not "com.cn".
const TWO_LEVEL_SUFFIXES = new Set(['com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'co.uk', 'org.uk', 'ac.uk', 'co.jp', 'or.jp', 'ne.jp', 'com.au', 'net.au', 'org.au', 'com.hk', 'com.tw', 'org.tw', 'co.kr', 'or.kr', 'com.br', 'com.sg', 'co.in', 'co.nz', 'com.mx', 'com.tr', 'co.za'])
// Domains where subdomains belong to different people (hosting, user content, object storage), so
// owning one subdomain says nothing about another. This list errs on the side of blocking: a
// domain missing here lets a sibling host be reported as a review instead of a block.
const SHARED_DOMAINS = new Set(['github.io', 'githubusercontent.com', 'gitlab.io', 'pages.dev', 'workers.dev', 'vercel.app', 'netlify.app', 'herokuapp.com', 'web.app', 'firebaseapp.com', 'appspot.com', 'cloudfront.net', 'amazonaws.com', 'azurewebsites.net', 'blob.core.windows.net', 'r2.dev', 'myqcloud.com', 'aliyuncs.com', 'bcebos.com', 'glitch.me', 'repl.co', 'ngrok.io', 'ngrok-free.app', 'trycloudflare.com'])

// The site a host belongs to (its registrable domain), or null for an IP, a single label, or a
// shared-hosting domain.
export function siteOf(host) {
  const name = host.toLowerCase().replace(/\.$/, '')
  if (/^\d+\.\d+\.\d+\.\d+$/.test(name) || name.includes(':') || name.startsWith('[')) return null
  const labels = name.split('.')
  if (labels.length < 2) return null
  const site = labels.slice(-(TWO_LEVEL_SUFFIXES.has(labels.slice(-2).join('.')) ? 3 : 2)).join('.')
  if (site.split('.').length < (TWO_LEVEL_SUFFIXES.has(labels.slice(-2).join('.')) ? 3 : 2)) return null
  for (const shared of SHARED_DOMAINS) if (name === shared || name.endsWith(`.${shared}`)) return null
  return site
}

function sameSiteAsDeclared(host, origins) {
  const site = siteOf(host)
  return site !== null && [...origins].some((origin) => URL.canParse(origin) && siteOf(new URL(origin).hostname) === site)
}

// Whether a URL is worth a finding at all, and as what.
function ignorable(url) {
  if (url.dynamic) return false
  if (isLoopback(url.host) || RESERVED_HOSTS.test(url.host) || REFERENCE_HOSTS.test(url.host)) return true
  // DTD and schema identifiers name a document type, they are not fetched.
  return /\.(?:dtd|xsd|rng)$/i.test(url.path)
}

function analyze(bytes) {
  const archive = readArchive(bytes)
  const { entries, contents } = archive
  const manifestBytes = contents.get('manifest.json')
  if (!manifestBytes) throw new PackageError('manifest.json is missing at the root of the package')
  const read = readManifest(manifestBytes)
  if (!read.manifest) throw new PackageError(`manifest.json is invalid: ${read.errors.join('; ')}`)
  const manifest = read.manifest
  const icon = listedIcon(manifest, contents)

  const findings = new Map()
  const add = (rule, { file = '', line = 0, excerpt = '', detail } = {}) => {
    const key = `${rule}|${file}|${detail ?? excerpt}`
    const existing = findings.get(key)
    if (existing) return void existing.count++
    findings.set(key, { rule, severity: RULES[rule][0], message: RULES[rule][1], file, line, excerpt: excerpt.slice(0, 120), count: 1, key })
  }

  // Package structure.
  const names = new Set(entries.filter((e) => !e.directory).map((e) => e.name))
  for (const entry of entries) {
    if (!isSafePath(entry.name.replace(/\/$/, ''))) add('package/path-escape', { file: entry.name.slice(0, 120), detail: entry.name })
    else if (entry.symlink) add('package/symlink', { file: entry.name })
    else if (!entry.directory) {
      if (NATIVE_EXT.test(entry.name)) add('package/native-binary', { file: entry.name })
      else if (EXECUTABLE_EXT.test(entry.name) || entry.executable) add('package/executable-file', { file: entry.name })
      else if (hasNativeMagic(contents.get(entry.name))) add('package/native-binary', { file: entry.name, excerpt: 'native executable header' })
    }
  }
  if (manifest.entry && !names.has(manifest.entry.main)) add('package/entry-missing', { file: manifest.entry.main })
  for (const path of contributedFiles(manifest)) if (!names.has(path)) add('package/contributed-path-missing', { file: path })
  for (const path of contributedFolders(manifest)) if (![...names].some((name) => name.startsWith(`${path}/`))) add('package/contributed-path-missing', { file: path })
  // Antumi runs an MCP script on Node, and only a .js/.mjs/.cjs file is read by the code rules below.
  for (const main of mcpMains(manifest)) if (!SCRIPT.test(main)) add('package/mcp-main-not-script', { file: main })
  const within = (directories) => (file) => directories.some((directory) => directory && file.startsWith(directory))
  const inPage = within(pageEntries(manifest).map(frameDirectory))
  const inViewer = within(viewerEntries(manifest).map(frameDirectory))
  const inSkill = within((manifest.contributes.skills ?? []).map((skill) => `${skill.path}/`))
  // Runs in a viewer's frame and nowhere else: not in a page, nor on Node as an MCP server or a skill's script.
  const viewerOnly = (file) => inViewer(file) && !inPage(file) && !inSkill(file) && !mcpMains(manifest).includes(file)
  for (const name of names) {
    if (!inViewer(name) || !(SCRIPT.test(name) || /\.html?$/i.test(name))) continue
    const found = PAST_POLICY.exec(new TextDecoder().decode(contents.get(name)))
    if (found) add('viewer/network', { file: name, excerpt: found[0], detail: found[0] })
  }
  const allowedScripts = new Set([...(manifest.entry ? [manifest.entry.main] : []), ...mcpMains(manifest)])
  if (!manifest.entry) for (const name of names) if (SCRIPT.test(name) && !allowedScripts.has(name) && !viewerOnly(name)) add('package/undeclared-code', { file: name })
  // The app refuses a frame whose entry is not an HTML file in a directory of its own, since the whole
  // directory is served to the frame and the backend is not the frame's to read.
  for (const page of framedEntries(manifest)) {
    const directory = frameDirectory(page)
    if (!page.endsWith('.html') || !directory || manifest.entry?.main.startsWith(directory)) add('package/page-directory', { file: page })
  }
  for (const [kind, key] of [['palette', 'palettes'], ['theme', 'markdownThemes']]) {
    for (const { path } of manifest.contributes[key] ?? []) {
      const bytes = contents.get(path)
      const problem = bytes && styleFileProblem(kind, bytes)
      if (problem) add(`styles/${kind}-invalid`, { file: path, excerpt: problem })
    }
  }
  for (const [name, data] of contents) {
    if (MARKUP.test(name) && /<script[\s>]/i.test(new TextDecoder().decode(data))) add('package/markup-script', { file: name })
  }

  for (const { path } of manifest.access.files) if (isAntumiPath(path)) add('files/antumi-data', { file: 'manifest.json', excerpt: `access.files ${path}` })

  // Code.
  const scripts = new Map([...contents].filter(([name]) => SCRIPT.test(name)))
  const parsed = parseScripts(scripts)
  const origins = declaredOrigins(manifest)
  const facts = { hosts: new Set(), modules: new Set(), env: new Set(), hostMethods: new Set(), events: new Set(manifest.contributes.events ?? []) }
  const granted = (scope) => manifest.hasAccess && (scope === null || manifest.access.antumi.some((grant) => grant.scope === scope))
  const analyzed = new Map([...parsed].filter(([, { file: tree }]) => tree).map(([file, { file: tree, text }]) => [file, analyzeSource(tree, text)]))
  // A viewer's frame has no network, so an address there reaches nothing, unless other code loads the file into Node.
  const nodeLoadsViewer = [...analyzed].some(([file, code]) => !viewerOnly(file) && code.modules.some((m) => /^\.{1,2}\//.test(m.module) && inViewer(path.posix.join(path.posix.dirname(file), m.module))))
  const offline = (file) => viewerOnly(file) && !nodeLoadsViewer
  for (const [file, { text, errors }] of parsed) {
    const first = errors[0]
    if (first) add('code/parse-error', { file, line: lineAt(text, first.pos), excerpt: first.text })
    const shape = readability(text)
    const t = THRESHOLDS
    if ((shape.bytes >= t.minifiedMinBytes && shape.averageLine > t.minifiedAverageLine) || shape.longLineShare > t.minifiedLongLineShare) add('code/minified', { file, excerpt: `average line ${shape.averageLine} chars, longest ${shape.longest}` })
    if (shape.mangledNames >= t.mangledNames || shape.escapeShare > t.escapedAsciiShare || shape.symbolOnlyShare > t.symbolOnlyShare) add('code/obfuscated', { file, excerpt: `${shape.mangledNames} _0x names, ${(shape.escapeShare * 100).toFixed(1)}% escaped ASCII` })
    const code = analyzed.get(file)
    if (!code) continue
    const backendEntry = file === manifest.entry?.main && !mcpMains(manifest).includes(file)
    if (code.longestBlob >= t.blobLength) add('code/encoded-blob', { file, excerpt: `${code.longStrings} base64-like string(s), longest ${code.longestBlob} chars` })
    for (const d of code.dynamic) add(d.rule, { file, ...d })
    for (const m of code.modules) {
      facts.modules.add(m.module)
      const base = m.module.split('/')[0]
      if (m.module === 'vm' || m.module.startsWith('vm/')) add('dynamic/vm', { file, ...m, detail: m.module })
      if (PROCESS_MODULES.has(base) && !manifest.access.processes.length) add('process/undeclared', { file, ...m, detail: m.module })
      if (base === 'fs' && !manifest.access.files.length) add('files/undeclared', { file, ...m, detail: m.module })
      if (SOCKET_MODULES.has(m.module)) add('network/raw-socket', { file, ...m, detail: m.module })
    }
    for (const e of code.env) {
      if (e.kind === 'dynamic') add('env/dynamic-read', { file, ...e, detail: 'dynamic' })
      // Antumi starts the backend entry with only the variables the manifest lists, so passing its
      // process.env on reveals nothing more; an MCP script runs with the agent's whole environment.
      else if (e.kind === 'whole') { if (!backendEntry) add('env/whole-object', { file, ...e, detail: 'whole' }) }
      else {
        facts.env.add(e.name)
        if (!manifest.env.includes(e.name)) add(RUNTIME_ENV.test(e.name) ? 'env/runtime-variable' : 'env/undeclared', { file, ...e, detail: e.name })
      }
    }
    for (const p of code.antumiPaths) add('files/antumi-data', { file, ...p })
    if (!offline(file)) for (const u of code.urls) network(add, facts, origins, u, { file, line: u.line, excerpt: u.excerpt })
    // In a page, host is the page's bridge (connect()): its calls reach the plugin's own backend and
    // never Antumi's host, which checks scopes at run time whatever file a call comes from.
    if (!inPage(file) && !inViewer(file)) for (const h of code.hostCalls) {
      const where = { file, line: h.line }
      if (h.method === null) add('host/dynamic-method', { ...where, excerpt: h.excerpt, detail: 'dynamic' })
      else if (!Object.hasOwn(HOST_METHODS, h.method)) { if (h.via === 'host') add('host/unknown-method', { ...where, excerpt: h.excerpt, detail: h.method }) }
      else {
        facts.hostMethods.add(h.method)
        const scope = HOST_METHODS[h.method]
        if (!granted(scope)) add('host/scope-missing', { ...where, excerpt: `${h.method} needs ${scope ?? 'an access list'}: ${h.excerpt}`, detail: h.method })
      }
    }
  }
  for (const event of manifest.contributes.events ?? []) {
    const scope = EVENT_SCOPES[event]
    if (scope && !granted(scope)) add('events/scope-missing', { file: 'manifest.json', excerpt: `${event} needs ${scope}`, detail: event })
  }
  if (manifest.contributes.promptContext) {
    for (const scope of PROMPT_CONTEXT_SCOPES) if (!granted(scope)) add('prompt/scope-missing', { file: 'manifest.json', excerpt: `promptContext needs ${scope}`, detail: scope })
  }
  if (manifest.contributes.memory) {
    for (const scope of MEMORY_SCOPES) if (!granted(scope)) add('memory/scope-missing', { file: 'manifest.json', excerpt: `memory needs ${scope}`, detail: scope })
  }
  if (manifest.contributes.beforeTool) {
    for (const scope of BEFORE_TOOL_SCOPES) if (!granted(scope)) add('hook/scope-missing', { file: 'manifest.json', excerpt: `beforeTool needs ${scope}`, detail: scope })
  }
  for (const command of manifest.contributes.commands ?? []) {
    if (command.draft && !granted(DRAFT_SCOPE)) add('draft/scope-missing', { file: 'manifest.json', excerpt: `command ${command.id} needs ${DRAFT_SCOPE}`, detail: command.id })
  }
  const backend = [...[...BACKEND_KINDS, 'fileViewers'].filter((kind) => manifest.contributes[kind]?.length), ...(manifest.contributes.background ? ['background'] : [])]
  if (backend.length && !manifest.hasAccess) add('access/backend-without-access', { file: 'manifest.json', excerpt: `declares ${backend.join(', ')}`, detail: backend.join(',') })
  for (const server of manifest.contributes.mcpServers ?? []) {
    if (!server.url) continue
    const u = new URL(server.url)
    network(add, facts, origins, { scheme: 'https', host: u.hostname, port: u.port || null, own: true, dynamic: false, path: u.pathname }, { file: 'manifest.json', excerpt: `mcpServers ${server.name}: ${server.url}` })
  }
  return { archive, manifest, icon, findings: [...findings.values()], facts, sha256: createHash('sha256').update(bytes).digest('hex') }
}

// The icon as the index lists it. A shipped file travels as a data URL of the bytes scanned here; one
// the app would refuse makes the package invalid, as a manifest icon that is not a path does.
function listedIcon(manifest, contents) {
  const { icon } = manifest
  if (!icon?.file) return icon
  const bytes = contents.get(icon.file)
  if (!bytes) throw new PackageError(`icon file ${icon.file} is not in the package`)
  const problem = iconFileProblem(icon.file, bytes)
  if (problem) throw new PackageError(`icon file ${icon.file} ${problem}`)
  return { data: iconDataUrl(icon.file, bytes) }
}

function network(add, facts, origins, url, where) {
  if (url.dynamic) return void add('network/dynamic-host', { ...where, detail: `${url.scheme}://${url.host}` })
  if (ignorable(url)) return
  const origin = originOf(url)
  facts.hosts.add(origin)
  if (url.scheme === 'http' || url.scheme === 'ws') return void add(url.own ? 'network/plain-http' : 'network/mentioned-plain-http', { ...where, detail: origin })
  if (covered(url, origins)) return
  const rule = !url.own ? 'network/mentioned-host' : url.port !== 'dynamic' && sameSiteAsDeclared(url.host, origins) ? 'network/same-site-host' : 'network/undeclared-host'
  add(rule, { ...where, detail: origin })
}

function hasNativeMagic(data) {
  if (!data || data.length < 4) return false
  const magic = ((data[0] << 24) | (data[1] << 16) | (data[2] << 8) | data[3]) >>> 0
  if ([0x7f454c46, 0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(magic)) return true
  if (data[0] === 0x4d && data[1] === 0x5a && data.length > 0x40) {
    const at = data[0x3c] | (data[0x3d] << 8) | (data[0x3e] << 16)
    return data[at] === 0x50 && data[at + 1] === 0x45 && data[at + 2] === 0 && data[at + 3] === 0
  }
  return false
}

function lineAt(text, pos) {
  let line = 1
  for (let i = text.indexOf('\n'); i >= 0 && i < pos; i = text.indexOf('\n', i + 1)) line++
  return line
}

const sorted = (set) => [...set].sort()

function compareWithIndex({ manifest, icon }, entry, add) {
  const wanted = { id: entry.id, version: entry.version, icon: iconOf(entry.icon) ?? null, code: !!entry.code, contributes: [...(entry.contributes ?? [])].sort(), fileExtensions: entry.fileExtensions, platforms: entry.platforms, env: entry.env, members: entry.members, access: indexAccess({ access: { antumi: entry.access?.antumi ?? [], network: entry.access?.network ?? [], files: entry.access?.files ?? [], processes: entry.access?.processes ?? [], networkFromSettings: entry.access?.networkFromSettings === true } }) }
  const actual = { id: manifest.id, version: manifest.version, icon: icon ?? null, code: hasCode(manifest), contributes: contributionKinds(manifest), fileExtensions: fileExtensions(manifest), platforms: manifest.platforms, env: envNames(manifest), members: asksMembers(manifest), access: indexAccess(manifest) }
  for (const key of Object.keys(wanted)) {
    if (JSON.stringify(wanted[key]) !== JSON.stringify(actual[key])) add('index/mismatch', { file: 'manifest.json', excerpt: `${key}: manifest ${JSON.stringify(actual[key])}, index ${JSON.stringify(wanted[key])}`, detail: key })
  }
}

// Scans a package and, if given, an older one to say what has changed. Returns the report.
export function scanPackage(bytes, { previous, indexEntry } = {}) {
  const current = analyze(bytes)
  const add = (rule, where) => {
    const key = `${rule}|${where.file ?? ''}|${where.detail ?? where.excerpt ?? ''}`
    current.findings.push({ rule, severity: RULES[rule][0], message: RULES[rule][1], file: where.file ?? '', line: where.line ?? 0, excerpt: (where.excerpt ?? '').slice(0, 120), count: 1, key })
  }
  if (indexEntry) compareWithIndex(current, indexEntry, add)

  let comparison
  if (previous) {
    const before = analyze(previous)
    if (before.manifest.id !== current.manifest.id) add('index/previous-mismatch', { file: 'manifest.json', excerpt: `${before.manifest.id} is not ${current.manifest.id}` })
    const known = new Set(before.findings.map((f) => f.key))
    for (const f of current.findings) f.known = known.has(f.key)
    comparison = compare(before, current)
  }

  const findings = current.findings.sort((a, b) => a.rule.localeCompare(b.rule) || a.file.localeCompare(b.file) || a.line - b.line)
  const blocking = findings.filter((f) => f.severity === 'block')
  const review = findings.filter((f) => f.severity === 'review' && !f.known)
  return {
    ruleSet: RULE_SET,
    verdict: blocking.length ? 'blocked' : review.length ? 'review' : 'clean',
    accessWidened: comparison?.accessWidened ?? false,
    summary: { block: blocking.length, review: review.length, knownReview: findings.filter((f) => f.severity === 'review' && f.known).length },
    package: { id: current.manifest.id, version: current.manifest.version, name: current.manifest.name ?? null, code: hasCode(current.manifest), contributes: contributionKinds(current.manifest), files: current.archive.entries.filter((e) => !e.directory).length, bytes: bytes.length, sha256: current.sha256 },
    // The part of an index entry that comes from the package itself.
    // icon, fileExtensions, platforms, env and members: undefined where the manifest has none, so a release that drops one drops it from the entry.
    indexEntry: { code: hasCode(current.manifest), contributes: contributionKinds(current.manifest), fileExtensions: fileExtensions(current.manifest), platforms: current.manifest.platforms, env: envNames(current.manifest), members: asksMembers(current.manifest), access: indexAccess(current.manifest), icon: current.icon },
    access: accessItems(current.manifest),
    detected: { hosts: sorted(current.facts.hosts), modules: sorted(current.facts.modules), env: sorted(current.facts.env), hostMethods: sorted(current.facts.hostMethods), events: sorted(current.facts.events) },
    previous: comparison ?? null,
    findings
  }
}

function compare(before, after) {
  const a = accessItems(before.manifest)
  const b = accessItems(after.manifest)
  const added = {}
  const removed = {}
  // A plugin that declared no access at all had undeclared access before: declaring network, files or
  // programs for the first time is not a widening, only new Antumi scopes are.
  const declaring = ['network', 'files', 'processes', 'networkFromSettings']
  const widening = {}
  for (const key of Object.keys(b)) {
    added[key] = b[key].filter((x) => !a[key].includes(x))
    removed[key] = a[key].filter((x) => !b[key].includes(x))
    widening[key] = added[key].length > 0 && !(!before.manifest.hasAccess && declaring.includes(key))
  }
  const diff = (x, y) => sorted(x).filter((item) => !y.has(item))
  const files = (r) => new Set(r.archive.entries.filter((e) => !e.directory).map((e) => e.name))
  const capability = (m) => /^(?:child_process|worker_threads|cluster|fs|vm|net|tls|dgram|dns|http2)(?:\/|$)/.test(m)
  const newModules = diff(after.facts.modules, before.facts.modules)
  return {
    version: before.manifest.version,
    accessAdded: added,
    accessRemoved: removed,
    newHosts: diff(after.facts.hosts, before.facts.hosts),
    newModules,
    newEnv: diff(after.facts.env, before.facts.env),
    newHostMethods: diff(after.facts.hostMethods, before.facts.hostMethods),
    newEvents: diff(after.facts.events, before.facts.events),
    filesAdded: diff(files(after), files(before)),
    filesRemoved: diff(files(before), files(after)),
    // A viewer is code that the access list has no line for.
    accessWidened: Object.values(widening).some(Boolean) || (hasCode(after.manifest) && !hasCode(before.manifest)) || newModules.some(capability)
  }
}

async function main(argv) {
  const options = { positional: [] }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) options[argv[i].slice(2)] = argv[++i]
    else options.positional.push(argv[i])
  }
  if (options.positional.length !== 1) {
    console.error('usage: node market/scan.mjs <plugin.zip> [--previous <older.zip>] [--index-entry <json>] [--json out.json] [--markdown out.md]')
    return 2
  }
  try {
    const bytes = new Uint8Array(await readFile(options.positional[0]))
    const previous = options.previous ? new Uint8Array(await readFile(options.previous)) : undefined
    const indexEntry = options['index-entry'] ? JSON.parse(options['index-entry'].trim().startsWith('{') ? options['index-entry'] : await readFile(options['index-entry'], 'utf8')) : undefined
    const report = scanPackage(bytes, { previous, indexEntry })
    if (options.json) await writeFile(options.json, JSON.stringify(report, null, 2) + '\n')
    if (options.markdown) await writeFile(options.markdown, renderMarkdown(report))
    console.log(`${report.package.id} ${report.package.version}: ${report.verdict} (${report.summary.block} block, ${report.summary.review} review${report.accessWidened ? ', access widened' : ''})`)
    return report.verdict === 'clean' ? 0 : 1
  } catch (error) {
    // Anything unexpected also fails closed with 2 rather than passing as findings or as clean.
    console.error(`${error instanceof PackageError || error instanceof SyntaxError || error?.code === 'ENOENT' ? 'invalid package' : 'scan failed'}: ${error.message}`)
    return 2
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2))
