import { writeFileSync, readdirSync, mkdirSync, existsSync, unlinkSync, statSync } from 'node:fs'
import { dir, tx, spaces, audit, feed, one } from './core.ts'
import { sinkDir } from './sink.ts'
import { id, isId } from './util.ts'
const tombs = dir + '/erasure'
function remove(path: string) {
  try {
    unlinkSync(path)
  } catch (e: any) {
    if (e.code !== 'ENOENT') throw e
  }
}
async function clear(c: any, event: string, ep: string) {
  await c.query(
    "UPDATE events SET erased=true,projection=NULL,label=NULL,workflow_state='none' WHERE id=$1",
    [event],
  )
  await c.query(
    "UPDATE runs SET state='cancelled',inference=NULL,trace='[]',generation=generation+1 WHERE event_id=$1",
    [event],
  )
  for (const e of (await c.query('SELECT id FROM effects WHERE event_id=$1', [event])).rows) {
    writeFileSync(tombs + '/effect-' + e.id, '', { mode: 0o600, flush: true })
    remove(sinkDir + '/' + e.id + '.json')
  }
  await feed(c, ep, event, 'erased')
}
export async function erase(c: any, u: any, event: string) {
  const row = await one(c, 'SELECT endpoint_id FROM events WHERE id=$1', [event])
  await one(c, 'SELECT id FROM endpoints WHERE id=$1 FOR UPDATE', [row.endpoint_id])
  const job_id = id()
  mkdirSync(tombs, { recursive: true, mode: 0o700 })
  writeFileSync(tombs + '/' + event, u.ws, { mode: 0o600, flush: true })
  await clear(c, event, row.endpoint_id)
  await c.query('INSERT INTO purges VALUES($1,$2,$3,now())', [u.ws, job_id, event])
  await audit(c, u, 'erased', event)
  return { job_id }
}
export async function maintenance(restore = false) {
  for (const ws of spaces)
    await tx(ws, async (c) => {
      if (restore && existsSync(tombs))
        for (const event of readdirSync(tombs).filter(isId)) {
          const row = (await c.query('SELECT endpoint_id FROM events WHERE id=$1 AND NOT erased', [event]))
            .rows[0]
          if (row) await clear(c, event, row.endpoint_id)
        }
      await c.query('DELETE FROM app_sessions WHERE expires_at<=now()')
      await c.query("DELETE FROM feed WHERE created_at<=now()-interval '1 hour'")
      await c.query("DELETE FROM commands WHERE created_at<=now()-interval '24 hours'")
      await c.query("DELETE FROM purges WHERE created_at<=now()-interval '7 days'")
      await c.query(
        "UPDATE events SET projection=NULL,label=NULL WHERE (projection IS NOT NULL OR label IS NOT NULL) AND received_at<=now()-interval '24 hours'",
      )
      await c.query(
        "UPDATE runs SET inference=NULL WHERE inference IS NOT NULL AND created_at<=now()-interval '24 hours'",
      )
      await c.query(
        "UPDATE runs SET state='expired',generation=generation+1 WHERE state IN ('ready','running','retry_wait') AND created_at<=now()-interval '1 hour'",
      )
      await c.query("DELETE FROM events WHERE received_at<=now()-interval '7 days'")
    })
  for (const [folder, max] of [
    [sinkDir, 86400000],
    [tombs, 30 * 86400000],
  ] as const)
    if (existsSync(folder))
      for (const f of readdirSync(folder)) {
        const path = folder + '/' + f
        if (Date.now() - statSync(path).mtimeMs > max) remove(path)
      }
}
