import { PluginError, pickText } from '@antumi/plugin-sdk'
import type { HindsightCall } from './hindsight-client.js'
import { serverAddress } from './server-address.js'

const CLOUD = 'https://api.hindsight.ai'

// What the handlers read of a call's context.
export type HindsightContext = {
  settings: Readonly<Record<string, string | boolean>>
  secrets: Readonly<Record<string, string>>
  locale: string
  signal: AbortSignal
}

export function hindsightCall(context: HindsightContext, fetcher: typeof fetch): HindsightCall {
  const { settings, secrets, locale, signal } = context
  const apiKey = secrets.apiKey?.trim() || undefined
  const server = typeof settings.serverUrl === 'string' ? settings.serverUrl.trim() : ''
  if (!server && !apiKey) throw new PluginError(pickText({
    'zh-CN': '请先在插件设置里填写 Hindsight 的 API Key；用自建的 Hindsight 则填写服务器地址',
    en: 'Set the Hindsight API key in the plugin settings first, or the server address if you host Hindsight yourself'
  }, locale))
  return { base: server ? serverAddress(server, settings.http === 'any', locale) : CLOUD, apiKey, bankId: bankId(context), locale, signal, fetch: fetcher }
}

function bankId({ settings, locale }: HindsightContext): string {
  const bank = (typeof settings.bankId === 'string' && settings.bankId.trim()) || 'antumi'
  // It is one segment of the path, and the server reads an encoded slash as a separator.
  if (bank.includes('/') || bank === '.' || bank === '..') throw new PluginError(pickText({
    'zh-CN': '记忆库名称里不能有 /，请在插件设置里修改',
    en: 'The memory bank name cannot contain /; change it in the plugin settings'
  }, locale))
  return bank
}

export function maxTokens({ settings }: HindsightContext): number {
  const value = Number(settings.maxTokens)
  return Number.isInteger(value) && value > 0 ? value : 500
}
