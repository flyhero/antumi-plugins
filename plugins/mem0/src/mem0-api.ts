// infer false stores the text as written; otherwise Mem0 extracts what to remember from it. at: when it
// was said, in milliseconds since the epoch.
export type AddOptions = { infer?: false; at?: number }
export type Mem0Request = { method: 'POST' | 'DELETE'; path: string; body?: unknown }

// Where the two kinds of Mem0 server differ: address, authentication, paths and bodies. What they
// answer is alike enough for one reading (mem0-client.ts).
export type Mem0Api = {
  base: string
  headers: Readonly<Record<string, string>>
  search(query: string, userId: string, topK: number): Mem0Request
  add(text: string, userId: string, options: AddOptions): Mem0Request
  remove(id: string): Mem0Request
}
