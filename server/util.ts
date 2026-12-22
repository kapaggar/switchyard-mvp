import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { workflowContracts } from './contracts-bundle.ts'
export const id = () => randomUUID()
export const token = (n = 24) => randomBytes(n).toString('base64url')
export const digest = (v: string | Buffer) => createHash('sha256').update(v).digest('hex')
export const isId = (v: any) =>
  typeof v === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v)
export class Rejection extends Error {
  status: number
  constructor(status: number, code: string) {
    super(code)
    this.status = status
  }
}
export function requireIt(ok: any, status = 422, code = 'invalid_input'): asserts ok {
  if (!ok) throw new Rejection(status, code)
}
export function exact(obj: any, keys: string[], optional: string[] = []) {
  requireIt(
    obj &&
      typeof obj === 'object' &&
      !Array.isArray(obj) &&
      Object.keys(obj).every((k) => [...keys, ...optional].includes(k)) &&
      keys.every((k) => Object.hasOwn(obj, k)),
  )
}
export const read = (name: string) => {
  const bundled = process.env.SWITCHYARD_HOST === 'apps' ? workflowContracts[name] : undefined
  if (bundled !== undefined) return bundled
  return JSON.parse(readFileSync('contracts/design/workflows/' + name + '.json', 'utf8'))
}
export const slug = (s: any) => typeof s === 'string' && /^[a-z][a-z0-9_]{0,31}$/.test(s)
export function stable(o: any): string {
  return Array.isArray(o)
    ? '[' + o.map(stable).join(',') + ']'
    : o && typeof o === 'object'
      ? '{' +
        Object.keys(o)
          .sort()
          .map((k) => JSON.stringify(k) + ':' + stable(o[k]))
          .join(',') +
        '}'
      : JSON.stringify(o)
}
// Parse grammar with JSON.parse. Walk string tokens separately to catch duplicate keys before accepting the parsed object.
export function strictJSON(data: string | Buffer) {
  const text = typeof data === 'string' ? data : new TextDecoder('utf-8', { fatal: true }).decode(data)
  const out = JSON.parse(text)
  const stack: Set<string>[] = []
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '{' || ch === '[') {
      requireIt(stack.length < 32, 422, 'depth_limit')
      stack.push(new Set())
    } else if (ch === '}' || ch === ']') stack.pop()
    else if (ch === '"') {
      const s = i
      while (++i < text.length && text[i] !== '"') if (text[i] === '\\') i++
      let j = i + 1
      while (j < text.length && /\s/.test(text[j])) j++
      if (text[j] === ':') {
        const key = JSON.parse(text.slice(s, i + 1)),
          keys = stack.at(-1)!
        requireIt(
          !keys.has(key) && !['__proto__', 'prototype', 'constructor'].includes(key),
          422,
          'unsafe_key',
        )
        keys.add(key)
      }
    }
  }
  return out
}
export const wait = (n: number) => new Promise<void>((r) => setTimeout(r, n))
export function problem(err: any, reply: any) {
  const own = err instanceof Rejection
  const status = own
    ? err.status
    : err?.statusCode === 413
      ? 413
      : err?.code === '23505'
        ? 409
        : err?.code === '22P02' || err?.statusCode === 400 || err instanceof SyntaxError
          ? 400
          : 503
  if (status === 503 && !own)
    console.error('Service failure', String(err?.code || err?.name || 'unknown').slice(0, 32))
  if (status === 429) reply.header('retry-after', '2')
  return reply.code(status).send({
    code: own ? err.message : status === 409 ? 'conflict' : status === 503 ? 'unavailable' : 'bad_request',
    trace_id: id(),
  })
}
export function quota(cap: number, perSecond: number) {
  const buckets = new Map<string, { value: number; t: number }>()
  const timer = setInterval(() => {
    for (const [k, b] of buckets) if (Date.now() - b.t > 600000) buckets.delete(k)
  }, 60000)
  timer.unref()
  return (key: string, cost = 1) => {
    const now = Date.now(),
      b = buckets.get(key) || { value: cap, t: now }
    b.value = Math.min(cap, b.value + ((now - b.t) * perSecond) / 1000)
    b.t = now
    if (!buckets.has(key) && buckets.size >= 25000) throw new Rejection(429, 'busy')
    buckets.set(key, b)
    requireIt(b.value >= cost, 429, 'rate_limit')
    b.value -= cost
  }
}
