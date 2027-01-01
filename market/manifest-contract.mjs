// The manifest fields the scan reads. Antumi's SDK predates some of them, so this is validated here
// rather than through the SDK schema.

import { gte, valid, validRange } from 'semver'
import { EVENT_SCOPES } from './host-methods.mjs'
import { isSafePath } from './plugin-archive.mjs'
import { promptPatternProblem } from './prompt-pattern.mjs'

export const SCOPES = ['tasks:read', 'tasks:write', 'tasks:edit', 'conversations:read', 'conversations:content', 'conversations:send', 'conversations:manage', 'tools:refuse', 'workspace:read', 'sources:read', 'agents:read', 'usage:read', 'routines:run', 'model:quick', 'notify', 'composer:draft', 'pullRequests:read']
export const KINDS = ['sources', 'pages', 'skills', 'chatCommands', 'mcpServers', 'pets', 'settings', 'events', 'schedules', 'commands', 'menus', 'views', 'mentions', 'promptContext', 'memory', 'beforeTool', 'background', 'tools', 'quotas', 'checkins', 'fileViewers', 'markdownThemes', 'palettes']
// Declarations whose code runs in the plugin's backend when they fire (rule set 2).
// promptContext, memory and beforeTool have scope rules of their own.
export const BACKEND_KINDS = ['events', 'schedules', 'commands', 'mentions', 'tools', 'quotas', 'checkins']
// What a promptContext reads and adds to, so both scopes are needed (PROMPT_CONTEXT_SCOPES in the protocol).
export const PROMPT_CONTEXT_SCOPES = ['conversations:content', 'conversations:send']
// The memory store reads and adds to the same message (MEMORY_SCOPES in the protocol).
export const MEMORY_SCOPES = PROMPT_CONTEXT_SCOPES
// What a beforeTool reads and may do (BEFORE_TOOL_SCOPES in the protocol).
export const BEFORE_TOOL_SCOPES = ['conversations:content', 'tools:refuse']
// What a command that rewrites the draft needs (PluginManifest's own check in the protocol).
export const DRAFT_SCOPE = 'composer:draft'
const BEFORE_TOOL_KINDS = ['command', 'edit', 'other']
// Lists the app caps below the generic 64.
const LIST_LIMITS = { views: 8, mentions: 4, markdownThemes: 8, palettes: 8, tools: 16, quotas: 4, checkins: 4, fileViewers: 8 }
const VIEW_SLOTS = ['panel', 'overview']
const VIEW_RENDERS = ['declarative', 'frame']
const ID32 = /^[a-z][a-z0-9-]{0,31}$/
// What a file viewer opens: lowercase, without the dot (PluginFileViewer in the protocol).
const EXTENSION = /^[a-z0-9][a-z0-9_+-]{0,15}$/
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/
const SETTING_KEY = /^[a-z][a-zA-Z0-9]{0,31}$/
const SETTING_TYPES = ['text', 'url', 'textarea', 'select', 'boolean', 'secret']
const MENU_PLACES = ['task', 'conversation', 'message', 'file', 'titlebar', 'composer', 'composerHeader', 'composerActions']

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
export const isExtensionList = (value) => Array.isArray(value) && value.length >= 1 && value.every((item) => typeof item === 'string' && EXTENSION.test(item)) && new Set(value).size === value.length
const isCommandId = (value) => typeof value === 'string' && /^[a-z][a-zA-Z0-9.-]{0,63}$/.test(value)
const isLabel = (value) => typeof value === 'string' && value.length >= 1 && value.length <= 64
// translations: { en: { <key>? } } as the app reads it.
const isTranslated = (value, key) => value === undefined || (isObject(value) && isObject(value.en) && (value.en[key] === undefined || isLabel(value.en[key])))
const isText = (value, max = 4096) => typeof value === 'string' && value.length > 0 && value.length <= max
// A canonical BCP 47 tag, as InterfaceLanguage in the protocol takes it.
const isLanguage = (tag) => {
  if (tag.length < 1 || tag.length > 64) return false
  try { return Intl.getCanonicalLocales(tag)[0] === tag } catch { return false }
}
// A plugin's, a page's or a command's icon as Antumi takes it: one SVG path, path commands and numbers only,
// never markup or an image address; a stroke on a 20px grid, or with fill a solid mark on 24px.
export const isIcon = (value) => isObject(value) && Object.keys(value).every((key) => key === 'path' || key === 'fill') && typeof value.path === 'string' && value.path.length >= 1 && value.path.length <= 2048 && /^[Mm][MmLlHhVvCcSsQqTtAaZz0-9eE+.,\s-]+$/.test(value.path) && (value.fill === undefined || typeof value.fill === 'boolean')
// Or a logo the package ships, shown in its own colours: an .svg or .png file in the package.
export const isIconFile = (value) => isObject(value) && Object.keys(value).every((key) => key === 'file') && isText(value.file, 240) && isSafePath(value.file) && iconType(value.file) !== undefined
// The one form an icon is compared and listed in: fill only when true; a shipped file as { file }
// in a manifest and as { data } (a data URL of its bytes) in the index.
export const iconOf = (value) => !isObject(value) ? undefined : 'data' in value ? { data: value.data } : 'file' in value ? { file: value.file } : { path: value.path, ...(value.fill ? { fill: true } : {}) }

// Small enough that the index, which carries each listed plugin's logo, stays small.
export const ICON_FILE_MAX = 16 * 1024
const ICON_TYPES = { svg: 'image/svg+xml', png: 'image/png' }
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const iconType = (file) => /\.(svg|png)$/.exec(file)?.[1]
const FRAGMENT = /^#[A-Za-z_][\w.:-]*$/
// What makes an SVG more than a picture: code, embedded documents, entities, and anything fetched.
// href and url() are checked for what they point at below.
const SVG_REFUSED = [
  [/<!(?:ENTITY|DOCTYPE)/i, 'declares a DOCTYPE or an ENTITY'],
  [/<(?:[\w.-]+:)?script\b/i, 'holds a <script>'],
  [/foreignObject/i, 'holds a foreignObject'],
  [/<(?:[\w.-]+:)?image\b/i, 'holds an <image>'],
  [/(?:^|[\s"'/;])on[\w.:-]*\s*=/i, 'has an on… event attribute'],
  // CSS that fetches, or escapes that would hide a url( from the check below.
  [/@import/i, 'has a CSS @import'],
  [/\\/, 'has a backslash (a CSS escape could hide what it loads)']
]

function svgProblem(bytes) {
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
  } catch {
    return 'is not an SVG: it is not UTF-8 text'
  }
  if (text.includes('\0')) return 'is not an SVG: it is not text'
  for (const [pattern, problem] of SVG_REFUSED) if (pattern.test(text)) return problem
  for (const m of text.matchAll(/(?:^|[\s"'/])((?:[\w.-]+:)?href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*))/gi)) {
    if (!FRAGMENT.test((m[2] ?? m[3] ?? m[4]).trim())) return `has an ${m[1]} that is not a #fragment of the same file (a <use> or link to anything outside it)`
  }
  for (const m of text.matchAll(/url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))/gi)) {
    if (!FRAGMENT.test((m[1] ?? m[2] ?? m[3]).trim())) return 'has a url() that is not a #fragment of the same file'
  }
  // Root element: after an XML declaration, comments and white space, the first element is <svg.
  let rest = text.replace(/^\s*<\?xml\s[\s\S]*?\?>/, '')
  for (let before; before !== rest;) {
    before = rest
    rest = rest.replace(/^\s+/, '').replace(/^<!--[\s\S]*?-->/, '')
  }
  return /^<svg[\s/>]/.test(rest) ? null : 'is not an SVG: its root element is not <svg>'
}

// Why Antumi would refuse this file as a plugin's icon, or null. `file` is its path in the package.
export function iconFileProblem(file, bytes) {
  const type = iconType(file)
  if (!type) return 'must be an .svg or .png file'
  if (bytes.length > ICON_FILE_MAX) return `is ${bytes.length} bytes; an icon file may be at most 16 KiB`
  const png = bytes.length >= PNG_SIGNATURE.length && PNG_SIGNATURE.every((byte, i) => bytes[i] === byte)
  if (type === 'png') return png ? null : 'is not a PNG: it does not start with the PNG signature'
  return svgProblem(bytes)
}

// How a shipped icon travels in the index and to the app: the exact file bytes as a data URL.
export const iconDataUrl = (file, bytes) => `data:${ICON_TYPES[iconType(file)]};base64,${Buffer.from(bytes).toString('base64')}`

// Why an index entry's { data } icon is refused, or null: the prefix, canonical base64, and the file checks.
export function iconDataProblem(value) {
  if (!isObject(value) || !Object.keys(value).every((key) => key === 'data') || typeof value.data !== 'string') return 'must be { data }'
  const match = /^data:image\/(svg\+xml|png);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value.data)
  if (!match) return 'data must be a data:image/svg+xml or data:image/png base64 URL'
  const bytes = Buffer.from(match[2], 'base64')
  if (bytes.toString('base64') !== match[2]) return 'data is not canonical base64'
  if (bytes.length > ICON_FILE_MAX) return `data decodes to ${bytes.length} bytes; an icon file may be at most 16 KiB`
  const problem = iconFileProblem(match[1] === 'png' ? 'icon.png' : 'icon.svg', bytes)
  return problem ? `data ${problem}` : null
}
export const isHttpsOrigin = (value) => {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.origin === value && !url.username && !url.password
  } catch {
    return false
  }
}

// Why a plugin setting's folder, bindsCredential or requiredUnless is refused, or null (PluginSettingField and
// unlessProblem in the protocol).
function settingRelationProblem(item, settings) {
  const { folder, bindsCredential, requiredUnless } = item
  if (folder !== undefined && typeof folder !== 'boolean') return 'folder must be true or false'
  if (folder && (item.type !== 'text' || item.default !== undefined)) return 'folder needs type text and no default'
  if (bindsCredential !== undefined && typeof bindsCredential !== 'boolean') return 'bindsCredential must be true or false'
  if (bindsCredential && item.type === 'secret') return 'bindsCredential goes on the setting the secrets are for, not on a secret'
  if (requiredUnless === undefined) return null
  if (typeof requiredUnless !== 'string' || !SETTING_KEY.test(requiredUnless)) return 'requiredUnless must be the key of another setting'
  if (item.required !== true || item.type === 'boolean') return 'requiredUnless needs required: true and a type other than boolean'
  if (requiredUnless === item.key) return 'requiredUnless names the setting itself'
  const other = settings.find((each) => each?.key === requiredUnless)
  if (!other) return `requiredUnless names ${requiredUnless}, which is not a setting of this plugin`
  return other.type === 'boolean' ? `requiredUnless names ${requiredUnless}, a boolean, which is never empty` : null
}

// Why a promptContext declaration is refused (one object, not a list), or null.
function promptContextProblem(item) {
  if (!isObject(item) || !isLabel(item.label) || !isTranslated(item.translations, 'label') || !isObject(item.match)) return 'needs a label and a match'
  if (item.match.keywords === undefined && item.match.pattern === undefined) return 'match needs keywords or a pattern'
  return matchProblem(item.match)
}

// Why a memory store declaration is refused (one object too), or null (PluginMemoryDeclaration in the protocol).
function memoryProblem(item) {
  if (!isObject(item) || !isLabel(item.label)) return 'needs a label of up to 64 characters'
  const { translations, remember } = item
  if (translations !== undefined && !(isObject(translations) && Object.keys(translations).length <= 16 && Object.entries(translations).every(([tag, text]) => isLanguage(tag) && isObject(text) && (text.label === undefined || isLabel(text.label))))) return 'translations must give up to 16 languages, keyed by canonical BCP 47 tag, each a label of up to 64 characters'
  if (remember !== undefined && typeof remember !== 'boolean') return 'remember must be true or false'
  return null
}

// Why a beforeTool declaration is refused (one object too), or null. Without keywords or a pattern it
// is asked about every call of its kinds.
function beforeToolProblem(item) {
  if (!isObject(item) || !isLabel(item.label) || !isTranslated(item.translations, 'label') || !isObject(item.match)) return 'needs a label and a match'
  const { kinds } = item.match
  if (!Array.isArray(kinds) || !kinds.length || new Set(kinds).size !== kinds.length || !kinds.every((kind) => BEFORE_TOOL_KINDS.includes(kind))) return 'match.kinds must list command, edit or other, each once'
  if (item.members !== undefined && typeof item.members !== 'boolean') return 'members must be true or false'
  return matchProblem(item.match)
}

// Why a background declaration (one object: a process that stays while the plugin is on) is refused, or null.
const backgroundProblem = (item) => isObject(item) && isLabel(item.label) && isTranslated(item.translations, 'label') ? null : 'needs a label of up to 64 characters'

function matchProblem({ keywords, pattern }) {
  if (keywords !== undefined && !(Array.isArray(keywords) && keywords.length >= 1 && keywords.length <= 16 && keywords.every((word) => typeof word === 'string' && word.length >= 2 && word.length <= 40))) return 'match.keywords must be 1 to 16 words of 2 to 40 characters'
  if (pattern !== undefined) {
    if (typeof pattern !== 'string') return 'match.pattern must be a string'
    const problem = promptPatternProblem(pattern)
    if (problem) return `match.pattern is refused: ${problem}`
  }
  return null
}

// Why a tool given to agents is refused, or null (PluginTool in the protocol's plugin-tools.ts).
const TOOL_SCHEMA_MAX = 8 * 1024
const TOOL_SCHEMA_DEPTH = 32
const nestedWithin = (value, levels) => typeof value !== 'object' || value === null || (levels > 0 && Object.values(value).every((each) => nestedWithin(each, levels - 1)))
function toolProblem(item) {
  if (typeof item.name !== 'string' || !/^[a-z][a-z0-9_]{0,23}$/.test(item.name)) return 'needs a name of lowercase letters, digits and _, up to 24 characters'
  if (!isLabel(item.title) || !isTranslated(item.translations, 'title')) return 'needs a title of up to 64 characters'
  if (!isText(item.description, 1000)) return 'needs a description of up to 1000 characters'
  if (item.readOnly !== undefined && item.readOnly !== true) return 'readOnly can only be true'
  const schema = item.inputSchema
  if (!isObject(schema) || schema.type !== 'object') return 'inputSchema must be a JSON Schema of type object'
  if (!nestedWithin(schema, TOOL_SCHEMA_DEPTH)) return `inputSchema nests more than ${TOOL_SCHEMA_DEPTH} deep`
  if (new TextEncoder().encode(JSON.stringify(schema)).length > TOOL_SCHEMA_MAX) return 'inputSchema is larger than 8 KiB'
  if (['oneOf', 'anyOf', 'allOf', '$ref'].some((key) => key in schema)) return 'inputSchema takes no oneOf, anyOf, allOf or $ref at its top level'
  if (schema.properties !== undefined && !(isObject(schema.properties) && Object.keys(schema.properties).every((name) => /^[A-Za-z0-9_.-]{1,64}$/.test(name)))) return 'inputSchema names its properties with letters, digits, _, . and -'
  return null
}

// What an older host drops while installing the rest of the plugin, and the first Antumi that reads
// each: PLUGIN_ENGINE_FLOORS in the protocol, in its order.
const hasSetting = (key) => ({ settings }) => Array.isArray(settings) && settings.some((setting) => isObject(setting) && setting[key] !== undefined)
const ENGINE_FLOORS = [
  { since: '0.27.0', name: 'a process that stays (background)', declared: ({ background }) => isObject(background) },
  // Even when false: an older host drops the key all the same.
  { since: '0.27.0', name: 'a beforeTool that has members', declared: ({ beforeTool }) => isObject(beforeTool) && beforeTool.members !== undefined },
  { since: '0.26.0', name: 'a setting that has folder', declared: hasSetting('folder') },
  { since: '0.23.5-beta.1', name: 'a panel that has when', declared: ({ views }) => Array.isArray(views) && views.some((view) => isObject(view) && isObject(view.when)) },
  { since: '0.23.4-beta.4', name: 'a memory store', declared: ({ memory }) => isObject(memory) },
  { since: '0.23.4-beta.4', name: 'a setting that has bindsCredential', declared: hasSetting('bindsCredential') },
  { since: '0.23.4-beta.4', name: 'a setting that has requiredUnless', declared: hasSetting('requiredUnless') },
  { since: '0.23.4-beta.3', name: 'check-ins', declared: ({ checkins }) => Array.isArray(checkins) && checkins.length > 0 }
]

// Every alternative has to state the floor itself, even for ranges semver could otherwise infer a
// lower bound for.
function enginesStartAt(range, since) {
  if (!isText(range, 100) || !validRange(range)) return false
  return range.split('||').every((alternative) => alternative.trim().split(/\s+/).some((part) => {
    const version = /^>=(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(part)?.[1]
    return version && valid(version) && gte(version, since)
  }))
}

function isTimeZone(zone) {
  if (!isText(zone, 64) || !/^[A-Za-z]/.test(zone)) return false
  try { return Boolean(new Intl.DateTimeFormat('en', { timeZone: zone })) } catch { return false }
}

// The systems a manifest can limit a plugin to, as the app names them.
export const PLATFORMS = ['linux', 'macos', 'windows']
export const isPlatformList = (value) => Array.isArray(value) && value.length > 0 && value.every((item) => PLATFORMS.includes(item)) && new Set(value).size === value.length

// Returns { manifest } (normalised) or { errors }.
export function readManifest(bytes) {
  let raw
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return { errors: ['manifest.json is not valid UTF-8 JSON'] }
  }
  const errors = []
  const fail = (message) => errors.push(message)
  if (!isObject(raw)) return { errors: ['manifest.json must be an object'] }
  if (typeof raw.id !== 'string' || raw.id.length > 120 || !/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/.test(raw.id)) fail('id must look like vendor.name')
  if (typeof raw.version !== 'string' || raw.version.length > 80 || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/.test(raw.version)) fail('version must be semver')
  if (!isObject(raw.engines) || !isText(raw.engines.antumi, 100)) fail('engines.antumi is required')
  if (raw.platforms !== undefined && !isPlatformList(raw.platforms)) fail(`platforms must be a list of distinct systems from ${PLATFORMS.join(', ')}`)
  if (raw.name !== undefined && !isText(raw.name, 200)) fail('name must be a non-empty string')
  if (raw.description !== undefined && !isText(raw.description, 2000)) fail('description must be a non-empty string')
  if (raw.icon !== undefined && !isIcon(raw.icon) && !isIconFile(raw.icon)) fail('icon must be { path, fill? } holding SVG path commands and numbers only, up to 2048 characters, or { file } naming an .svg or .png in the package')

  let entry = null
  if (raw.entry !== undefined) {
    if (!isObject(raw.entry) || raw.entry.runtime !== 'node' || !isText(raw.entry.main, 240)) fail('entry must be { runtime: "node", main }')
    else entry = { runtime: 'node', main: raw.entry.main }
  }

  const contributes = {}
  if (!isObject(raw.contributes)) fail('contributes is required')
  else {
    for (const [kind, list] of Object.entries(raw.contributes)) {
      if (!KINDS.includes(kind)) { fail(`contributes.${kind} is not a known kind`); continue }
      if (kind === 'menus') {
        if (!isObject(list)) fail('contributes.menus must be an object')
        else {
          for (const [place, ids] of Object.entries(list)) if (!MENU_PLACES.includes(place) || !Array.isArray(ids) || ids.length > 16 || !ids.every(isCommandId)) fail(`contributes.menus.${place} must be a list of up to 16 command ids for ${MENU_PLACES.slice(0, -1).join(', ')} or ${MENU_PLACES.at(-1)}`)
          if (Object.values(list).some((ids) => Array.isArray(ids) && ids.length)) contributes.menus = list
        }
        continue
      }
      if (kind === 'promptContext') {
        const problem = promptContextProblem(list)
        if (problem) fail(`contributes.promptContext ${problem}`)
        else contributes.promptContext = list
        continue
      }
      if (kind === 'memory') {
        const problem = memoryProblem(list)
        if (problem) fail(`contributes.memory ${problem}`)
        else contributes.memory = list
        continue
      }
      if (kind === 'beforeTool') {
        const problem = beforeToolProblem(list)
        if (problem) fail(`contributes.beforeTool ${problem}`)
        else contributes.beforeTool = list
        continue
      }
      if (kind === 'background') {
        const problem = backgroundProblem(list)
        if (problem) fail(`contributes.background ${problem}`)
        else contributes.background = list
        continue
      }
      if (!Array.isArray(list) || list.length > (LIST_LIMITS[kind] ?? 64)) { fail(`contributes.${kind} must be a list${LIST_LIMITS[kind] ? ` of up to ${LIST_LIMITS[kind]}` : ''}`); continue }
      list.forEach((item, i) => {
        const at = `contributes.${kind}[${i}]`
        if (kind === 'events') { if (!Object.hasOwn(EVENT_SCOPES, item)) fail(`${at} is not a known event`); return }
        if (!isObject(item)) return fail(`${at} must be an object`)
        if (kind === 'skills' || kind === 'pets') { if (!isText(item.path, 1024)) fail(`${at}.path is required`) }
        else if (kind === 'pages') {
          if (!isText(item.entry, 240)) fail(`${at}.entry is required`)
          // Where Antumi puts the page: the sidebar (absent), or the plugin's settings dialog.
          if (item.placement !== undefined && item.placement !== 'sidebar' && item.placement !== 'settings') fail(`${at}.placement must be sidebar or settings`)
        }
        // A slash command either expands a prompt or runs one of the plugin's own commands (run).
        else if (kind === 'chatCommands') { if (!isText(item.name, 100) || typeof item.description !== 'string' || !(isText(item.run, 64) || isText(item.prompt, 20000))) fail(`${at} needs name, description and prompt or run`) }
        else if (kind === 'settings') {
          if (typeof item.key !== 'string' || !SETTING_KEY.test(item.key) || !SETTING_TYPES.includes(item.type) || !isText(item.label, 200) || typeof item.required !== 'boolean') fail(`${at} needs a key, a known type, a label and required`)
          const problem = settingRelationProblem(item, list)
          if (problem) fail(`${at}.${problem}`)
        }
        else if (kind === 'schedules') {
          const every = Number.isInteger(item.every) && item.every >= 5 && item.every <= 7 * 24 * 60
          if (!(typeof item.id === 'string' && /^[a-z][a-zA-Z0-9-]{0,31}$/.test(item.id)) || every === isText(item.cron, 200)) fail(`${at} needs an id and exactly one of every (5 to 10080 minutes) or cron`)
        }
        else if (kind === 'views') {
          const frame = item.render === 'frame'
          if (typeof item.id !== 'string' || !ID32.test(item.id) || !VIEW_SLOTS.includes(item.slot) || !isLabel(item.title) || !isTranslated(item.translations, 'title') || !VIEW_RENDERS.includes(item.render)) fail(`${at} needs an id, a slot (panel or overview), a title and a render (declarative or frame)`)
          else if (frame !== (item.entry !== undefined) || (frame && !isText(item.entry, 240))) fail(`${at} needs an entry exactly when its render is frame`)
        }
        else if (kind === 'fileViewers') {
          if (typeof item.id !== 'string' || !ID32.test(item.id) || !isLabel(item.title) || !isTranslated(item.translations, 'title')) fail(`${at} needs an id and a title`)
          if (!isExtensionList(item.extensions) || item.extensions.length > 32) fail(`${at}.extensions must be 1 to 32 distinct lowercase extensions without the dot`)
          if (!isText(item.entry, 240)) fail(`${at}.entry is required`)
        }
        else if (kind === 'mentions') { if (typeof item.id !== 'string' || !ID32.test(item.id) || !isLabel(item.label) || !isTranslated(item.translations, 'label')) fail(`${at} needs an id and a label`) }
        else if (kind === 'markdownThemes' || kind === 'palettes') { if (!isText(item.path, 240) || !item.path.endsWith('.json')) fail(`${at}.path must be a .json file`) }
        else if (kind === 'commands') {
          if (!isCommandId(item.id) || !isText(item.title, 64)) fail(`${at} needs an id and a title`)
          if (item.draft !== undefined && item.draft !== true) fail(`${at}.draft can only be true`)
          if (item.icon !== undefined && !isIcon(item.icon)) fail(`${at}.icon must be { path, fill? } holding SVG path commands and numbers only, up to 2048 characters`)
        }
        else if (kind === 'quotas') {
          if (typeof item.id !== 'string' || !ID32.test(item.id) || !isLabel(item.title) || !isTranslated(item.translations, 'title')) fail(`${at} needs an id and a title`)
          if (item.icon !== undefined && !isIcon(item.icon)) fail(`${at}.icon must be { path, fill? } holding SVG path commands and numbers only, up to 2048 characters`)
        }
        else if (kind === 'checkins') {
          if (Object.keys(item).some((key) => !['id', 'target', 'timeZone'].includes(key))) fail(`${at} takes only id, target and timeZone`)
          if (typeof item.id !== 'string' || !ID32.test(item.id)) fail(`${at} needs a valid id`)
          if (!isTimeZone(item.timeZone)) fail(`${at}.timeZone must be an IANA time zone`)
          if (!isObject(item.target) || Object.keys(item.target).length !== 1 || typeof item.target.quota !== 'string' || !ID32.test(item.target.quota)) fail(`${at}.target must be { quota }`)
        }
        else if (kind === 'tools') {
          const problem = toolProblem(item)
          if (problem) fail(`${at} ${problem}`)
        }
        else if (kind === 'mcpServers') {
          if (!isText(item.name, 100)) fail(`${at}.name is required`)
          if (isText(item.main, 1024) === (item.url !== undefined)) fail(`${at} needs exactly one of main or url`)
          else if (item.url !== undefined && !(typeof item.url === 'string' && item.url.startsWith('https://') && URL.canParse(item.url))) fail(`${at}.url must be https`)
        }
      })
      const identity = { settings: 'key', schedules: 'id', commands: 'id', views: 'id', fileViewers: 'id', mentions: 'id', tools: 'name', quotas: 'id', checkins: 'id', markdownThemes: 'path', palettes: 'path' }[kind]
      const names = kind === 'events' ? list : identity ? list.map((item) => item?.[identity]) : []
      if (new Set(names).size !== names.length) fail(`contributes.${kind} lists the same ${identity ?? 'event'} twice`)
      if (list.length) contributes[kind] = list
    }
    const floor = ENGINE_FLOORS.find(({ since, declared }) => declared(contributes) && !enginesStartAt(raw.engines?.antumi, since))
    if (floor) fail(`engines.antumi must specify >=${floor.since} or later in every range for ${floor.name}`)
    if (contributes.quotas && !entry) fail('contributes.quotas requires a node entry')
    if (contributes.memory && !entry) fail('contributes.memory requires a node entry')
    if (contributes.background && !entry) fail('contributes.background requires a node entry')
    if (contributes.checkins) {
      const quotas = new Set((contributes.quotas ?? []).map((quota) => quota?.id))
      const targets = contributes.checkins.map((item) => item?.target?.quota).filter((id) => typeof id === 'string')
      if (new Set(targets).size !== targets.length) fail('contributes.checkins targets the same quota twice')
      for (const id of targets) if (!quotas.has(id)) fail(`contributes.checkins targets undeclared quota ${id}`)
    }
    // Pages, views and file viewers share one namespace of ids.
    const pageIds = new Set((contributes.pages ?? []).map((item) => item?.id))
    const viewIds = new Set((contributes.views ?? []).map((item) => item?.id))
    for (const id of viewIds) if (pageIds.has(id)) fail(`view ${id} has the id of a page`)
    for (const viewer of contributes.fileViewers ?? []) if (pageIds.has(viewer?.id) || viewIds.has(viewer?.id)) fail(`file viewer ${viewer?.id} has the id of a page or view`)
    // A slash command and a menu can only run a command the plugin declares.
    const commandIds = new Set((contributes.commands ?? []).map((item) => item.id))
    for (const item of contributes.chatCommands ?? []) if (item.run !== undefined && !item.prompt && !commandIds.has(item.run)) fail(`slash command ${item.name} runs undeclared command ${item.run}`)
    for (const [place, ids] of Object.entries(contributes.menus ?? {})) for (const id of ids) if (!commandIds.has(id)) fail(`contributes.menus.${place} names undeclared command ${id}`)
    if (!Object.keys(contributes).length && !errors.length) fail('contributes lists nothing')
  }

  let browserSites = []
  if (raw.browserSites !== undefined) {
    if (!Array.isArray(raw.browserSites) || raw.browserSites.length > 8) fail('browserSites must be a list of up to 8')
    else {
      browserSites = raw.browserSites.filter(isObject)
      raw.browserSites.forEach((site, i) => {
        if (!isObject(site) || !isHttpsOrigin(site.origin) || (site.requestOrigins !== undefined && !(Array.isArray(site.requestOrigins) && site.requestOrigins.every(isHttpsOrigin)))) fail(`browserSites[${i}] needs https origins`)
      })
    }
  }

  let env = []
  if (raw.env !== undefined) {
    if (!Array.isArray(raw.env) || raw.env.length > 32 || !raw.env.every((name) => typeof name === 'string' && ENV_NAME.test(name))) fail('env must be a list of variable names')
    else env = raw.env
  }

  const access = { antumi: [], network: [], files: [], processes: [], networkFromSettings: false }
  if (raw.access !== undefined) {
    if (!isObject(raw.access)) fail('access must be an object')
    else {
      const { antumi = [], network = [], files = [], processes = [], networkFromSettings, ...rest } = raw.access
      for (const key of Object.keys(rest)) fail(`access.${key} is not a known kind`)
      if (!Array.isArray(antumi) || !antumi.every((item) => isObject(item) && SCOPES.includes(item.scope) && (item.why === undefined || typeof item.why === 'string'))) fail('access.antumi must be a list of { scope, why? } with a known scope')
      else access.antumi = antumi.map((item) => ({ scope: item.scope, ...(item.why ? { why: item.why } : {}) }))
      if (!Array.isArray(network) || !network.every(isHttpsOrigin)) fail('access.network must be a list of https origins')
      else access.network = network
      if (!Array.isArray(files) || !files.every((item) => isObject(item) && isText(item.path, 1024) && (item.mode === 'read' || item.mode === 'write'))) fail('access.files must be a list of { path, mode }')
      else access.files = files.map((item) => ({ path: item.path, mode: item.mode }))
      if (networkFromSettings !== undefined && networkFromSettings !== true) fail('access.networkFromSettings can only be true')
      else access.networkFromSettings = networkFromSettings === true
      if (!Array.isArray(processes) || !processes.every((item) => isText(item, 256))) fail('access.processes must be a list of program names')
      else access.processes = processes
    }
  }
  if ((contributes.pages ?? []).filter((page) => isObject(page) && page.placement === 'settings').length > 1) fail('only one page can have placement settings')
  if (errors.length) return { errors }
  return { manifest: { id: raw.id, version: raw.version, name: raw.name, description: raw.description, icon: iconOf(raw.icon), platforms: raw.platforms && [...raw.platforms].sort(), entry, contributes, browserSites, env, access, hasAccess: raw.access !== undefined } }
}

export const contributionKinds = (manifest) => Object.keys(manifest.contributes).sort()

// Files the ZIP must hold for what the manifest contributes. A skill is a folder with a SKILL.md, as the
// app requires; ZIPs often carry no entry for the folder itself, so the file is what is looked for.
export function contributedFiles(manifest) {
  const { skills = [], mcpServers = [], markdownThemes = [], palettes = [] } = manifest.contributes
  return [...skills.map((i) => `${i.path}/SKILL.md`), ...framedEntries(manifest), ...mcpServers.filter((i) => i.main).map((i) => i.main), ...markdownThemes.map((i) => i.path), ...palettes.map((i) => i.path)]
}

// Folders it must hold: a pet is one, whatever files are in it.
export const contributedFolders = (manifest) => (manifest.contributes.pets ?? []).map((i) => i.path)

// The HTML of a page or a frame view, whose frame may load images from the network.
export const pageEntries = (manifest) => [...(manifest.contributes.pages ?? []).map((i) => i.entry), ...(manifest.contributes.views ?? []).filter((i) => i.entry).map((i) => i.entry)]

// The HTML of a file viewer, whose frame has no network at all.
export const viewerEntries = (manifest) => (manifest.contributes.fileViewers ?? []).map((i) => i.entry)

// Every HTML a frame is served from.
export const framedEntries = (manifest) => [...pageEntries(manifest), ...viewerEntries(manifest)]

// What a frame is served: its entry's whole directory, or null for an entry at the package's root.
export const frameDirectory = (entry) => (entry.includes('/') ? entry.slice(0, entry.lastIndexOf('/') + 1) : null)

// The extensions a plugin's viewers open, as the index lists them; undefined without viewers.
export function fileExtensions(manifest) {
  const viewers = manifest.contributes.fileViewers
  return viewers && [...new Set(viewers.flatMap((i) => i.extensions))].sort()
}

// The environment variables its backend is given, as the index lists them; undefined without any.
export const envNames = (manifest) => manifest.env.length ? [...new Set(manifest.env)].sort() : undefined
export const isEnvList = (value) => Array.isArray(value) && value.length >= 1 && value.length <= 32 && value.every((name) => typeof name === 'string' && ENV_NAME.test(name)) && new Set(value).size === value.length

// Whether its beforeTool is asked about team members and delegated members too, as the index lists it;
// undefined when not. A process that stays needs no field: contributes names background.
export const asksMembers = (manifest) => manifest.contributes.beforeTool?.members === true ? true : undefined

export const mcpMains = (manifest) => (manifest.contributes.mcpServers ?? []).filter((i) => i.main).map((i) => i.main)

// The index's `code`, as the app defines it: a backend, a script an agent runs (an MCP server's main), or a file viewer.
export const hasCode = (manifest) => Boolean(manifest.entry) || mcpMains(manifest).length > 0 || viewerEntries(manifest).length > 0

// Origins the manifest as a whole lets the plugin talk to.
export function declaredOrigins(manifest) {
  const origins = new Set(manifest.access.network)
  for (const site of manifest.browserSites) {
    origins.add(site.origin)
    for (const origin of site.requestOrigins ?? []) origins.add(origin)
  }
  return origins
}

// What an index entry records and what a widening is measured on: every item as a stable string.
export function accessItems(manifest) {
  return {
    antumi: manifest.access.antumi.map((i) => i.scope).sort(),
    network: [...manifest.access.network].sort(),
    files: manifest.access.files.map((i) => `${i.mode}:${i.path}`).sort(),
    processes: [...manifest.access.processes].sort(),
    networkFromSettings: manifest.access.networkFromSettings ? ['true'] : [],
    browserSites: [...new Set(manifest.browserSites.flatMap((s) => [s.origin, ...(s.requestOrigins ?? [])]))].sort(),
    env: [...manifest.env].sort(),
    background: manifest.contributes.background ? ['true'] : [],
    members: asksMembers(manifest) ? ['true'] : [],
    code: manifest.entry ? ['node:' + manifest.entry.main] : [],
    mcpServers: (manifest.contributes.mcpServers ?? []).map((i) => (i.main ? `main:${i.main}` : `url:${i.url}`)).sort()
  }
}

// The shape stored in the index.
export const indexAccess = (manifest) => ({
  antumi: [...manifest.access.antumi].sort((a, b) => a.scope.localeCompare(b.scope)),
  network: [...manifest.access.network].sort(),
  files: [...manifest.access.files].sort((a, b) => a.path.localeCompare(b.path) || a.mode.localeCompare(b.mode)),
  processes: [...manifest.access.processes].sort(),
  ...(manifest.access.networkFromSettings ? { networkFromSettings: true } : {})
})
