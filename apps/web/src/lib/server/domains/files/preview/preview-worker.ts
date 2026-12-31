/**
 * The preview worker: one file's parse, run on a worker thread.
 *
 * A caller (`sandbox.ts`) starts one worker per file, hands it the bytes and
 * the task (a preview, or a PDF's whole text), and terminates it on the
 * answer or at the deadline, whichever comes first. A parser call that cannot
 * be interrupted (a page render, a photo decode, a workbook parse) then costs
 * this thread and never the one serving requests, and never runs past the
 * deadline.
 */
import { parentPort } from 'node:worker_threads'
import { deriveFromBytes } from './derive'
import { readPdfText } from './pdf'
import { Deadline } from './result'
import { ownedBuffers, toWire, type WorkerMessage, type WorkerRequest } from './protocol'

const port = parentPort
if (!port) throw new Error('The preview worker runs only on a worker thread')

port.once('message', async (request: WorkerRequest) => {
  let message: WorkerMessage
  let transfer: ArrayBuffer[] = []
  try {
    const deadline = new Deadline(request.deadlineAt - Date.now())
    if (request.task === 'pdf-text') {
      const result = await readPdfText(request.bytes, request.maxChars, deadline)
      message = { type: 'done', ok: true, result }
    } else {
      const result = await deriveFromBytes(
        request.kind,
        request.bytes,
        request.contentType,
        deadline
      )
      message = { type: 'done', ok: true, result }
      transfer = ownedBuffers((result.derived ?? []).map((d) => d.bytes))
    }
  } catch (err) {
    message = { type: 'done', ok: false, error: toWire(err) }
  }
  port.postMessage(message, transfer)
})

port.postMessage({ type: 'ready' } satisfies WorkerMessage)
