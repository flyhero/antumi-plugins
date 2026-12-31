import { expect, test } from 'vitest'
import { problemOf } from './problem'

test('tells a password from a file that cannot be read', () => {
  expect(problemOf(Object.assign(new Error('No password given'), { name: 'PasswordException' }))).toBe('encrypted')
  expect(problemOf(Object.assign(new Error('Invalid PDF structure.'), { name: 'InvalidPDFException' }))).toBe('damaged')
  expect(problemOf(undefined)).toBe('damaged')
})
