import { existsSync, readFileSync } from 'node:fs'
import { db, tx, spaces, dir } from '../server/core.ts'
import { digest, stable } from '../server/util.ts'
const report: any = {
  recovery: existsSync(dir + '/restore.hold'),
  deliveryPaused: existsSync(dir + '/delivery.paused') || process.env.DISABLE_DELIVERY === '1',
  modelPaused: existsSync(dir + '/model.paused') || process.env.MODEL_MODE === 'off',
  workspaces: [],
}
// Count discrepancies without writing a single event, route, user or credential to stdout.
try {
  for (const space of spaces) {
    const r = await tx(space, async (c) => {
      await c.query('SET TRANSACTION READ ONLY')
      const counts = (
        await c.query(`SELECT
      (SELECT count(*)::int FROM events WHERE NOT erased) AS retained,
      (SELECT count(*)::int FROM events WHERE erased) AS erased,
      (SELECT count(*)::int FROM events WHERE projection IS NOT NULL AND received_at<now()-interval '25 hours') AS overdue,
      (SELECT count(*)::int FROM runs WHERE state IN ('running','ready','retry_wait')) AS pending,
      (SELECT count(*)::int FROM runs WHERE state IN ('dead','failed','unknown')) AS attention,
      (SELECT count(*)::int FROM runs WHERE warned AND NOT dry_run AND created_at>now()-interval '15 minutes') AS warnings_15m,
      (SELECT count(*)::int FROM effects WHERE status <> 'confirmed') AS unconfirmed,
      (SELECT count(*)::int FROM effects WHERE status = 'confirmed') AS confirmed`)
      ).rows[0]
      const effects = (
        await c.query(`SELECT ef.id,ef.digest,e.erased,ef.status
    FROM effects ef JOIN events e ON e.id=ef.event_id WHERE ef.updated_at>now()-interval '23 hours'`)
      ).rows
      let differences = 0
      for (const x of effects) {
        const path = dir + '/sink/' + x.id + '.json'
        const found = existsSync(path)
        if ((x.status === 'confirmed' && !x.erased) !== found) {
          differences++
          continue
        }
        if (found) {
          try {
            if (digest(stable(JSON.parse(readFileSync(path, 'utf8')))) !== x.digest) differences++
          } catch {
            differences++
          }
        }
      }
      return { ...counts, recentSinkDifferences: differences }
    })
    report.workspaces.push(r)
    if (r.overdue || r.recentSinkDifferences || r.unconfirmed || r.attention) process.exitCode = 2
  }
  console.log(JSON.stringify(report, null, 2))
} finally {
  await db.end()
}
