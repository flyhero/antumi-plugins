import { connect, pageWorker, pickText, type PageFile } from '@antumi/plugin-sdk/page'
import { pdfjs } from './pdfjs'
import { EventBus, FindState, PDFFindController, PDFLinkService, PDFViewer } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs'
import { element, placeKeeper, showFile } from '../file-page'
import { BundledData } from './bundled-data'
import { clampZoom, fitZoom, keptView, stepZoom, typedPage, type Zoom } from './place'

const TEXT = {
  en: {
    tools: 'Page and zoom', page: 'Page', out: 'Zoom out', in: 'Zoom in', reset: 'Actual size', fit: 'Fit to width',
    find: 'Search', previous: 'Previous match', next: 'Next match', close: 'Close search', none: 'No matches'
  },
  zh: {
    tools: '页码和缩放', page: '页码', out: '缩小', in: '放大', reset: '实际大小', fit: '适合宽度',
    find: '搜索', previous: '上一处', next: '下一处', close: '关闭搜索', none: '没有找到'
  }
}

const input = (selector: string): HTMLInputElement => {
  const found = element(selector)
  if (!(found instanceof HTMLInputElement)) throw new Error(`${selector} is not an input`)
  return found
}

async function start() {
  // Search is this page's: taken before the SDK hands the key to the app.
  let openFind = () => {}
  window.addEventListener('keydown', (event) => {
    if (event.key.toLowerCase() !== 'f' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
    event.preventDefault()
    event.stopImmediatePropagation()
    openFind()
  }, true)

  const host = await connect()
  const text = pickText(TEXT, host.locale)
  document.documentElement.lang = host.locale
  const stage = element('#stage')
  const pages = element('#pages')
  const pageNumber = input('#page-number')
  const pageCount = element('#page-count')
  const reset = element('#zoom-reset')
  const fit = element('#zoom-fit')
  const find = element('#find')
  const findText = input('#find-text')
  const findCount = element('#find-count')

  const eventBus = new EventBus()
  const linkService = new PDFLinkService({ eventBus, ignoreDestinationZoom: true })
  const findController = new PDFFindController({ eventBus, linkService })
  const viewer = new PDFViewer({
    container: stage as HTMLDivElement,
    viewer: pages as HTMLDivElement,
    eventBus,
    linkService,
    findController,
    // Drawn as they look on paper: a form is not filled in here, nor a page edited.
    annotationMode: pdfjs.AnnotationMode.ENABLE,
    annotationEditorMode: pdfjs.AnnotationEditorType.DISABLE,
    removePageBorders: true
  })
  linkService.setViewer(viewer)

  let { zoom, place } = keptView(host.state)
  // Between two versions the viewer is empty, and where it then is says nothing.
  let following = false
  const keep = placeKeeper(host, () => ({ zoom, ...place }))

  const restore = () => {
    // Never scrolled: the margin above the first page shows too.
    if (place.page === 1 && place.top === null) return stage.scrollTo({ top: 0, behavior: 'instant' })
    viewer.scrollPageIntoView({ pageNumber: Math.min(place.page, viewer.pagesCount), destArray: [null, { name: 'XYZ' }, place.left, place.top, null], allowNegativeOffset: true })
  }
  // The widest page, so that none is cut off and all stay centred.
  const fitted = () => {
    let width = 0
    for (let i = 0; i < viewer.pagesCount; i++) {
      const page = viewer.getPageView(i)
      width = Math.max(width, page.width / page.scale)
    }
    return fitZoom(stage.clientWidth, width)
  }
  const applyZoom = () => {
    const scale = zoom === 'fit' ? fitted() : zoom
    if (scale !== viewer.currentScale || !viewer.currentScaleValue) viewer.currentScaleValue = String(scale)
    fit.setAttribute('aria-pressed', String(zoom === 'fit'))
  }
  const setZoom = (next: Zoom) => { zoom = next; applyZoom(); keep() }

  eventBus.on('updateviewarea', ({ location }: { location: { pageNumber: number; top: number; left: number } }) => {
    if (!following) return
    place = { page: location.pageNumber, top: location.top, left: location.left }
    keep()
  })
  eventBus.on('scalechanging', ({ scale }: { scale: number }) => { reset.textContent = `${Math.round(scale * 100)}%` })
  new ResizeObserver(() => { if (!following) return; applyZoom(); viewer.update() }).observe(stage)

  // A pinch arrives as a wheel with Ctrl held, and grows the page from under the pointer.
  stage.addEventListener('wheel', (event) => {
    if (!event.ctrlKey) return
    event.preventDefault()
    if (!following) return
    const next = clampZoom(viewer.currentScale * Math.exp(-event.deltaY / 200))
    viewer.updateScale({ drawingDelay: 300, scaleFactor: next / viewer.currentScale, origin: [event.clientX, event.clientY] })
    zoom = viewer.currentScale
    fit.setAttribute('aria-pressed', 'false')
    keep()
  }, { passive: false })

  const showPage = () => { pageNumber.value = String(viewer.currentPageNumber) }
  eventBus.on('pagechanging', () => { if (document.activeElement !== pageNumber) showPage() })
  pageNumber.addEventListener('focus', () => pageNumber.select())
  pageNumber.addEventListener('blur', showPage)
  pageNumber.addEventListener('keydown', (event) => {
    if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return
    const page = event.key === 'Enter' ? typedPage(pageNumber.value, viewer.pagesCount) : undefined
    if (page) viewer.currentPageNumber = page
    stage.focus()
  })

  const search = (type: '' | 'again', findPrevious = false) => {
    eventBus.dispatch('find', { source: find, type, query: findText.value, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious, matchDiacritics: false })
  }
  const showMatches = ({ current, total }: { current: number; total: number }) => {
    findCount.textContent = !findText.value ? '' : total ? `${current} / ${total}` : findCount.textContent
  }
  const closeFind = () => {
    find.hidden = true
    eventBus.dispatch('findbarclose', { source: find })
    stage.focus()
  }
  openFind = () => {
    if (stage.classList.contains('covered')) return
    if (find.hidden) {
      find.hidden = false
      if (findText.value) search('')
    }
    findText.focus()
    findText.select()
  }
  eventBus.on('updatefindmatchescount', ({ matchesCount }: { matchesCount: { current: number; total: number } }) => showMatches(matchesCount))
  eventBus.on('updatefindcontrolstate', ({ state, matchesCount }: { state: number; matchesCount: { current: number; total: number } }) => {
    if (state === FindState.NOT_FOUND) findCount.textContent = findText.value ? text.none : ''
    else showMatches(matchesCount)
  })
  findText.addEventListener('input', () => { findCount.textContent = ''; search('') })
  find.addEventListener('submit', (event) => event.preventDefault())
  find.addEventListener('keydown', (event) => {
    if (event.isComposing) return
    if (event.key === 'Escape') closeFind()
    else if (event.key === 'Enter' && event.target === findText) {
      event.preventDefault()
      search('again', event.shiftKey)
    }
  })

  element('#tools').setAttribute('aria-label', text.tools)
  for (const [field, label] of [[pageNumber, text.page], [findText, text.find]] as const) field.setAttribute('aria-label', label)
  findText.placeholder = text.find
  const actions: [string, string, () => void][] = [
    ['#zoom-out', text.out, () => setZoom(stepZoom(viewer.currentScale, -1))],
    ['#zoom-in', text.in, () => setZoom(stepZoom(viewer.currentScale, 1))],
    ['#zoom-reset', text.reset, () => setZoom(1)],
    ['#zoom-fit', text.fit, () => setZoom('fit')],
    ['#find-open', text.find, () => (find.hidden ? openFind() : closeFind())],
    ['#find-previous', text.previous, () => search('again', true)],
    ['#find-next', text.next, () => search('again')],
    ['#find-close', text.close, closeFind]
  ]
  for (const [selector, label, run] of actions) {
    const button = element(selector)
    button.title = label
    button.setAttribute('aria-label', label)
    button.addEventListener('click', run)
  }

  // A link never navigates the frame: the web opens in the app's browser, and pdf.js itself follows
  // one that leads elsewhere in the document.
  const follow = (event: MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest('a') : null
    if (!link) return
    event.preventDefault()
    const target = link.getAttribute('href') ?? ''
    if (event.type === 'click' && /^https?:/i.test(target) && target.length <= 4096 && URL.canParse(target)) host.open(target)
  }
  pages.addEventListener('click', follow)
  pages.addEventListener('auxclick', follow)

  const port = pageWorker('worker.js')
  // Its types come from a default of null, which leaves out the worker the port is for.
  const worker = new pdfjs.PDFWorker({ port: port as unknown as null })
  const crashed = new Promise<never>((_, reject) => port.addEventListener('error', (event) => reject(new Error(event.message))))
  crashed.catch(() => {})
  let shown: ReturnType<typeof pdfjs.getDocument> | undefined

  showFile(host, async (file: PageFile, signal) => {
    const task = pdfjs.getDocument({
      data: new Uint8Array(file.bytes), worker, BinaryDataFactory: BundledData,
      useWorkerFetch: false, useWasm: false, disableWorkerRendering: true, verbosity: pdfjs.VerbosityLevel.ERRORS
    })
    try {
      const pdf = await Promise.race([task.promise, crashed])
      if (signal.aborted) return void task.destroy()
      const old = shown
      shown = task
      following = false
      const ready = new Promise<void>((resolve) => eventBus.on('pagesinit', () => resolve(), { once: true }))
      viewer.setDocument(pdf)
      linkService.setDocument(pdf)
      void old?.destroy()
      // Fails with a document whose first page cannot be read.
      await Promise.race([ready, viewer.firstPagePromise?.then(() => ready), viewer.pagesPromise?.then(() => ready), crashed])
      if (signal.aborted) return
      applyZoom()
      restore()
      following = true
      showPage()
      pageNumber.style.width = `${Math.max(2, String(pdf.numPages).length) + 2}ch`
      pageCount.textContent = `/ ${pdf.numPages}`
      findCount.textContent = ''

      // Pages take the first one's size until each is read, so one of another size moves those below it.
      const placed = place
      let moved = false
      const move = () => { moved = true }
      for (const type of ['wheel', 'pointerdown', 'keydown']) window.addEventListener(type, move, { signal, once: true, passive: true })
      viewer.pagesPromise?.then(() => {
        if (signal.aborted) return
        applyZoom()
        if (moved) return
        place = placed
        restore()
      }, () => {})
    } catch (error) {
      if (shown !== task) void task.destroy()
      throw error
    }
  })
}

void start()
