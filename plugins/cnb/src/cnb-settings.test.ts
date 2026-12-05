import { describe, expect, it } from 'vitest'
import { normalizeBaseUrl, normalizeSettings, parseKey, repositoryPath, siteSettings } from './cnb-settings.js'

describe('CNB settings and issue identity', () => {
  it('defaults to open issues assigned to the current user', () => {
    expect(normalizeSettings({})).toEqual({ baseUrl: 'https://cnb.cool', apiBaseUrl: '', repository: '', scope: 'assigned', state: 'open', labels: '', query: '' })
  })
  it('accepts nested repository paths and official Git URLs', () => {
    expect(repositoryPath('https://cnb.cool/group/subgroup/repo.git/')).toBe('group/subgroup/repo')
    expect(normalizeSettings({ repository: 'group/repo', scope: 'all', labels: ' bug, ,feature ' }).labels).toBe('bug,feature')
  })
  it.each([
    'https://evil.example/group/repo', 'https://cnb.cool.evil.example/group/repo',
    'https://user:secret@cnb.cool/group/repo', 'https://cnb.cool/group/repo?token=secret',
    'https://cnb.cool/group/repo#fragment', 'group/../repo', 'group/./repo',
    'group//repo', 'group/repo/-/issues', 'group', 'https://cnb.cool/group/%2e%2e/repo'
  ])('rejects an invalid repository: %s', (value) => {
    expect(() => repositoryPath(value)).toThrow()
  })
  it('requires a repository for the all-issues scope and rejects unsupported filters', () => {
    expect(() => normalizeSettings({ scope: 'all' })).toThrow(/仓库/)
    expect(() => normalizeSettings({ scope: 'everyone' })).toThrow()
    expect(() => normalizeSettings({ state: 'all' })).toThrow()
  })
  it('keeps issue numbers distinct between repositories', () => {
    expect(parseKey(' group/subgroup/repo#123 ')).toEqual({ repository: 'group/subgroup/repo', number: '123' })
    expect(parseKey('group/other#123').repository).toBe('group/other')
  })
  it.each(['group/repo#0', 'group/repo#-1', 'group/repo#01', 'group/repo#1?token=x', 'group/../repo#1', `${'g'.repeat(150)}/repo#1`])('rejects an invalid issue key: %s', (key) => {
    expect(() => parseKey(key)).toThrow()
  })
  it('supports a self-hosted site with a separate API URL, port and deployment prefix', () => {
    const settings = normalizeSettings({ baseUrl: 'https://CNB.example.com:8443/cnb/', apiBaseUrl: 'https://api.example.com/v1/', repository: 'https://cnb.example.com:8443/cnb/group/repo.git', query: 'filter=all&state=closed&keyword=hello+world' })
    expect(settings).toMatchObject({ baseUrl: 'https://cnb.example.com:8443/cnb', apiBaseUrl: 'https://api.example.com/v1', repository: 'group/repo', query: 'filter=all&state=closed&keyword=hello+world' })
    expect(siteSettings({ baseUrl: 'http://cnb.internal' })).toEqual({ baseUrl: 'http://cnb.internal', apiBaseUrl: 'http://cnb.internal' })
    expect(() => repositoryPath('https://other.example/group/repo', settings.baseUrl)).toThrow()
  })
  it.each(['ftp://cnb.example', 'https://user:secret@cnb.example', 'https://cnb.example?token=x', 'https://cnb.example/#x', 'https://cnb.example/?', 'https://cnb.example/#', 'https://cnb.example/a/../api', 'https://cnb.example/a/%2e%2e/api', 'https://cnb.example\\evil'])('rejects an invalid site address: %s', (value) => {
    expect(() => normalizeBaseUrl(value)).toThrow()
  })
  it.each(['page=2', 'page_size=1000', 'order_by=created_at', 'token=secret', 'state=open&state=closed', 'filter=everyone', 'state=all', 'labels=', 'labels=%00secret'])('rejects unsafe or ambiguous query parameters: %s', (query) => {
    expect(() => normalizeSettings({ query })).toThrow()
  })
  it('validates endpoint-specific filters and query overrides', () => {
    expect(() => normalizeSettings({ query: 'filter=all' })).toThrow(/仓库/)
    expect(() => normalizeSettings({ query: 'keyword=test' })).toThrow(/仓库/)
    expect(() => normalizeSettings({ repository: 'g/r', query: 'created_time_begin=2026-01-01' })).toThrow()
    expect(normalizeSettings({ scope: 'all', query: 'filter=assigned' }).query).toBe('filter=assigned')
  })
  it('keeps API auto-selection when the web site changes after saving settings', () => {
    const saved = normalizeSettings({})
    const changed = normalizeSettings({ ...saved, baseUrl: 'https://cnb.internal' })
    expect(siteSettings(changed).apiBaseUrl).toBe('https://cnb.internal')
  })
})
