import { describe, expect, it } from 'vitest'
import { absoluteUploads, gitlabImages } from './gitlab-images.js'

const base = 'https://example.com/gitlab'
const secret = 'e347c11f3d02db441cb670dd122b111d'

describe('GitLab image references', () => {
  it('reads project uploads from inline, reference-style and HTML images, ignoring code and links', () => {
    const markdown = [
      `![Screenshot](/uploads/${secret}/shot.png "title")`,
      '![same][shot]',
      `[shot]: /uploads/${secret}/shot.png`,
      `<img alt="A &amp; B" src="/uploads/${'a'.repeat(32)}/a%20b.jpeg">`,
      `\`![example](/uploads/${'b'.repeat(32)}/code.png)\``,
      `\`\`\`md\n![example](/uploads/${'c'.repeat(32)}/block.png)\n\`\`\``,
      `[ordinary link](/uploads/${'d'.repeat(32)}/notes.pdf)`
    ].join('\n\n')
    const images = gitlabImages(markdown, base, 'group/sub/project')
    expect(images.map(({ name, project, secret, filename }) => [name, project, secret, filename])).toEqual([
      ['Screenshot', 'group/sub/project', secret, 'shot.png'],
      ['A & B', 'group/sub/project', 'a'.repeat(32), 'a b.jpeg']
    ])
    expect(images[0]?.id).toMatch(/^[0-9a-f]{64}$/)
  })

  it('reads absolute uploads on the instance, under its subpath, and by project id', () => {
    const markdown = [
      `![a](${base}/other/project/uploads/${secret}/a.png)`,
      `![b](https://EXAMPLE.com/gitlab/-/project/42/uploads/${secret}/b.png)`,
      `![c](/gitlab/group/project/uploads/${secret}/c.png)`
    ].join('\n')
    expect(gitlabImages(markdown, base, 'group/project').map(({ project, filename }) => [project, filename])).toEqual([
      ['other/project', 'a.png'], ['42', 'b.png'], ['group/project', 'c.png']
    ])
  })

  it('never takes images from other sites, other instances or outside the subpath', () => {
    const markdown = [
      `![](https://evil.example/uploads/${secret}/a.png)`,
      `![](https://example.com/group/project/uploads/${secret}/a.png)`,
      `![](http://example.com/gitlab/group/project/uploads/${secret}/a.png)`,
      `![](https://user:pw@example.com/gitlab/group/project/uploads/${secret}/a.png)`,
      `![](https://example.com:8443/gitlab/group/project/uploads/${secret}/a.png)`,
      '![](data:image/png;base64,abc)',
      `![](/uploads/not-a-secret/a.png)`,
      `![](/uploads/${secret}/..%2Fescape.png)`,
      `![](/uploads/${secret}/nested/a.png)`
    ].join('\n')
    expect(gitlabImages(markdown, base, 'group/project')).toEqual([])
  })

  it('identifies an upload the same way however it is linked, and limits names', () => {
    const relative = gitlabImages(`![${'x'.repeat(200)}](/uploads/${secret.toUpperCase()}/a.png)`, base, 'Group/Project')
    const absolute = gitlabImages(`![](${base}/group/project/uploads/${secret}/a.png)`, base, 'group/project')
    expect(relative[0]?.id).toBe(absolute[0]?.id)
    expect(relative[0]?.name).toHaveLength(120)
    expect(absolute[0]?.name).toBe('a.png')
    expect(gitlabImages(Array.from({ length: 120 }, (_, i) => `![${i}](/uploads/${secret}/${i}.png)`).join('\n'), base, 'g/p')).toHaveLength(100)
  })

  it('points relative upload links at the project for readers outside GitLab', () => {
    const markdown = `![a](/uploads/${secret}/a.png) <img src="/uploads/${secret}/b.png">\n[c]: /uploads/${secret}/c.png\n\`/uploads/kept\``
    expect(absoluteUploads(markdown, base, 'group/project')).toBe(
      `![a](${base}/group/project/uploads/${secret}/a.png) <img src="${base}/group/project/uploads/${secret}/b.png">\n[c]: ${base}/group/project/uploads/${secret}/c.png\n\`/uploads/kept\``
    )
  })
})
