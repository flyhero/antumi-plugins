import { MAX_SNAPSHOT_LENGTH } from '@antumi/plugin-sdk'
import type { GitLabIssue } from './gitlab-client.js'

const pad = (value: number) => String(value).padStart(2, '0')

function formatTime(ms: number | null): string {
  if (ms === null) return ''
  const date = new Date(ms)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function commentSection(issue: GitLabIssue): string | null {
  const comments = issue.comments.flatMap((comment) => {
    const byline = [`**${comment.author || '匿名'}**`, formatTime(comment.created)].filter(Boolean).join(' · ')
    return comment.body ? [`${byline}\n\n${comment.body}`] : []
  })
  if (comments.length === 0) return null
  const earlier = issue.commentTotal - issue.comments.length
  const note = earlier > 0 ? [`（这里是最近 ${issue.comments.length} 条，更早的 ${earlier} 条在 GitLab 上）`] : []
  return ['## 评论', ...note, ...comments].join('\n\n')
}

export function gitlabIssueSnapshot(issue: GitLabIssue, imageNote = ''): string {
  const metadata = [
    `项目：${issue.project}`,
    `作者：${issue.author || '未知'}`,
    issue.assigneeNames.length > 0 ? `处理人：${issue.assigneeNames.join('、')}` : null,
    issue.labels.length > 0 ? `标签：${issue.labels.join('、')}` : null,
    `链接：${issue.url}`
  ]
    .filter((line) => line !== null)
    .join('\n')
  const text = [metadata, issue.body, commentSection(issue)].filter((section) => section !== null && section !== '').join('\n\n')
  const marker = '\n\n……（内容过长，后面的部分请在 GitLab 上查看）'
  const suffix = imageNote ? `\n\n${imageNote}` : ''
  const limit = MAX_SNAPSHOT_LENGTH - suffix.length
  return (text.length > limit ? text.slice(0, limit - marker.length) + marker : text) + suffix
}
