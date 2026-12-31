// Why a file cannot be shown, each with its own message.
export type Problem = 'encrypted' | 'damaged' | 'gone'

// What pdf.js throws names itself; anything else is a file it could not read.
export const problemOf = (error: unknown): Problem => (error instanceof Error && error.name === 'PasswordException' ? 'encrypted' : 'damaged')
