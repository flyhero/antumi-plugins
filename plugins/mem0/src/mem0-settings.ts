import { PluginError, pickText } from '@antumi/plugin-sdk'
import type { Mem0Call } from './mem0-client.js'

// What the handlers read of a call's context.
export type Mem0Context = {
  settings: Readonly<Record<string, string | boolean>>
  secrets: Readonly<Record<string, string>>
  locale: string
  signal: AbortSignal
}

export function mem0Call(context: Mem0Context, fetcher: typeof fetch): Mem0Call {
  const apiKey = context.secrets.apiKey?.trim()
  if (!apiKey) throw new PluginError(pickText({ 'zh-CN': '请先在插件设置里填写 Mem0 的 API Key', en: 'Set the Mem0 API key in the plugin settings first' }, context.locale))
  return { apiKey, locale: context.locale, signal: context.signal, fetch: fetcher }
}

export function userId({ settings }: Mem0Context): string {
  return (typeof settings.userId === 'string' && settings.userId.trim()) || 'antumi'
}

export function topK({ settings }: Mem0Context): number {
  const value = Number(settings.topK)
  return Number.isInteger(value) && value >= 1 && value <= 20 ? value : 5
}
