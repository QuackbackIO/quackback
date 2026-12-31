import { parentPort, workerData } from 'node:worker_threads'
import type { Message, PageResponse, SiteOptions } from './scope'
import { crawlWebsite } from './crawl'

// No credentials, application state, user-supplied code or dynamic modules
// enter this process. Network operations stay with the parent.
const port = parentPort!
const send = (message: Message) => port.postMessage(message)
try {
  const result = await crawlWebsite(
    workerData as SiteOptions,
    (request) =>
      new Promise<PageResponse>((resolve) => {
        port.once('message', resolve)
        send({ type: 'read', request })
      })
  )
  send({ type: 'done', result })
} catch {
  send({ type: 'failed' })
}
