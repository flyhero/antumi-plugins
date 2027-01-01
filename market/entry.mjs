import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { DESCRIPTION_MAX, INDEX_URL, NAME_MAX, OFFICIAL_REPOSITORY, REPOSITORY, ASSET, isReleaseTag, serializeIndex, validateIndex } from './index.mjs'
import { PackageError, readArchive } from './plugin-archive.mjs'
import { DownloadError, fetchAsset, releaseAssetUrl, sha256 } from './release-asset.mjs'
import { RULE_SET, scanPackage } from './scan.mjs'
import { renderMarkdown } from './scan-report.mjs'

// A reason the entry cannot be built that the submitter can fix; the message is meant for them.
export class SubmissionError extends Error {}

const refuse = (message) => { throw new SubmissionError(message) }
const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined)

// Long manifest descriptions are cut to the index's limit, at a sentence end when there is one.
export function shorten(value, max = DESCRIPTION_MAX) {
  if (value.length <= max) return value
  const head = value.slice(0, max - 1)
  const end = Math.max(...['。', '！', '？', '. ', '! ', '? '].map((mark) => head.lastIndexOf(mark)))
  return end >= max / 2 ? head.slice(0, end + 1).trim() : `${head.trimEnd()}…`
}

// The release tag a version is listed under: bare, `v` + version, or a prefix the index records.
export function tagFields(tag, version) {
  if (tag === version || tag === `v${version}`) return {}
  if (!tag.endsWith(version) || tag.length === version.length) refuse(`The tag ${tag} does not end with the manifest's version ${version}: tag the release ${version}, v${version} or <prefix>${version}`)
  return { tagPrefix: tag.slice(0, -version.length) }
}

// manifest.json as written, for the fields the scan does not keep (description, translations).
export function manifestOf(bytes) {
  const raw = readArchive(bytes).contents.get('manifest.json')
  if (!raw) throw new PackageError('manifest.json is missing at the root of the package')
  return JSON.parse(new TextDecoder().decode(raw))
}

// Builds the index entry from a scanned package. Pure: everything it needs is passed in.
// Returns { entry, notes }, notes being what the submitter or maintainer should know; throws SubmissionError.
export function entryFrom({ repository, tag, asset, bytes, report, manifest, today }) {
  const { id, version } = report.package
  if (manifest.id !== id || manifest.version !== version) refuse('manifest.json changed between the scan and reading it')
  if (id.startsWith('antumi.') && repository !== OFFICIAL_REPOSITORY) refuse(`The id ${id} starts with antumi., which only ${OFFICIAL_REPOSITORY} may use: pick an id under your own name, like ${repository.split('/')[0].toLowerCase()}.${id.slice('antumi.'.length)}`)
  const tagged = tagFields(tag, version)
  if (!asset.endsWith(`-${version}.zip`)) refuse(`The asset ${asset} must be named <name>-${version}.zip, so later releases can be found by the same name`)
  const name = text(manifest.name)
  const description = text(manifest.description)
  const missing = [name ? '' : 'name', description ? '' : 'description'].filter(Boolean)
  if (missing.length) refuse(`manifest.json has no ${missing.join(' and no ')}: the market shows both a name and a description`)
  if (name.length > NAME_MAX) refuse(`The manifest's name is ${name.length} characters; the market allows at most ${NAME_MAX}`)
  if (report.verdict === 'blocked') refuse(`The scan blocked ${id} ${version} with ${report.summary.block} block finding(s): fix them and publish a new release. Run node market/scan.mjs on the ZIP to see them`)

  const notes = []
  const english = text(manifest.translations?.en?.description)
  if (!english) notes.push('descriptionEn is the description: manifest.json has no translations.en.description')
  if (description.length > DESCRIPTION_MAX || (english?.length ?? 0) > DESCRIPTION_MAX) notes.push(`A description longer than ${DESCRIPTION_MAX} characters was shortened`)
  if (report.verdict === 'review') notes.push(`The scan has ${report.summary.review} finding(s) for a maintainer to review`)

  const { icon, fileExtensions, platforms, env, members, ...fromPackage } = report.indexEntry
  const entry = {
    id, name, description: shorten(description), descriptionEn: shorten(english ?? description),
    author: repository.split('/')[0], repository, ...tagged, tag, version, asset, sha256: sha256(bytes),
    ...fromPackage, ...(fileExtensions ? { fileExtensions } : {}), ...(platforms ? { platforms } : {}), ...(env ? { env } : {}), ...(members ? { members } : {}), scanned: { at: today, rules: RULE_SET }, ...(icon ? { icon } : {})
  }
  const errors = validateIndex({ version: 1, plugins: [entry], flagged: [] })
  if (errors.length) refuse(`The entry is not valid: ${errors.map((e) => e.replace(/^plugins\[0\] \([^)]*\): /, '')).join('; ')}`)
  return { entry, notes }
}

// Semver precedence, prerelease identifiers included.
export function compareVersions(a, b) {
  const split = (v) => { const [core, pre] = v.split(/-(.*)/s); return [core.split('.').map(Number), pre ? pre.split('.') : []] }
  const [x, xp] = split(a)
  const [y, yp] = split(b)
  const core = x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
  if (core || (!xp.length && !yp.length)) return core
  if (!xp.length || !yp.length) return xp.length ? -1 : 1
  for (let i = 0; i < Math.max(xp.length, yp.length); i++) {
    if (xp[i] === undefined || yp[i] === undefined) return xp[i] === undefined ? -1 : 1
    const [m, n] = [/^\d+$/.test(xp[i]), /^\d+$/.test(yp[i])]
    const order = m && n ? Number(xp[i]) - Number(yp[i]) : m !== n ? (m ? -1 : 1) : xp[i] < yp[i] ? -1 : xp[i] > yp[i] ? 1 : 0
    if (order) return order
  }
  return 0
}

// The index with the entry added in id order, or replacing an older version from the same repository.
export function insertEntry(index, entry) {
  const listed = index.plugins.find((e) => e.id === entry.id)
  if (listed && listed.repository !== entry.repository) refuse(`${entry.id} is already listed from ${listed.repository}; only that repository can submit its versions`)
  if (listed && compareVersions(entry.version, listed.version) <= 0) refuse(`${entry.id} ${listed.version} is already listed; submit a newer version`)
  const plugins = [...index.plugins.filter((e) => e.id !== entry.id), entry].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const updated = { ...index, plugins }
  const errors = validateIndex(updated)
  if (errors.length) refuse(`The index would be invalid: ${errors.join('; ')}`)
  return { index: updated, replaced: listed }
}

// The release's ZIP: the one named, or the only one.
export function pickAsset(release, wanted) {
  if (release.draft) refuse(`The release ${release.tag_name} is a draft: publish it first`)
  if (release.prerelease) refuse(`The release ${release.tag_name} is marked as a pre-release; the market lists stable releases`)
  const zips = (release.assets ?? []).map((a) => a?.name).filter((n) => typeof n === 'string' && n.endsWith('.zip'))
  if (wanted) return zips.includes(wanted) ? wanted : refuse(`The release ${release.tag_name} has no asset ${wanted}${zips.length ? `; its ZIPs are ${zips.join(', ')}` : ''}`)
  if (zips.length === 1) return zips[0]
  return refuse(zips.length ? `The release ${release.tag_name} has ${zips.length} ZIP assets (${zips.join(', ')}): name the one to list` : `The release ${release.tag_name} has no .zip asset`)
}

export function checkRequest({ repository, tag, asset }) {
  const repo = typeof repository === 'string' ? REPOSITORY.exec(repository) : null
  if (!repo || repo[2] === '.' || repo[2] === '..') refuse('The repository must be owner/name')
  if (!isReleaseTag(tag)) refuse('The release tag may hold only letters, digits, ".", "_", "-" and "/"')
  if (asset !== undefined && !ASSET.test(asset)) refuse('The asset must be a .zip file name')
}

// The one call that sends a token, and only to GitHub's API.
export async function fetchRelease({ repository, tag, fetchImpl = fetch, token }) {
  const response = await fetchImpl(`https://api.github.com/repos/${repository}/releases/tags/${encodeURIComponent(tag)}`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'antumi-market', 'x-github-api-version': '2022-11-28', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(30_000)
  })
  if (response.status === 404) refuse(`${repository} has no published release tagged ${tag}`)
  if (!response.ok) throw new DownloadError(`Reading the release ${tag} of ${repository} failed with status ${response.status}${response.status === 403 || response.status === 429 ? ' (rate limited: set GITHUB_TOKEN)' : ''}`)
  return response.json()
}

// Fetches, scans and builds. Returns { entry, notes, report, markdown }.
export async function buildEntry({ repository, tag, asset, fetchImpl = fetch, token, today = new Date().toISOString().slice(0, 10) }) {
  checkRequest({ repository, tag, asset })
  const name = pickAsset(await fetchRelease({ repository, tag, fetchImpl, token }), asset)
  const bytes = await fetchAsset(releaseAssetUrl({ repository, tag, asset: name }), { fetchImpl })
  const report = scanPackage(bytes)
  const built = entryFrom({ repository, tag, asset: name, bytes, report, manifest: manifestOf(bytes), today })
  return { ...built, report, markdown: renderMarkdown(report) }
}

// What a refusal looks like to a person: DownloadError and PackageError are as much the submitter's to fix.
export const isRefusal = (error) => error instanceof SubmissionError || error instanceof DownloadError || error instanceof PackageError

export const scanSummary = (report) => `${report.package.id} ${report.package.version}: ${report.verdict} (${report.summary.block} block, ${report.summary.review} review)`

async function main(argv) {
  const positional = []
  let asset
  let write = false
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--asset') asset = argv[++i]
    else if (argv[i] === '--write') write = true
    else positional.push(argv[i])
  }
  if (positional.length !== 2) {
    console.error('usage: node market/entry.mjs <owner/repo> <tag> [--asset <name.zip>] [--write]')
    return 2
  }
  try {
    const [repository, tag] = positional
    const { entry, notes, report } = await buildEntry({ repository, tag, asset, token: process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN })
    console.log(JSON.stringify(entry, null, 2))
    console.error(scanSummary(report))
    for (const note of notes) console.error(`note: ${note}`)
    if (write) {
      const { index, replaced } = insertEntry(JSON.parse(await readFile(INDEX_URL, 'utf8')), entry)
      await writeFile(INDEX_URL, serializeIndex(index))
      console.error(`market/plugins.json: ${replaced ? `replaced ${replaced.version} with` : 'added'} ${entry.id} ${entry.version}`)
    }
    return 0
  } catch (error) {
    if (!isRefusal(error)) throw error
    console.error(`refused: ${error.message}`)
    return 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2))
