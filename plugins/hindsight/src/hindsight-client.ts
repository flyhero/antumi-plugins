import { PluginError, pickText } from '@antumi/plugin-sdk'
import { z } from 'zod'

// base: the server without a trailing slash; the cloud and a self-hosted one have the same API.
export type HindsightCall = { base: string; apiKey: string | undefined; bankId: string; locale: string; signal: AbortSignal; fetch: typeof fetch }
// quick: only observations, the layer Hindsight merges facts into, and the least searching; its
// reranker's time grows with what it is given to read. full: the facts themselves too.
export type RecallDepth = 'quick' | 'full'

const Found = z.object({ results: z.array(z.unknown()) })
const Entry = z.object({ text: z.string() })
const Retained = z.object({ success: z.literal(true) })
const Reflected = z.object({ text: z.string() })
const Refusal = z.object({ detail: z.string() })

// Best first, as many as fit in maxTokens; at least one when anything is found.
export async function recallMemories(call: HindsightCall, query: string, options: { depth: RecallDepth; maxTokens: number; at?: number }): Promise<string[]> {
  const response = await request(call, '/memories/recall', {
    query, max_tokens: options.maxTokens,
    // An observation is made from facts: without prefer_observations the same thing comes back twice.
    ...(options.depth === 'quick' ? { budget: 'low', types: ['observation'] } : { budget: 'mid', prefer_observations: true }),
    query_timestamp: localTime(options.at),
    include: { entities: null }
  }, [404])
  if (response.status === 404) {
    // The first retain creates the bank, so before it there is rightly nothing to find.
    if (await missingBank(response)) return []
    throw answered(call, 404)
  }
  return (await read(call, response, Found)).results.flatMap((each) => {
    const entry = Entry.safeParse(each)
    return entry.success ? [entry.data.text] : []
  })
}

// Queued: the server answers at once and extracts afterwards. context: whose words these are, which
// the extraction goes by; without it "I" may be taken for the agent. at: when they were said, now unless given.
export async function retainMemory(call: HindsightCall, content: string, context: string, at?: number): Promise<void> {
  await read(call, await request(call, '/memories', { items: [{ content, context, timestamp: localTime(at) }], async: true }), Retained)
}

export async function reflect(call: HindsightCall, query: string): Promise<string> {
  return (await read(call, await request(call, '/reflect', { query, budget: 'low' }), Reflected)).text.trim()
}

// With this computer's UTC offset, so that "yesterday" is the user's.
export function localTime(at: number = Date.now()): string {
  const date = new Date(at)
  const minutes = -date.getTimezoneOffset()
  const two = (value: number) => String(value).padStart(2, '0')
  const local = new Date(date.getTime() + minutes * 60_000).toISOString().slice(0, 19)
  return `${local}${minutes < 0 ? '-' : '+'}${two(Math.floor(Math.abs(minutes) / 60))}:${two(Math.abs(minutes) % 60)}`
}

async function missingBank(response: Response): Promise<boolean> {
  try {
    const refusal = Refusal.safeParse(await response.json())
    return refusal.success && /^Bank .* not found$/s.test(refusal.data.detail)
  } catch { return false }
}

// Every failure is put in our own words: fetch's own messages can quote the header that holds the key.
async function request(call: HindsightCall, path: string, body: unknown, allowed: number[] = []): Promise<Response> {
  let response: Response
  try {
    response = await call.fetch(`${call.base}/v1/default/banks/${encodeURIComponent(call.bankId)}${path}`, {
      method: 'POST',
      headers: { ...(call.apiKey ? { Authorization: `Bearer ${call.apiKey}` } : {}), Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: call.signal
    })
  } catch {
    throw unreachable(call)
  }
  if (response.ok || allowed.includes(response.status)) return response
  throw answered(call, response.status)
}

function answered(call: HindsightCall, status: number): PluginError {
  // The server says the same of a missing key and a wrong one.
  if ((status === 401 || status === 403) && !call.apiKey) return new PluginError(pickText({ 'zh-CN': `这台 Hindsight 服务器需要 API Key（${status}），请在插件设置里填写`, en: `This Hindsight server needs an API key (${status}); add it in the plugin settings` }, call.locale))
  if (status === 401 || status === 403) return new PluginError(pickText({ 'zh-CN': `Hindsight 拒绝了 API Key（${status}），请在插件设置里检查`, en: `Hindsight refused the API key (${status}); check it in the plugin settings` }, call.locale))
  if (status === 404) return new PluginError(pickText({ 'zh-CN': '这个地址上没有 Hindsight 的接口（404），请在插件设置里检查服务器地址', en: 'There is no Hindsight API at this address (404); check the server address in the plugin settings' }, call.locale))
  return new PluginError(pickText({ 'zh-CN': `Hindsight 返回了 ${status}`, en: `Hindsight answered ${status}` }, call.locale))
}

async function read<T>(call: HindsightCall, response: Response, schema: z.ZodType<T>): Promise<T> {
  let body: unknown
  try {
    body = await response.json()
  } catch {
    if (call.signal.aborted) throw unreachable(call)
  }
  const parsed = schema.safeParse(body)
  if (parsed.success) return parsed.data
  throw new PluginError(pickText({ 'zh-CN': 'Hindsight 返回的内容无法识别', en: 'Hindsight answered with something unexpected' }, call.locale))
}

function unreachable(call: HindsightCall): PluginError {
  return new PluginError(call.signal.aborted
    ? pickText({ 'zh-CN': 'Hindsight 没有及时回答', en: 'Hindsight did not answer in time' }, call.locale)
    : pickText({ 'zh-CN': '无法连接 Hindsight', en: 'Cannot reach Hindsight' }, call.locale))
}
