// A loopback-only object store. The genuine export job writes via the S3 client.
// Only archive, media and generated test PDFs in a fixture workspace are accepted.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomBytes, createHash } from 'node:crypto'

export async function archiveStore() {
  const objects = new Map()
  const types = new Map()
  const allowed =
    /^\/qa-local\/w\/workspace_[a-z0-9]{26}\/(?:(?:files|assistant-documents)\/\d{4}\/\d{2}\/[0-9a-f-]{36}-(?:guide|handbook|replacement)\.pdf|exports\/export_run_[a-z0-9]{26}\.zip|(?:logos|favicons|header-logos|fonts|widget-hero|assistant-avatars|help-center|changelog-images|post-images|avatars\/user_[a-z0-9]{26})\/\d{4}\/\d{2}\/[0-9a-f-]{36}-asset\.[a-z0-9]{2,5})$/
  const token = randomBytes(10).toString('hex')
  let damaged = false,
    denyUpload = false
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname
    if (!req.headers.authorization?.includes(token) || !allowed.test(path)) {
      res.writeHead(403).end()
      return
    }
    if (req.method === 'PUT') {
      if (denyUpload) {
        res.writeHead(403).end()
        return
      }
      const chunks = []
      let length = 0
      for await (const bytes of req) {
        length += bytes.length
        if (length > 64 * 1024 * 1024) {
          res.writeHead(413).end()
          return
        }
        chunks.push(bytes)
      }
      const data = Buffer.concat(chunks)
      objects.set(path, data)
      types.set(path, req.headers['content-type'])
      res.writeHead(200, { ETag: '"' + createHash('md5').update(data).digest('hex') + '"' }).end()
      return
    }
    if (req.method === 'DELETE') {
      objects.delete(path)
      types.delete(path)
      res.writeHead(204).end()
      return
    }
    const body = objects.get(path)
    if (!body) {
      res.writeHead(404).end()
      return
    }
    if (req.method === 'HEAD' || req.method === 'GET') {
      res.writeHead(200, {
        'Content-Length': String(body.length),
        'Content-Type': types.get(path) ?? 'application/zip',
      })
      const bytes = Buffer.from(body)
      if (damaged) bytes[Math.floor(body.length / 2)] ^= 1
      res.end(req.method === 'HEAD' ? undefined : bytes)
      return
    }
    res.writeHead(405).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    env: {
      S3_BUCKET: 'qa-local',
      S3_REGION: 'us-east-1',
      S3_ENDPOINT: 'http://127.0.0.1:' + server.address().port,
      S3_ACCESS_KEY_ID: token,
      S3_SECRET_ACCESS_KEY: randomBytes(30).toString('hex'),
      S3_FORCE_PATH_STYLE: 'true',
      S3_PROXY: 'true',
    },
    damage(value) {
      damaged = value
    },
    denyUpload(value) {
      denyUpload = value
    },
    stored(key) {
      return [...objects].find(([path]) => path.endsWith('/' + key))?.[1]
    },
    async close() {
      server.closeAllConnections()
      await new Promise((done) => server.close(done))
      types.clear()
      objects.clear()
    },
  }
}
