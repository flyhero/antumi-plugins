import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { KINDS, SCOPES, PLATFORMS, iconDataProblem, isEnvList, isExtensionList, isHttpsOrigin, isIcon, isPlatformList } from './manifest-contract.mjs'

export const OFFICIAL_REPOSITORY = 'flyhero/antumi-plugins'
export const INDEX_URL = new URL('./plugins.json', import.meta.url)

const ENTRY_KEYS = ['id', 'name', 'description', 'descriptionEn', 'author', 'repository', 'tagPrefix', 'tag', 'version', 'asset', 'sha256', 'code', 'contributes', 'fileExtensions', 'platforms', 'env', 'members', 'access', 'scanned', 'icon']
const REQUIRED = ENTRY_KEYS.filter((key) => !['tagPrefix', 'fileExtensions', 'platforms', 'env', 'members', 'icon'].includes(key))
export const ID = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/
export const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/
export const REPOSITORY = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/
export const TAG = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/
export const ASSET = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.zip$/
export const isReleaseTag = (value) => typeof value === 'string' && TAG.test(value) && !value.includes('..')
// Limits of the entry's text fields, which the app shows in the market list.
export const NAME_MAX = 64
export const DESCRIPTION_MAX = 400

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max

// The asset is `<stem>-<version>.zip`; a newer release is found by the same stem.
export const assetStem = (entry) => entry.asset.slice(0, -`-${entry.version}.zip`.length)

function unknownKeys(value, allowed, at, errors) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) errors.push(`${at}: unknown field ${key}`)
}

function validateEntry(entry, at, errors) {
  if (!isObject(entry)) return void errors.push(`${at}: must be an object`)
  unknownKeys(entry, ENTRY_KEYS, at, errors)
  for (const key of REQUIRED) if (!(key in entry)) errors.push(`${at}: missing ${key}`)
  const fail = (message) => errors.push(`${at}: ${message}`)

  if (typeof entry.id !== 'string' || entry.id.length > 120 || !ID.test(entry.id)) fail('id must look like vendor.name')
  if (!isText(entry.name, NAME_MAX)) fail(`name must be 1-${NAME_MAX} characters`)
  if (!isText(entry.description, DESCRIPTION_MAX)) fail(`description must be 1-${DESCRIPTION_MAX} characters`)
  if (!isText(entry.descriptionEn, DESCRIPTION_MAX)) fail(`descriptionEn must be 1-${DESCRIPTION_MAX} characters`)
  const repo = typeof entry.repository === 'string' ? REPOSITORY.exec(entry.repository) : null
  if (!repo) fail('repository must be owner/name')
  else if (entry.author !== repo[1]) fail('author must be the repository owner')
  if (typeof entry.id === 'string' && entry.id.startsWith('antumi.') && entry.repository !== OFFICIAL_REPOSITORY) fail(`ids starting with antumi. belong to ${OFFICIAL_REPOSITORY}`)
  if (typeof entry.version !== 'string' || !VERSION.test(entry.version)) fail('version must be semver')
  if (!isReleaseTag(entry.tag)) fail('tag is not a valid release tag')
  else if (typeof entry.version === 'string') {
    if (entry.tagPrefix !== undefined) {
      if (typeof entry.tagPrefix !== 'string' || !TAG.test(entry.tagPrefix)) fail('tagPrefix is not a valid tag prefix')
      else if (entry.tag !== entry.tagPrefix + entry.version) fail('tag must be tagPrefix + version')
    } else if (entry.tag !== entry.version && entry.tag !== `v${entry.version}`) fail('tag must be the version, or v + version')
  }
  if (typeof entry.asset !== 'string' || !ASSET.test(entry.asset)) fail('asset must be a .zip file name')
  else if (typeof entry.version === 'string' && !entry.asset.endsWith(`-${entry.version}.zip`)) fail('asset must be <name>-<version>.zip')
  if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) fail('sha256 must be 64 lowercase hex characters')
  if (typeof entry.code !== 'boolean') fail('code must be true or false')

  if (!Array.isArray(entry.contributes) || !entry.contributes.length || !entry.contributes.every((kind) => KINDS.includes(kind))) fail(`contributes must list kinds from ${KINDS.join(', ')}`)
  else if (entry.contributes.some((kind, i) => i && entry.contributes[i - 1] >= kind)) fail('contributes must be sorted without duplicates')

  // Which files a viewer opens, so the app can offer the plugin for one it cannot show.
  const views = Array.isArray(entry.contributes) && entry.contributes.includes('fileViewers')
  if (views !== (entry.fileExtensions !== undefined)) fail('fileExtensions goes with contributes fileViewers')
  else if (views && (!isExtensionList(entry.fileExtensions) || entry.fileExtensions.some((item, i) => i && entry.fileExtensions[i - 1] >= item))) fail('fileExtensions must be distinct extensions without the dot, sorted')

  if (entry.platforms !== undefined && (!isPlatformList(entry.platforms) || entry.platforms.some((item, i) => i && entry.platforms[i - 1] >= item))) fail(`platforms must be distinct systems from ${PLATFORMS.join(', ')}, sorted`)

  // What its backend reads from the user's environment, shown before the plugin is downloaded.
  if (entry.env !== undefined && (!isEnvList(entry.env) || entry.env.some((item, i) => i && entry.env[i - 1] >= item))) fail('env must be distinct variable names, sorted, or absent when the manifest has none')

  // That its beforeTool also sees what members do, shown before the plugin is downloaded too.
  if (entry.members !== undefined && !(entry.members === true && Array.isArray(entry.contributes) && entry.contributes.includes('beforeTool'))) fail('members can only be true, and goes with contributes beforeTool')

  const access = entry.access
  if (!isObject(access)) fail('access must be an object')
  else {
    unknownKeys(access, ['antumi', 'network', 'files', 'processes', 'networkFromSettings'], `${at}.access`, errors)
    const { antumi, network, files, processes, networkFromSettings } = access
    if (networkFromSettings !== undefined && networkFromSettings !== true) fail('access.networkFromSettings can only be true')
    if (!Array.isArray(antumi) || !antumi.every((i) => isObject(i) && SCOPES.includes(i.scope) && (i.why === undefined || typeof i.why === 'string'))) fail('access.antumi must be a list of { scope, why? }')
    else if (new Set(antumi.map((i) => i.scope)).size !== antumi.length) fail('access.antumi repeats a scope')
    if (!Array.isArray(network) || !network.every(isHttpsOrigin) || new Set(network).size !== network.length) fail('access.network must be a list of distinct https origins')
    if (!Array.isArray(files) || !files.every((i) => isObject(i) && isText(i.path, 1024) && (i.mode === 'read' || i.mode === 'write'))) fail('access.files must be a list of { path, mode }')
    if (!Array.isArray(processes) || !processes.every((i) => isText(i, 256))) fail('access.processes must be a list of program names')
    if (!entry.code && Array.isArray(processes) && processes.length) fail('a plugin without code cannot run programs')
  }
  // The manifest's { path, fill? }, or a shipped icon file as { data }, held to the scan's file checks.
  if (entry.icon !== undefined && !isIcon(entry.icon)) {
    const problem = typeof entry.icon?.data === 'string' ? iconDataProblem(entry.icon) : 'must be the manifest\'s { path, fill? }: SVG path commands and numbers only, up to 2048 characters, or { data } holding the icon file'
    if (problem) fail(`icon ${problem}`)
  }
  const scanned = entry.scanned
  if (!isObject(scanned)) fail('scanned must be { at, rules }')
  else {
    unknownKeys(scanned, ['at', 'rules'], `${at}.scanned`, errors)
    if (typeof scanned.at !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(scanned.at) || Number.isNaN(Date.parse(scanned.at)) || new Date(scanned.at).toISOString().slice(0, 10) !== scanned.at) fail('scanned.at must be a YYYY-MM-DD date')
    if (!Number.isInteger(scanned.rules) || scanned.rules < 1) fail('scanned.rules must be a positive integer')
  }
}

// Returns a list of problems; empty means the index is valid.
export function validateIndex(index) {
  const errors = []
  if (!isObject(index)) return ['index must be an object']
  unknownKeys(index, ['version', 'plugins', 'flagged'], 'index', errors)
  if (index.version !== 1) errors.push('index: version must be 1')
  if (!Array.isArray(index.plugins)) errors.push('index: plugins must be a list')
  else {
    index.plugins.forEach((entry, i) => validateEntry(entry, `plugins[${i}]${isObject(entry) && typeof entry.id === 'string' ? ` (${entry.id})` : ''}`, errors))
    const ids = index.plugins.map((entry) => entry?.id).filter((id) => typeof id === 'string')
    if (new Set(ids).size !== ids.length) errors.push('plugins: ids must be unique')
    if (ids.some((id, i) => i && ids[i - 1] > id)) errors.push('plugins: must be sorted by id')
  }
  if (!Array.isArray(index.flagged)) errors.push('index: flagged must be a list')
  else {
    index.flagged.forEach((item, i) => {
      const at = `flagged[${i}]`
      if (!isObject(item)) return void errors.push(`${at}: must be an object`)
      unknownKeys(item, ['id', 'versions', 'reason', 'reasonEn'], at, errors)
      if (typeof item.id !== 'string' || !ID.test(item.id)) errors.push(`${at}: id must look like vendor.name`)
      if (!Array.isArray(item.versions) || !item.versions.length || !item.versions.every((v) => typeof v === 'string' && VERSION.test(v)) || new Set(item.versions).size !== item.versions.length) errors.push(`${at}: versions must be a non-empty list of distinct semver versions`)
      if (!isText(item.reason, 400)) errors.push(`${at}: reason must be 1-400 characters`)
      if (!isText(item.reasonEn, 400)) errors.push(`${at}: reasonEn must be 1-400 characters`)
    })
    const ids = index.flagged.map((item) => item?.id).filter((id) => typeof id === 'string')
    if (new Set(ids).size !== ids.length) errors.push('flagged: ids must be unique')
    if (ids.some((id, i) => i && ids[i - 1] > id)) errors.push('flagged: must be sorted by id')
  }
  return errors
}

export async function readIndex(file = INDEX_URL) {
  return JSON.parse(await readFile(file, 'utf8'))
}

export const serializeIndex = (index) => JSON.stringify(index, null, 2) + '\n'

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const errors = validateIndex(await readIndex(process.argv[2] ? pathToFileURL(process.argv[2]) : INDEX_URL))
  for (const error of errors) console.error(error)
  if (errors.length) process.exitCode = 1
  else console.log('market/plugins.json is valid')
}
