import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Webhook } from 'standardwebhooks'
import { addr, cfg, spaces, intake, mac, origins, ports, seal, env, hosted, hostAllowed, noteHost, requestHost } from './core.ts'
import { requireIt, Rejection, strictJSON, id, digest, quota } from './util.ts'
import { buildValid } from './workflow.ts'
const routeQuota = quota(env.TEST_QUOTAS === '1' ? 250 : 50, 25),
  spaceQuota = quota(200, 100),
  bytesQuota = quota(10 * 1024 ** 2, 10 * 1024 ** 2),
  ipQuota = quota(300, 160)
const allowed = ['POST', 'GET', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']
export const counts = { accepted: 0, duplicate: 0, rejected: 0, unavailable: 0 }
export function safeLab(media: string, body: Buffer, headers: any, url: string) {
  // Only approved synthetic key-value pairs can be displayed. Unknown values are omitted.
  const safeHeaders: any = {},
    safeKeys: string[] = []
  if (media === 'json') safeHeaders['content-type'] = 'application/json'
  if (media === 'text') safeHeaders['content-type'] = 'text/plain'
  if (media === 'form') safeHeaders['content-type'] = 'application/x-www-form-urlencoded'
  if (['application/json', 'text/plain', '*/*'].includes(headers.accept)) safeHeaders.accept = headers.accept
  for (const k of new URL(url, 'http://lab.invalid').searchParams.keys())
    if (['test', 'page', 'mode', 'stage', 'debug', 'format'].includes(k) && !safeKeys.includes(k))
      safeKeys.push(k)
  const info: any = { safe_headers: safeHeaders, safe_query_keys: safeKeys, truncated: body.length > 8192 }
  if (!body.length || body.length > 8192 || !['json', 'text', 'form'].includes(media)) return info
  try {
    const s = new TextDecoder('utf-8', { fatal: true }).decode(body)
    const safe = (v: any) =>
      typeof v === 'boolean' ||
      (typeof v === 'number' && Number.isSafeInteger(v) && Math.abs(v) < 10000) ||
      (typeof v === 'string' &&
        /^(?:hello(?: world)?|ping|pong|test|demo|synthetic|build\.(?:passed|failed)|runner_offline|timeout|other|assertion|integration|unit|package|ok|success|failed|ready|pending|green|red|blue|sample|example|true|false)$/i.test(
          v,
        ))
    if (media === 'text') {
      if (safe(s.trim())) info.projection = s.trim()
      return info
    }
    const obj = media === 'json' ? strictJSON(s) : Object.fromEntries(new URLSearchParams(s))
    if (!obj || Array.isArray(obj) || typeof obj !== 'object') return info
    const entries = Object.entries(obj).filter(
      ([k, v]) =>
        [
          'hello',
          'message',
          'test',
          'kind',
          'stage',
          'signal',
          'event',
          'status',
          'ok',
          'count',
          'color',
          'demo',
          'value',
          'action',
          'attempt',
          'success',
          'type',
        ].includes(k) && safe(v),
    )
    if (entries.length) info.projection = JSON.stringify(Object.fromEntries(entries), null, 2)
    if (entries.length !== Object.keys(obj).length) info.truncated = true
  } catch {}
  return info
}
export async function accept(kind: 'lab' | 'signed', raw: IncomingMessage, res: ServerResponse) {
  let code = 503
  const respond = (status: number, body: any) => {
    code = status
    res.statusCode = status
    res.setHeader('cache-control', 'no-store')
    res.setHeader('x-content-type-options', 'nosniff')
    if (status === 429) res.setHeader('retry-after', '2')
    if (status === 204 || raw.method === 'HEAD') return res.end()
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(body))
  }
  try {
    const url = raw.url || '',
      method = raw.method!,
      headers = raw.headers
    const host = requestHost(headers)
    noteHost(host)
    requireIt(hostAllowed(host, new URL(origins[kind]).host), 404, 'not_found')
    ipQuota(raw.socket.remoteAddress || 'peer')
    requireIt(kind === 'signed' ? method === 'POST' : allowed.includes(method), 405, 'unsupported_method')
    const path = url.split('?')[0],
      prefix = kind === 'signed' ? '/h/' : '/lab/'
    requireIt(
      path.startsWith(prefix) && /^[A-Za-z0-9_-]{32}$/.test(path.slice(prefix.length)),
      404,
      'not_found',
    )
    const hash = digest(path.slice(prefix.length))
    requireIt(
      !headers['content-encoding'] || headers['content-encoding'] === 'identity',
      415,
      'unsupported_encoding',
    )
    requireIt(Number(headers['content-length'] || 0) <= 1048576, 413, 'too_large')
    const signed = kind === 'signed'
    const ep = (
      await intake[kind].query('SELECT * FROM identify_route($1,$2,$3)', [
        hash,
        spaces,
        signed ? 'standard-v1' : 'lab',
      ])
    ).rows[0]
    const ws = ep?.space
    requireIt(ws, 404, 'not_found')
    routeQuota(hash)
    spaceQuota(ws)
    const chunks: Buffer[] = []
    let size = 0
    const limited = () => {
      if (!res.headersSent) {
        respond(408, { code: 'read_timeout' })
        raw.destroy()
      }
    }
    const timer = setTimeout(limited, 5000)
    try {
      for await (const chunk of raw.iterator({ destroyOnReturn: false })) {
        size += chunk.length
        if (size > 1048576) {
          res.setHeader('connection', 'close')
          throw new Rejection(413, 'too_large')
        }
        bytesQuota(ws, chunk.length)
        chunks.push(chunk)
      }
    } finally {
      clearTimeout(timer)
    }
    const bytes = Buffer.concat(chunks)
    const mime = String(headers['content-type'] || '')
      .split(';')[0]
      .trim()
      .toLowerCase()
    const media = !size
      ? 'none'
      : mime === 'application/json' || mime.endsWith('+json')
        ? 'json'
        : mime === 'application/x-www-form-urlencoded'
          ? 'form'
          : mime === 'text/plain'
            ? 'text'
            : 'other'
    let delivery: string | null = null,
      checksum: string | null = null,
      data: any = null
    let outcome = 'captured'
    if (signed) {
      const mid = headers['webhook-id'] as string,
        stamp = headers['webhook-timestamp'] as string,
        sig = headers['webhook-signature'] as string
      requireIt(
        [mid, stamp, sig].every(
          (s) => typeof s === 'string' && s.length > 0 && s.length <= 256 && !s.includes('\n'),
        ) &&
          /^[\w.-]+$/.test(mid) &&
          /^\d{10}$/.test(stamp),
        401,
        'bad_signature',
      )
      for (const k of ['webhook-id', 'webhook-timestamp', 'webhook-signature'])
        requireIt(raw.headersDistinct[k]?.length === 1, 401, 'bad_signature')
      const key = cfg.spaces[ws]?.keys[ep.key_alias]
      requireIt(key, 503, 'key_unavailable')
      try {
        new Webhook(key).verify(
          bytes,
          { 'webhook-id': mid, 'webhook-timestamp': stamp, 'webhook-signature': sig },
          { jsonParse: false },
        )
      } catch {
        throw new Rejection(401, 'bad_signature')
      }
      delivery = mac(ep.id + ':' + mid)
      checksum = mac(bytes)
      if (ep.capture === 'build_v1') {
        requireIt(media === 'json', 415, 'json_required')
        try {
          const b = strictJSON(bytes)
          if (buildValid(b)) data = { projection: b, truncated: false }
          else outcome = 'invalid_input'
        } catch {
          outcome = 'invalid_input'
        }
      }
    }
    const eid = id()
    if (!signed) {
      data = safeLab(media, bytes, headers, url)
      if (!data.projection && size) outcome = 'quarantined'
    }
    const result = (
      await intake[kind].query('SELECT * FROM record_hook($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)', [
        ws,
        hash,
        eid,
        method,
        media,
        size,
        outcome,
        data ? seal(ws, eid, data) : null,
        delivery,
        checksum,
        ep.key_alias,
        ep.capture,
        id(),
      ])
    ).rows[0]
    requireIt(result, 404, 'not_found')
    requireIt(result.status !== 409, 409, 'delivery_conflict')
    counts.accepted++
    if (result.duplicate) counts.duplicate++
    respond(result.status, { receipt_id: result.receipt, accepted: true })
  } catch (e: any) {
    if (res.headersSent) return
    if (e instanceof Rejection) {
      counts.rejected++
      respond(e.status, { code: e.message })
    } else {
      counts.unavailable++
      console.error('Ingestion unavailable', String(e?.code || e?.name || 'error').slice(0, 22))
      respond(503, { code: 'unavailable' })
    }
  }
}
export function receiver(kind: 'lab' | 'signed') {
  const server = createServer(
    { maxHeaderSize: 16384, headersTimeout: 6000, requestTimeout: 8000, connectionsCheckingInterval: 1000 },
    (q, r) => void accept(kind, q, r),
  )
  server.maxHeadersCount = 0
  server.listen(ports[kind], addr)
  return server
}
