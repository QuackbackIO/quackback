// A single local structured completion per expected prompt. Never log prompts or model output.
import { createServer } from 'node:http'
import { once } from 'node:events'
import assert from 'node:assert/strict'

export async function chatFixture() {
  let expected = null,
    calls = 0,
    wrong = 0
  const server = createServer(async (req, res) => {
    try {
      const parts = []
      for await (const part of req) parts.push(part)
      assert.equal(req.method, 'POST')
      assert.equal(req.url, '/v1/chat/completions')
      const body = JSON.parse(Buffer.concat(parts).toString('utf8'))
      assert.equal(body.model, 'test-model')
      assert.ok(expected)
      assert.ok(Array.isArray(body.messages))
      assert.ok(body.messages.some((m) => JSON.stringify(m.content).includes(expected.text)))
      const content = JSON.stringify(expected.value)
      expected = null
      calls++
      const meta = {
        id: 'chatcmpl-local',
        created: Math.floor(Date.now() / 1000),
        model: body.model,
      }
      const usage = { prompt_tokens: 8, completion_tokens: 8, total_tokens: 16 }
      if (body.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        const send = (choices, info = {}) =>
          res.write(
            'data: ' +
              JSON.stringify({ ...meta, object: 'chat.completion.chunk', choices, ...info }) +
              '\n\n'
          )
        send([{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }])
        send([{ index: 0, delta: {}, finish_reason: 'stop' }])
        send([], { usage })
        res.end('data: [DONE]\n\n')
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          ...meta,
          object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage,
        })
      )
    } catch {
      wrong++
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'Unexpected fixture request' } }))
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    env: {
      OPENAI_API_KEY: 'synthetic-only',
      OPENAI_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1',
      AI_CHAT_MODEL: 'test-model',
    },
    expect(text, value) {
      assert.equal(expected, null, 'missing prior completion')
      expected = { text, value }
    },
    verify(count) {
      assert.equal(wrong, 0, 'unexpected request to model fixture')
      assert.equal(calls, count, 'number of model completions')
      assert.equal(expected, null, 'missing expected completion')
    },
    async close() {
      await new Promise((resolve) => {
        server.close(resolve)
        server.closeAllConnections()
      })
    },
  }
}
