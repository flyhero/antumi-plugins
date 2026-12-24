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

// Antumi keeps the key when the address changes, so one that is plainly the other side's by its
// prefix is not sent.
function mem0Api(context: Mem0Context): Mem0Api {
  const { settings, locale } = context
  const apiKey = key(context)
  const server = typeof settings.serverUrl === 'string' ? settings.serverUrl.trim() : ''
  if (server) {
    const base = serverAddress(server, settings.http === 'any', locale)
    if (apiKey?.startsWith('m0-')) throw new PluginError(pickText({
      'zh-CN': '填的 API Key 是 Mem0 云端的，没有发给自建服务器。请在插件设置里换成这台服务器的 Key；没开启认证就清掉它',
      en: 'The API key is for the Mem0 cloud and was not sent to your own server. Replace it with that server\'s key in the plugin settings, or clear it if authentication is off'
    }, locale))
    return selfHostedApi(base, apiKey)
  }
  if (!apiKey) throw new PluginError(pickText({
    'zh-CN': '请先在插件设置里填写 Mem0 的 API Key；用自建的 Mem0 则填写服务器地址',
    en: 'Set the Mem0 API key in the plugin settings first, or the server address if you host Mem0 yourself'
  }, locale))
  if (apiKey.startsWith('m0sk_')) throw new PluginError(pickText({
    'zh-CN': '填的 API Key 是自建服务器的，没有发给 Mem0 云端。请在插件设置里填写服务器地址，或换成云端的 Key',
    en: 'The API key is for a self-hosted server and was not sent to the Mem0 cloud. Fill in the server address in the plugin settings, or use a cloud key'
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
