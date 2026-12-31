import { expect, test } from 'vitest'
import { clampZoom, fitZoom, keptView, stepZoom, typedPage } from './place'

test('fits the widest page between its margins, within limits', () => {
  expect(fitZoom(832, 800)).toBe(1)
  expect(fitZoom(432, 800)).toBe(0.5)
  expect(fitZoom(4000, 800)).toBe(1.25)
  expect(fitZoom(100, 8000)).toBe(0.25)
  expect(fitZoom(832, 0)).toBe(1)
})

test('steps from a fitted scale to the next one, and stops at the ends', () => {
  expect(stepZoom(0.77, 1)).toBe(1)
  expect(stepZoom(0.77, -1)).toBe(0.75)
  expect(stepZoom(1, 1)).toBe(1.25)
  expect(stepZoom(4, 1)).toBe(4)
  expect(stepZoom(0.25, -1)).toBe(0.25)
  expect(clampZoom(9)).toBe(4)
})

test('takes back what it kept, and starts at the top with anything else', () => {
  const start = { zoom: 'fit', place: { page: 1, top: null, left: null } }
  for (const state of [null, 'x', [], {}, { zoom: -1, page: 0, top: '5', left: NaN }]) expect(keptView(state)).toEqual(start)
  expect(keptView({ zoom: 1.5, page: 12, top: 518.9, left: -139 })).toEqual({ zoom: 1.5, place: { page: 12, top: 518.9, left: -139 } })
  expect(keptView({ zoom: 'fit', page: 3 }).zoom).toBe('fit')
})

test('goes only to a page the document has', () => {
  expect(typedPage(' 12 ', 30)).toBe(12)
  for (const text of ['0', '31', '', '1.5', '-2', 'abc', '1e1']) expect(typedPage(text, 30)).toBeUndefined()
})
