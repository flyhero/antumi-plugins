const VERDICT = {
  clean: 'Clean: no block findings and nothing new to review.',
  review: 'Needs review: no block findings, but there are new review findings.',
  blocked: 'Blocked: there are block findings.'
}
const ACCESS_TITLES = { antumi: 'Antumi scopes', network: 'Network origins', networkFromSettings: 'Addresses from settings', files: 'Files', processes: 'Programs it runs', browserSites: 'Browser sites', env: 'Environment variables', background: 'Process that stays', members: 'Asked about what members do', code: 'Code entry', mcpServers: 'MCP servers' }

const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/`/g, "'")
const list = (items) => (items.length ? items.map((i) => `\`${cell(i)}\``).join(', ') : 'none')

// What a maintainer reads in the pull request.
export function renderMarkdown(report) {
  const { package: pkg, summary } = report
  const out = []
  out.push(`## Scan: ${pkg.id} ${pkg.version}`, '')
  out.push(`**${VERDICT[report.verdict]}**${report.accessWidened ? ' **Access widened since the previous version: a maintainer must approve.**' : ''}`, '')
  out.push(`Rule set ${report.ruleSet} | ${summary.block} block | ${summary.review} new review | ${summary.knownReview} review already in the previous version | ${pkg.files} files, ${pkg.bytes} bytes | sha256 \`${pkg.sha256}\``, '')
  out.push('This is a rule-based static scan. It raises the bar and proves nothing: a package that passes is scanned, not safe.', '')

  out.push('### Findings', '')
  if (!report.findings.length) out.push('None.', '')
  const groups = new Map()
  for (const f of report.findings) groups.set(f.rule, [...(groups.get(f.rule) ?? []), f])
  for (const [rule, items] of groups) {
    out.push(`#### \`${rule}\` (${items[0].severity})`, '', items[0].message, '')
    for (const f of items.slice(0, 20)) {
      const place = f.file ? `${f.file}${f.line ? `:${f.line}` : ''}` : 'package'
      out.push(`- \`${cell(place)}\`${f.count > 1 ? ` (x${f.count})` : ''}${f.known ? ' (also in the previous version)' : ''}${f.excerpt ? `: \`${cell(f.excerpt)}\`` : ''}`)
    }
    if (items.length > 20) out.push(`- and ${items.length - 20} more`)
    out.push('')
  }

  out.push('### Access it asks for', '')
  for (const [key, title] of Object.entries(ACCESS_TITLES)) out.push(`- ${title}: ${list(report.access[key])}`)
  out.push('', '### Found in the code', '')
  out.push(`- Hosts: ${list(report.detected.hosts)}`, `- Node modules: ${list(report.detected.modules)}`, `- Environment variables read: ${list(report.detected.env)}`, `- Host methods called: ${list(report.detected.hostMethods)}`, `- Events subscribed: ${list(report.detected.events)}`, '')

  out.push('### Since the previous version', '')
  const prev = report.previous
  if (!prev) out.push('No previous version given: this is a first listing.', '')
  else {
    out.push(`Compared with ${prev.version}.`, '')
    const added = Object.entries(prev.accessAdded).flatMap(([key, items]) => (items.length ? [`- New ${ACCESS_TITLES[key].toLowerCase()}: ${list(items)}`] : []))
    const removed = Object.entries(prev.accessRemoved).flatMap(([key, items]) => (items.length ? [`- Dropped ${ACCESS_TITLES[key].toLowerCase()}: ${list(items)}`] : []))
    out.push(...(added.length ? added : ['- No new access.']), ...removed)
    out.push(`- New hosts in code: ${list(prev.newHosts)}`, `- New Node modules: ${list(prev.newModules)}`, `- New environment variables: ${list(prev.newEnv)}`, `- New host methods: ${list(prev.newHostMethods)}`, `- New events: ${list(prev.newEvents)}`)
    out.push(`- Files added: ${list(prev.filesAdded)}`, `- Files removed: ${list(prev.filesRemoved)}`, '')
  }
  return out.join('\n')
}
