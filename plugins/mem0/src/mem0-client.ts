import { PluginError, pickText } from '@antumi/plugin-sdk'
import { z } from 'zod'
import type { AddOptions, Mem0Api, Mem0Request } from './mem0-api.js'

export type Memory = { id: string; memory: string }
// hasKey: whether the api's headers carry one, for what a 401 says.
export type Mem0Call = { api: Mem0Api; hasKey: boolean; locale: string; signal: AbortSignal; fetch: typeof fetch }

const Found = z.object({ results: z.array(z.unknown()) })
const Entry = z.object({ id: z.string(), memory: z.string() })
// The cloud queues an add (PENDING), or with infer false has done it, and only FAILED says nothing was
// kept; a self-hosted server answers with the memories it made, which may rightly be none.
const Added = z.object({ status: z.string().optional() })

export async function searchMemories(call: Mem0Call, query: string, userId: string, topK: number): Promise<Memory[]> {
  const response = await request(call, call.api.search(query, userId, topK))
  return (await read(call, response, Found)).results.flatMap((each) => {
    const entry = Entry.safeParse(each)
    return entry.success ? [entry.data] : []
  })
}

export async function addMemory(call: Mem0Call, text: string, userId: string, options: AddOptions = {}): Promise<void> {
  const response = await request(call, call.api.add(text, userId, options))
  if ((await read(call, response, Added)).status === 'FAILED') {
    throw new PluginError(pickText({ 'zh-CN': 'Mem0 没能保存这条记忆', en: 'Mem0 could not save the memory' }, call.locale))
  }
}

// False when there is no memory by that id.
export async function deleteMemory(call: Mem0Call, id: string): Promise<boolean> {
  const response = await request(call, call.api.remove(id), [404])
  return response.status !== 404
}

// Every failure is put in our own words: fetch's own messages can quote the header that holds the key.
async function request(call: Mem0Call, { method, path, body }: Mem0Request, allowed: number[] = []): Promise<Response> {
  let response: Response
  try {
    response = await call.fetch(`${call.api.base}${path}`, {
      method,
      headers: { ...call.api.headers, Accept: 'application/json', 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: call.signal
    })
  } catch {
    throw unreachable(call)
  }
  if (response.ok || allowed.includes(response.status)) return response
  if (response.status === 401) {
    if (!call.hasKey) throw new PluginError(pickText({ 'zh-CN': '这台 Mem0 服务器需要 API Key（401），请在插件设置里填写', en: 'This Mem0 server needs an API key (401); add it in the plugin settings' }, call.locale))
    throw new PluginError(pickText({ 'zh-CN': 'Mem0 拒绝了 API Key（401），请在插件设置里检查', en: 'Mem0 refused the API key (401); check it in the plugin settings' }, call.locale))
  }
  throw new PluginError(pickText({ 'zh-CN': `Mem0 返回了 ${response.status}`, en: `Mem0 answered ${response.status}` }, call.locale))
}

async function read<T>(call: Mem0Call, response: Response, schema: z.ZodType<T>): Promise<T> {
  let body: unknown
  try {
    body = await response.json()
  } catch {
    if (call.signal.aborted) throw unreachable(call)
  }
  const parsed = schema.safeParse(body)
  if (parsed.success) return parsed.data
  throw new PluginError(pickText({ 'zh-CN': 'Mem0 返回的内容无法识别', en: 'Mem0 answered with something unexpected' }, call.locale))
}

function unreachable(call: Mem0Call): PluginError {
  return new PluginError(call.signal.aborted
    ? pickText({ 'zh-CN': 'Mem0 没有及时回答', en: 'Mem0 did not answer in time' }, call.locale)
    : pickText({ 'zh-CN': '无法连接 Mem0', en: 'Cannot reach Mem0' }, call.locale))
}
