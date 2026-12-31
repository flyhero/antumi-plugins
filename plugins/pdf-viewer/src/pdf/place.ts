import { isRecord, positive } from '../file-page'

export type Zoom = 'fit' | number
// The page at the top of the view, and the point of it in the corner, in the PDF's own units.
export type Place = { page: number; top: number | null; left: number | null }

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4]
const MIN = 0.25
const MAX = 4

// Around the widest page.
const MARGIN = 16
// A small panel shrinks a page; a wide one makes it no larger than this.
const FIT_MAX = 1.25

export const clampZoom = (scale: number) => Math.min(MAX, Math.max(MIN, scale))

export const fitZoom = (available: number, pageWidth: number) => (pageWidth > 0 ? Math.min(FIT_MAX, Math.max(MIN, (available - MARGIN * 2) / pageWidth)) : 1)

// The next step up or down from any scale, a fitted one included.
export function stepZoom(scale: number, direction: 1 | -1): number {
  const near = 0.01
  const next = direction > 0 ? ZOOM_STEPS.find((step) => step > scale + near) : ZOOM_STEPS.findLast((step) => step < scale - near)
  return next ?? (direction > 0 ? MAX : MIN)
}

const coordinate = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null)

export function keptView(state: unknown): { zoom: Zoom; place: Place } {
  const kept = isRecord(state) ? state : {}
  return {
    zoom: positive(kept.zoom) ? clampZoom(positive(kept.zoom)) : 'fit',
    place: { page: Math.max(1, Math.floor(positive(kept.page))), top: coordinate(kept.top), left: coordinate(kept.left) }
  }
}

// The page typed in the box, or undefined for something that is not one of the document's.
export function typedPage(text: string, count: number): number | undefined {
  const page = /^\s*\d+\s*$/.test(text) ? Number(text) : 0
  return page >= 1 && page <= count ? page : undefined
}
