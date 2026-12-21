import type { IncomingMessage, ServerResponse } from 'node:http'
import { prepareHosted } from '../scripts/hosted-setup.ts'
import { createSwitchyard } from '../server/create-app.ts'

let boot: Promise<any> | undefined

function appPromise() {
  boot ||= (async () => {
    await prepareHosted()
    const { app, startBackground } = await createSwitchyard({ listen: false })
    startBackground()
    return app
  })()
  return boot
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const app = await appPromise()
  app.server.emit('request', req, res)
}