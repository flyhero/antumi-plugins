import { expect, test } from 'vitest'
// @ts-expect-error A build script, without types.
import { edit } from '../bundle.mjs'

test('stops the build when an edit to pdf.js no longer fits', () => {
  expect(edit('a b a', /a/g, 'c', 2)).toBe('c b c')
  expect(() => edit('a b a', /a/g, 'c', 1)).toThrow(/pdf\.js changed: expected 1/)
  expect(() => edit('b', /a/g, 'c', 1)).toThrow(/found 0/)
})
