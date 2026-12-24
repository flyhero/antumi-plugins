import { PluginError, pickText } from '@antumi/plugin-sdk'
import type { Mem0Api } from './mem0-api.js'
import type { Mem0Call } from './mem0-client.js'
import { cloudApi } from './mem0-cloud.js'
import { selfHostedApi } from './mem0-self-hosted.js'
import { serverAddress } from './server-address.js'

// What the handlers read of a call's context.
export type Mem0Context = {
  settings: Readonly<Record<string, string | boolean>>
  secrets: Readonly<Record<string, string>>
  locale: string
  signal: AbortSignal
}

export function mem0Call(context: Mem0Context, fetcher: typeof fetch): Mem0Call {
  const api = mem0Api(context)
  return { api, hasKey: !!key(context), locale: context.locale, signal: context.signal, fetch: fetcher }
}

const key = ({ secrets }: Mem0Context) => secrets.apiKey?.trim() || undefined

function mem0Api(context: Mem0Context): Mem0Api {
  const { settings, locale } = context
  const apiKey = key(context)
  const server = typeof settings.serverUrl === 'string' ? settings.serverUrl.trim() : ''
  if (server) return selfHostedApi(serverAddress(server, settings.http === 'any', locale), apiKey)
  if (!apiKey) throw new PluginError(pickText({
    'zh-CN': '请先在插件设置里填写 Mem0 的 API Key；用自建的 Mem0 则填写服务器地址',
    en: 'Set the Mem0 API key in the plugin settings first, or the server address if you host Mem0 yourself'
  }, locale))
  return cloudApi(apiKey)
}

export function userId({ settings }: Mem0Context): string {
  return (typeof settings.userId === 'string' && settings.userId.trim()) || 'antumi'
}

export function topK({ settings }: Mem0Context): number {
  const value = Number(settings.topK)
  return Number.isInteger(value) && value >= 1 && value <= 20 ? value : 5
}
