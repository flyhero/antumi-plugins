import { describe, expect, it } from 'vitest'
import { DEFAULT_GITLAB_QUERY, formatQuery, normalizeBaseUrl, normalizeProjectPath, parseQuery } from './gitlab-settings.js'
import { gitlabProvider } from './gitlab-provider.js'

describe('GitLab settings', () => {
  it('canonicalises the instance address to scheme, host, port and subpath', () => {
    expect(normalizeBaseUrl(undefined)).toBe('https://gitlab.com')
    expect(normalizeBaseUrl('  ')).toBe('https://gitlab.com')
    expect(normalizeBaseUrl('https://GitLab.Example.COM/')).toBe('https://gitlab.example.com')
    expect(normalizeBaseUrl('https://example.com/gitlab//')).toBe('https://example.com/gitlab')
    expect(normalizeBaseUrl('https://example.com/GitLab')).toBe('https://example.com/GitLab')
    expect(normalizeBaseUrl('https://example.com:8443/gitlab')).toBe('https://example.com:8443/gitlab')
    expect(normalizeBaseUrl('https://example.com:443')).toBe('https://example.com')
    expect(normalizeBaseUrl('gitlab.example.com')).toBe('https://gitlab.example.com')
    expect(normalizeBaseUrl('https://gitlab.example.com/api/v4/')).toBe('https://gitlab.example.com')
    expect(normalizeBaseUrl('https://example.com/gitlab/api/v4')).toBe('https://example.com/gitlab')
  })

  it('allows plain http for intranet instances', () => {
    expect(normalizeBaseUrl('http://10.0.0.5:8080/gitlab/')).toBe('http://10.0.0.5:8080/gitlab')
    expect(normalizeBaseUrl('http://gitlab.intra:80')).toBe('http://gitlab.intra')
  })

  it.each([
    'ftp://gitlab.example.com', 'javascript:alert(1)', 'https://user:secret@gitlab.example.com', 'https://gitlab.example.com/?tab=1',
    'https://gitlab.example.com/#top', 'https://gitlab.example.com?', 'https://', 'http://exa mple.com'
  ])('refuses an address that is not just an instance: %s', (value) => {
    expect(() => normalizeBaseUrl(value)).toThrow(expect.objectContaining({ code: 'invalid-settings' }))
  })

  it('takes a project or group path, nested groups included, or a web address on the instance', () => {
    const base = 'https://example.com/gitlab'
    expect(normalizeProjectPath(undefined, base)).toBe('')
    expect(normalizeProjectPath(' /group/sub/project/ ', base)).toBe('group/sub/project')
    expect(normalizeProjectPath('my-group', base)).toBe('my-group')
    expect(normalizeProjectPath('https://example.com/gitlab/group/project', base)).toBe('group/project')
    for (const bad of ['group/../admin', '_hidden/project', 'group/pro ject', 'group?x=1', 'https://other.example/group']) {
      expect(() => normalizeProjectPath(bad, base)).toThrow(expect.objectContaining({ code: 'invalid-settings' }))
    }
  })

  it('reads GitLab issue list parameters and refuses ones it does not pass on', () => {
    expect(parseQuery(undefined)).toEqual([['scope', 'assigned_to_me'], ['state', 'opened']])
    expect(parseQuery(' \n ')).toEqual(parseQuery(DEFAULT_GITLAB_QUERY))
    expect(parseQuery('?scope=all&state=opened\nlabels=bug,priority::1&not[labels]=wontfix&assignee_username[]=ann')).toEqual([
      ['scope', 'all'], ['state', 'opened'], ['labels', 'bug,priority::1'], ['not[labels]', 'wontfix'], ['assignee_username[]', 'ann']
    ])
    expect(parseQuery('search=a%20b&labels=C++')).toEqual([['search', 'a b'], ['labels', 'C++']])
    for (const bad of ['order_by=created_at', 'per_page=5', 'page=2', 'private_token=x', 'not[scope]=all', 'scope=everything', 'state=open']) {
      expect(() => parseQuery(bad)).toThrow(expect.objectContaining({ code: 'invalid-settings' }))
    }
  })

  it('keeps values readable and round-trips what would split them', () => {
    const filter = parseQuery('search=R%26D 100%&labels=a,b')
    expect(filter).toEqual([['search', 'R&D 100%'], ['labels', 'a,b']])
    expect(formatQuery(filter)).toBe('search=R%26D 100%25&labels=a,b')
    expect(parseQuery(formatQuery(filter))).toEqual(filter)
  })

  it('normalises every setting together', () => {
    const provider = gitlabProvider()
    expect(provider.normalizeSettings({})).toEqual({ baseUrl: 'https://gitlab.com', query: DEFAULT_GITLAB_QUERY, project: '' })
    expect(provider.normalizeSettings({ baseUrl: 'http://Git.Intra/gitlab/', query: 'state=all\nlabels=bug', project: 'http://git.intra/gitlab/team/app', ignored: 'x' }))
      .toEqual({ baseUrl: 'http://git.intra/gitlab', query: 'state=all&labels=bug', project: 'team/app' })
  })
})
