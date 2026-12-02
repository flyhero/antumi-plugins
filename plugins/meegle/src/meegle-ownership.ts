import type { SourceUser } from '@antumi/plugin-sdk'

// Names and participation do not establish ownership; every member must have a stable ID.
export function people(value: unknown): SourceUser[] | undefined {
  if (!Array.isArray(value)) return undefined
  const found = new Map<string, SourceUser>()
  for (const item of value) {
    const fields = item && typeof item === 'object' ? new Map(Object.entries(item)) : new Map<string, unknown>()
    const raw = typeof item === 'string' ? item : fields.get('user_key') ?? fields.get('key') ?? fields.get('id')
    if (typeof raw !== 'string' || !raw.trim() || raw.length > 500) return undefined
    const name = fields.get('name_cn') ?? fields.get('name') ?? fields.get('name_en') ?? raw
    found.set(raw, { id: raw, name: (typeof name === 'string' ? name : raw).slice(0, 200) })
  }
  return found.size <= 50 ? [...found.values()] : undefined
}

// Who wrote a comment, by the user_key the viewer and the owners go by. Only an object that names one
// counts: a bare string might be a display name, and Meegle's comment shape is not documented.
export function commentAuthorId(creator: unknown): string | undefined {
  if (!creator || typeof creator !== 'object' || Array.isArray(creator)) return undefined
  const fields = new Map(Object.entries(creator))
  const raw = fields.get('user_key') ?? fields.get('key')
  return typeof raw === 'string' && raw.trim() && raw.length <= 500 ? raw : undefined
}
