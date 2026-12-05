import { z } from 'zod'
import { MAX_SNAPSHOT_LENGTH, SourceError, SourceComment, type SourceUser } from '@antumi/plugin-sdk'

export const User = z.object({ username: z.string().min(1).max(500), nickname: z.string().nullish(), is_npc: z.boolean().optional() })
export const Comment = z.object({
  id: z.string().min(1).max(500), body: z.string(), author: User.nullish(),
  created_at: z.string().nullish(), updated_at: z.string().nullish()
})

export function person(user: z.infer<typeof User>): SourceUser {
  return { id: user.username, name: user.nickname || user.username }
}

export function structuredComment(row: z.infer<typeof Comment>, url: string): SourceComment {
  const createdAt = Date.parse(row.created_at ?? '')
  const updatedAt = row.updated_at ? Date.parse(row.updated_at) : null
  if (!Number.isFinite(createdAt) || createdAt < 0 || (updatedAt !== null && (!Number.isFinite(updatedAt) || updatedAt < 0))) {
    throw new SourceError('request-failed', 'CNB 评论缺少有效时间，无法安全建立同步游标')
  }
  return SourceComment.parse({
    id: row.id, author: (row.author?.nickname || row.author?.username || '未知用户').slice(0, 500),
    ...(row.author ? { authorId: row.author.username, ...(row.author.is_npc === undefined ? {} : { bot: row.author.is_npc }) } : {}),
    createdAt, updatedAt, url, markdown: row.body.slice(0, MAX_SNAPSHOT_LENGTH), truncated: row.body.length > MAX_SNAPSHOT_LENGTH
  })
}
