import type { IncomingMessage, ServerResponse } from 'node:http'

let boot: Promise<any> | undefined

function appPromise() {
  boot ||= (async () => {
    const { prepareHosted } = await import('../scripts/hosted-setup.ts')
    await prepareHosted()
    const { createSwitchyard } = await import('../server/create-app.ts')
    const { app, startBackground } = await createSwitchyard({ listen: false })
    startBackground()
    return app
  })()
  return boot
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    const app = await appPromise()
    app.server.emit('request', req, res)
  } catch (e: any) {
    console.error('Switchyard boot failed', e?.code || e?.name || e?.message)
    if (!res.headersSent) {
      res.statusCode = 503
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ code: 'unavailable' }))
    }
  }
}