import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs'
import { createServer } from 'node:http'
import { loopback, ports, dir, cfg, env } from './core.ts'
import { digest, requireIt, stable, strictJSON, token } from './util.ts'
import { noticeValid } from './workflow.ts'
export const sinkDir = dir + '/sink'
export const forbidden = () => env.DISABLE_DELIVERY === '1' || existsSync(dir + '/delivery.paused')
export function sinkServer() {
  mkdirSync(sinkDir, { recursive: true, mode: 0o700 })
  const server = createServer({ requestTimeout: 5000, maxHeaderSize: 4096 }, async (q, r) => {
    try {
      const k = q.headers['idempotency-key']
      requireIt(
        !forbidden() &&
          q.url === '/v1/build-notices' &&
          q.method === 'POST' &&
          q.headers.authorization === 'Bearer ' + cfg.relayKey,
      )
      requireIt(typeof k === 'string' && /^[0-9a-f]{64}$/.test(k))
      const chunks: Buffer[] = []
      let n = 0
      for await (const chunk of q) {
        n += chunk.length
        requireIt(n <= 512)
        chunks.push(chunk)
      }
      const notice = strictJSON(Buffer.concat(chunks))
      requireIt(noticeValid(notice) && !forbidden() && !existsSync(dir + '/erasure/effect-' + k))
      const body = stable(notice),
        path = sinkDir + '/' + k + '.json'
      if (existsSync(path)) {
        r.statusCode = readFileSync(path, 'utf8') === body ? 200 : 409
        r.end()
        return
      }
      const tmp = path + '.' + token(6)
      writeFileSync(tmp, body, { flag: 'wx', mode: 0o600, flush: true })
      renameSync(tmp, path)
      if (env.TEST_LOST_ACK === '1') {
        q.socket.destroy()
        return
      }
      r.statusCode = 201
      r.end()
    } catch {
      r.statusCode = 403
      r.end()
    }
  })
  server.listen(ports.sink, loopback)
  return server
}
export async function deliver(key: string, notice: unknown) {
  if (!noticeValid(notice) || forbidden()) return 'blocked'
  try {
    const response = await fetch('http://127.0.0.1:' + ports.sink + '/v1/build-notices', {
      method: 'POST',
      body: stable(notice),
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: {
        'content-type': 'application/json',
        'idempotency-key': key,
        authorization: 'Bearer ' + cfg.relayKey,
      },
    })
    await response.body?.cancel()
    return response.ok
      ? 'confirmed'
      : response.status === 429 || response.status >= 500
        ? 'retry'
        : 'rejected'
  } catch {
    return 'retry'
  } // Only this fixed sink is supported. It deduplicates the stable key.
}
