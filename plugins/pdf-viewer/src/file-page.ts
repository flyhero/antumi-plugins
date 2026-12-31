import { pickText, type PageFile, type PageHost } from '@antumi/plugin-sdk/page'
import { problemOf, type Problem } from './problem'

type Message = { title: string; detail: string }
const LOADING = { en: 'Opening…', zh: '正在打开…' }
const MESSAGES: Record<Problem, { en: Message; zh: Message }> = {
  encrypted: {
    en: { title: 'This file is password-protected', detail: 'Open it in another app and enter the password there.' },
    zh: { title: '文件有密码保护', detail: '请用其他应用打开，在那里输入密码。' }
  },
  damaged: {
    en: { title: 'This file cannot be opened', detail: 'It is damaged, or it is not a PDF.' },
    zh: { title: '无法打开这个文件', detail: '文件已损坏，或不是 PDF。' }
  },
  gone: {
    en: { title: 'This file was deleted', detail: 'It shows again if the file comes back.' },
    zh: { title: '文件已删除', detail: '文件恢复后会重新显示。' }
  }
}
// A file that opens faster than this never shows the loading text.
const LOADING_DELAY_MS = 250

export function element(selector: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(selector)
  if (!found) throw new Error(`Missing ${selector}`)
  return found
}

// Shows each version of the file in #stage through `open`, and in #notice why there is nothing to
// show. `open` stops, or drops its result, once its signal is aborted: a newer version has arrived.
export function showFile(host: PageHost, open: (file: PageFile, signal: AbortSignal) => Promise<void>): void {
  const stage = element('#stage')
  const notice = element('#notice')
  let running: AbortController | undefined
  let shown = false
  let loading: ReturnType<typeof setTimeout> | undefined

  const say = (title: string, detail = '') => {
    notice.replaceChildren(Object.assign(document.createElement('strong'), { textContent: title }), Object.assign(document.createElement('span'), { textContent: detail }))
    notice.hidden = false
    // Laid out but not seen, so its scroll position survives.
    stage.classList.add('covered')
    stage.inert = true
  }
  const fail = (problem: Problem) => {
    shown = false
    const { title, detail } = pickText(MESSAGES[problem], host.locale)
    say(title, detail)
  }

  // A newer version replaces the one on screen without passing through the loading text.
  const wait = () => { if (!shown) loading = setTimeout(say, LOADING_DELAY_MS, pickText(LOADING, host.locale)) }

  wait()
  host.onFile((file) => {
    running?.abort()
    clearTimeout(loading)
    const run = running = new AbortController()
    if (!file) return fail('gone')
    document.title = file.name
    stage.setAttribute('aria-label', file.name)
    wait()
    open(file, run.signal).then(() => {
      if (run.signal.aborted) return
      clearTimeout(loading)
      shown = true
      notice.hidden = true
      stage.classList.remove('covered')
      stage.inert = false
    }, (error: unknown) => {
      if (run.signal.aborted) return
      clearTimeout(loading)
      fail(problemOf(error))
    })
  })
}

// Keeps the place in the file, at most a few times a second.
export function placeKeeper(host: PageHost, read: () => unknown): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  return () => {
    timer ??= setTimeout(() => {
      timer = undefined
      // The host refuses more than 32 KiB; the place is then as it was last kept.
      try { host.setState(read()) } catch { /* not kept */ }
    }, 200)
  }
}

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
export const positive = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)
