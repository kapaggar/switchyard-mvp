import { createSwitchyard } from './create-app.ts'

process.umask(0o077)

async function start() {
  const runtime = await createSwitchyard({ listen: true })
  let stopped = false
  const shutdown = async () => {
    if (stopped) return
    stopped = true
    await runtime.shutdown()
    process.exit(0)
  }
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void shutdown())
}
start().catch((e) => {
  const hints: Record<string, string> = {
    unsafe_database_role: 'Use the restricted switchyard login, never an owner or RLS bypass role.',
    incomplete_database_schema:
      'Apply the supplied schema with the separate migration login. Check all workspace policies.',
    missing_database_routines: 'Apply all SQL functions from this release before starting the app.',
    '28P01': 'Check the runtime database secret and login.',
    '42501': 'Check application grants after the owner migration.',
    ECONNREFUSED: 'Check that PostgreSQL is reachable.',
    EADDRINUSE: 'Check the local listener assignments.',
  }
  console.error(
    'Startup failed.',
    hints[e.message] ||
      hints[e.code] ||
      'Check the configuration, private state directory and database service.',
  )
  process.exit(1)
})
