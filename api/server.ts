import type { IncomingMessage, ServerResponse } from 'node:http'

let boot: Promise<any> | undefined

function bootReason(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes('database_url_missing') || message.includes('DATABASE_URL is required'))
    return 'database_url_missing'
  if (/server[/\\]schema\.sql/.test(message) && message.includes('ENOENT')) return 'schema_not_bundled'
  if (message.includes('Cannot find module') && message.includes('sql-bundle')) return 'schema_not_bundled'
  if (/contracts[/\\]/.test(message) && message.includes('ENOENT')) return 'contracts_not_bundled'
  if (message.includes('SyntaxError') || message.includes('Unexpected token')) return 'boot_failed'
  if (
    message.includes('ECONNREFUSED') ||
    message.includes('ENOTFOUND') ||
    message.includes('ETIMEDOUT') ||
    message.includes('timeout expired') ||
    message.includes('remaining connection slots')
  )
    return 'database_connect_failed'
  if (message.includes('password authentication failed') || message.includes('authentication failed'))
    return 'database_auth_failed'
  if (message.includes('unsafe_database_role')) return 'unsafe_database_role'
  if (message.includes('hosted_database_role_missing')) return 'hosted_database_role_missing'
  if (message.includes('Invalid DB password format')) return 'hosted_secrets_invalid'
  if (message.includes('syntax error') || message.includes('unterminated')) return 'schema_sql_invalid'
  if (message.includes('ERR_REQUIRE_ESM')) return 'esm_import_failed'
  if (message.includes('hosted_secrets_invalid')) return 'hosted_secrets_invalid'
  if (/Cannot convert undefined|private\.json|cfg\.spaces/i.test(message)) return 'hosted_secrets_invalid'
  return 'boot_failed'
}

function appPromise() {
  if (!boot) {
    boot = (async () => {
      const { prepareHosted } = await import('./hosted-setup.ts')
      await prepareHosted()
      const { createSwitchyard } = await import('../server/create-app.ts')
      const { app, startBackground } = await createSwitchyard({ listen: false })
      startBackground()
      return app
    })().catch((e) => {
      boot = undefined
      throw e
    })
  }
  return boot
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    const app = await appPromise()
    app.server.emit('request', req, res)
  } catch (e: any) {
    console.error('Switchyard boot failed', e?.stack || e?.message || e)
    if (!res.headersSent) {
      res.statusCode = 503
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ code: 'unavailable', reason: bootReason(e) }))
    }
  }
}