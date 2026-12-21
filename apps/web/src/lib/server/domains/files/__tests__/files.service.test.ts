/**
 * Real-DB coverage for the file pipeline's trust boundary: what `storeFile`
 * refuses and records, and how `resolveAttachments` turns a sender's
 * attachment list into what a message stores.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { conversationMessages, conversations, eq, files, principal } from '@/lib/server/db'
import type { PrincipalId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const uploaded: Array<{ key: string; type: string; size: number }> = []
vi.mock('@/lib/server/storage/s3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/storage/s3')>()),
  uploadObject: vi.fn(async (key: string, body: Uint8Array, type: string) => {
    uploaded.push({ key, type, size: body.byteLength })
    return `/api/storage/${key}?read=sig`
  }),
  getPublicUrlOrNull: (key: string | null | undefined) =>
    key ? `/api/storage/${key}?read=fresh` : null,
}))

vi.mock('@/lib/server/storage/trusted-url', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/storage/trusted-url')>()),
  isTrustedAttachmentUrl: (url: string) =>
    typeof url === 'string' &&
    (url.startsWith('/api/storage/') || url.startsWith('http://localhost:3000/api/storage/')),
}))

const enqueued: Array<{ queue: string; payload: unknown; dedupeKey?: string }> = []
vi.mock('@/lib/server/jobs/job-queue', () => ({
  enqueueJob: vi.fn(async (input: { queue: string; payload: unknown; dedupeKey?: string }) => {
    enqueued.push(input)
    return { inserted: true, jobId: 'job_x' }
  }),
}))

import {
  storeFile,
  resolveAttachments,
  linkFilesToMessage,
  recordFileOpen,
  cleanFileName,
  FileRejectedError,
} from '../files.service'
import { ValidationError } from '@/lib/shared/errors'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: files.id }).from(files).limit(0)
  },
})

const pdf = () => new TextEncoder().encode('%PDF-1.7\n' + 'x'.repeat(200))
const exe = () => new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 4])

async function newPrincipal(): Promise<PrincipalId> {
  const [p] = await testDb
    .insert(principal)
    .values({ role: 'user', type: 'anonymous', createdAt: new Date() })
    .returning()
  return p!.id
}

describe('cleanFileName', () => {
  it('keeps only the base name, without control characters', () => {
    expect(cleanFileName('C:\\Users\\a\\report.pdf')).toBe('report.pdf')
    expect(cleanFileName('../../etc/passwd')).toBe('passwd')
    expect(cleanFileName('a\u0000b\u001f.txt')).toBe('ab.txt')
  })
  it('drops bidirectional and invisible characters, so the name shows what it is', () => {
    // Shown right to left after the override, this reads "Invoicemcod.docx".
    expect(cleanFileName('Invoice‮xcod.docm')).toBe('Invoicexcod.docm')
    const invisible = [
      ...['‪', '‫', '‬', '‭', '‮'],
      ...['⁦', '⁧', '⁨', '⁩'],
      ...['‎', '‏', '؜'],
      ...['​', '‌', '‍', '⁠', '﻿'],
      ...['\u0085', '\u009f', '­', ' ', ' '],
    ]
    for (const ch of invisible) {
      expect(cleanFileName(`re${ch}port.pdf`), `U+${ch.codePointAt(0)!.toString(16)}`).toBe(
        'report.pdf'
      )
    }
    expect(cleanFileName('‮​')).toBe('file')
    // Letters of right-to-left scripts stay.
    expect(cleanFileName('דוח.pdf')).toBe('דוח.pdf')
  })
  it('falls back to a placeholder and caps length, keeping the extension', () => {
    expect(cleanFileName('')).toBe('file')
    expect(cleanFileName('..')).toBe('file')
    const long = cleanFileName('x'.repeat(400) + '.xlsx')
    expect(long.length).toBe(255)
    expect(long.endsWith('.xlsx')).toBe(true)
  })
})

describe.skipIf(!fixture.available)('files service (real DB, rolled back)', () => {
  beforeEach(async () => {
    await fixture.begin()
    uploaded.length = 0
    enqueued.length = 0
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  describe('storeFile', () => {
    it('stores the sniffed type, not the declared one, and queues a preview', async () => {
      const row = await storeFile({
        bytes: pdf(),
        name: 'invoice.png',
        declaredType: 'image/png',
        source: 'visitor',
      })
      expect(row).toMatchObject({
        contentType: 'application/pdf',
        family: 'pdf',
        declaredType: 'image/png',
        source: 'visitor',
        size: pdf().byteLength,
      })
      expect(row.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(uploaded).toEqual([{ key: row.storageKey, type: 'application/pdf', size: row.size }])
      expect(row.storageKey.startsWith('files/')).toBe(true)
      expect(enqueued).toEqual([
        expect.objectContaining({
          queue: 'file-preview',
          dedupeKey: row.id,
          payload: { fileId: row.id },
        }),
      ])
    })

    const text = (body = 'hello') => new TextEncoder().encode(body)

    it.each(['visitor', 'portal', 'email'] as const)(
      'refuses a customer (%s) executables, scripts, shortcuts and packages',
      async (source) => {
        await expect(
          storeFile({ bytes: exe(), name: 'invoice.pdf', source })
        ).rejects.toMatchObject({ reason: 'blocked' })
        for (const name of [
          'helper.js',
          'invoice.hta',
          'run.ps1',
          'report.lnk',
          'site.url',
          'share.scf',
          'app.msix',
          'tool.desktop',
          'manual.chm',
          'a.vbs::$DATA',
          'invoice.hta. ',
          '.lnk',
        ]) {
          await expect(storeFile({ bytes: text(), name, source }), name).rejects.toBeInstanceOf(
            FileRejectedError
          )
        }
        expect(uploaded).toHaveLength(0)
        expect(await testDb.select().from(files)).toHaveLength(0)
      }
    )

    it('takes what customers ordinarily send', async () => {
      for (const name of [
        'page.html',
        'drawing.svg',
        'server.log',
        'export.csv',
        'notes.txt',
        'script.py',
        'Screenshot 2026-12-11 10:30:00.txt',
      ]) {
        const row = await storeFile({ bytes: text('<svg></svg>'), name, source: 'portal' })
        expect(row.name).toBe(name)
      }
      const row = await storeFile({ bytes: pdf(), name: 'invoice.pdf', source: 'visitor' })
      expect(row.family).toBe('pdf')
    })

    it.each(['agent', 'api'] as const)(
      'lets a team member or an API key (%s) send an executable',
      async (source) => {
        const row = await storeFile({ bytes: exe(), name: 'tool.exe', source })
        expect(row.family).toBe('other')
        const script = await storeFile({ bytes: text(), name: 'deploy.ps1', source })
        expect(script.name).toBe('deploy.ps1')
      }
    )

    it('caps size by the sniffed family', async () => {
      const big = new Uint8Array(25 * 1024 * 1024 + 1)
      big.set(new TextEncoder().encode('%PDF-1.7'))
      await expect(
        storeFile({ bytes: big, name: 'big.pdf', source: 'agent' })
      ).rejects.toMatchObject({ reason: 'too_large' })
      // The same size is fine for video.
      const video = new Uint8Array(25 * 1024 * 1024 + 1)
      video.set([0, 0, 0, 24, ...new TextEncoder().encode('ftypisom')])
      const row = await storeFile({
        bytes: video,
        name: 'rec.mp4',
        source: 'agent',
      })
      expect(row.family).toBe('video')
    })

    it('refuses an empty file', async () => {
      await expect(
        storeFile({
          bytes: new Uint8Array(0),
          name: 'a.txt',
          source: 'agent',
        })
      ).rejects.toMatchObject({ reason: 'empty' })
    })
  })

  describe('resolveAttachments', () => {
    it('rebuilds a file attachment from its row, ignoring what the request claimed', async () => {
      const owner = await newPrincipal()
      const row = await storeFile({
        bytes: pdf(),
        name: 'a.pdf',
        source: 'visitor',
        uploadedById: owner,
      })
      const [att] = await resolveAttachments(
        [
          {
            fileId: row.id,
            url: 'https://evil.example/x',
            name: 'b.exe',
            contentType: 'text/html',
            size: 1,
          },
        ],
        { principalId: owner, canAttachAnyFile: false }
      )
      expect(att).toEqual({
        url: `/api/storage/${row.storageKey}?read=fresh`,
        name: 'a.pdf',
        contentType: 'application/pdf',
        size: row.size,
        fileId: row.id,
        family: 'pdf',
      })
    })

    it("refuses a visitor attaching someone else's file, but lets a team member", async () => {
      const owner = await newPrincipal()
      const other = await newPrincipal()
      const row = await storeFile({
        bytes: pdf(),
        name: 'a.pdf',
        source: 'visitor',
        uploadedById: owner,
      })
      const ref = [{ fileId: row.id, url: '', name: '', contentType: '', size: 0 }]
      await expect(
        resolveAttachments(ref, { principalId: other, canAttachAnyFile: false })
      ).rejects.toThrow('Invalid attachment')
      await expect(
        resolveAttachments(ref, { principalId: null, canAttachAnyFile: false })
      ).rejects.toThrow('Invalid attachment')
      await expect(
        resolveAttachments(ref, { principalId: other, canAttachAnyFile: true })
      ).resolves.toHaveLength(1)
    })

    it('says a swept file is no longer available, with a code the client can map', async () => {
      const owner = await newPrincipal()
      const row = await storeFile({
        bytes: pdf(),
        name: 'a.pdf',
        source: 'visitor',
        uploadedById: owner,
      })
      await testDb.update(files).set({ deletedAt: new Date() }).where(eq(files.id, row.id))
      const ref = [{ fileId: row.id, url: '', name: '', contentType: '', size: 0 }]
      const err = await resolveAttachments(ref, { principalId: owner, canAttachAnyFile: false })
        .then(() => null)
        .catch((e: unknown) => e)
      expect(err).toBeInstanceOf(ValidationError)
      expect(err).toMatchObject({
        code: 'FILE_EXPIRED',
        message: 'This file is no longer available. Attach it again.',
      })
      // Someone else's swept file says no more than any other file of theirs.
      const stranger = await newPrincipal()
      await expect(
        resolveAttachments(ref, { principalId: stranger, canAttachAnyFile: false })
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', message: 'Invalid attachment' })
    })

    it('refuses an unknown file id', async () => {
      const unknown = [
        { fileId: 'file_01h455vb4pex5vsknk084sn02q', url: '', name: '', contentType: '', size: 0 },
      ]
      await expect(resolveAttachments(unknown, { canAttachAnyFile: true })).rejects.toThrow(
        'Invalid attachment'
      )
    })

    it('keeps the legacy rules for attachments without a file id', async () => {
      const ok = {
        url: '/api/storage/chat-images/a.png?read=x',
        name: 'a.png',
        contentType: 'image/png',
        size: 10,
      }
      await expect(resolveAttachments([ok], { canAttachAnyFile: false })).resolves.toEqual([ok])
      await expect(
        resolveAttachments([{ ...ok, url: 'https://evil.example/a.png' }], {
          canAttachAnyFile: false,
        })
      ).rejects.toThrow('Invalid attachment')
      await expect(
        resolveAttachments([{ ...ok, size: 26 * 1024 * 1024 }], { canAttachAnyFile: false })
      ).rejects.toThrow('Attachment too large')
    })

    it('refuses a legacy attachment that names a pipeline file: those come by id', async () => {
      const owner = await newPrincipal()
      const row = await storeFile({
        bytes: pdf(),
        name: 'a.pdf',
        source: 'visitor',
        uploadedById: owner,
      })
      const urls = [
        `/api/storage/${row.storageKey}?read=x&exp=1`,
        `/api/storage/${row.storageKey}`,
        `/api/storage/${encodeURIComponent(row.storageKey)}`,
        `http://localhost:3000/api/storage/${row.storageKey}`,
      ]
      for (const url of urls) {
        const legacy = { url, name: 'a.pdf', contentType: 'application/pdf', size: 10 }
        await expect(resolveAttachments([legacy], { canAttachAnyFile: true }), url).rejects.toThrow(
          'Invalid attachment'
        )
      }
    })

    it('keeps accepting legacy attachments under every other prefix', async () => {
      for (const url of [
        '/api/storage/contracts/2026/10/a.pdf?read=x',
        '/api/storage/filesystem/a.pdf',
        '/api/storage/chat-images/files/a.png',
      ]) {
        const legacy = { url, name: 'a.pdf', contentType: 'application/pdf', size: 10 }
        await expect(
          resolveAttachments([legacy], { canAttachAnyFile: false }),
          url
        ).resolves.toEqual([
          url.includes('.png')
            ? { ...legacy, name: 'a.pdf.png', contentType: 'image/png' }
            : legacy,
        ])
      }
    })

    it('gives a legacy attachment a name that ends in the stored extension', async () => {
      const id = '3f2b8c1e-1a2b-4c3d-9e8f-0123456789ab'
      const media = {
        url: `/api/storage/widget-media/2026/10/${id}-shot.png`,
        name: 'Invoice.hta',
        contentType: 'application/hta',
        size: 10,
      }
      for (const canAttachAnyFile of [false, true]) {
        const [att] = await resolveAttachments([media], { canAttachAnyFile })
        expect(att!.name).toBe('Invoice.hta.png')
        expect(att!.contentType).toBe('image/png')
      }
      const [spaced] = await resolveAttachments([{ ...media, name: 'Invoice. hta' }], {
        canAttachAnyFile: false,
      })
      expect(spaced!.name).toBe('Invoice.hta.png')
      const [bare] = await resolveAttachments(
        [{ ...media, url: `/api/storage/widget-media/2026/10/${id}-shot`, name: 'Invoice.hta' }],
        { canAttachAnyFile: false }
      )
      expect(bare!.name).toBe('shot')
    })

    it('refuses a customer a legacy attachment stored under a blocked extension', async () => {
      const stored = {
        url: '/api/storage/widget-images/2026/10/3f2b8c1e-1a2b-4c3d-9e8f-0123456789ab-invoice.hta',
        name: 'invoice.hta',
        contentType: 'image/png',
        size: 10,
      }
      await expect(resolveAttachments([stored], { canAttachAnyFile: false })).rejects.toThrow(
        'Invalid attachment'
      )
      // A team member forwarding one already stored is not refused.
      const [att] = await resolveAttachments([stored], { canAttachAnyFile: true })
      expect(att!.name).toBe('invoice.hta')
    })

    it('drops bidirectional and invisible characters from a legacy attachment name', async () => {
      const spoofed = {
        url: '/api/storage/chat-images/a.png?read=x',
        name: 'Invoice‮xcod​.docm',
        contentType: 'image/png',
        size: 10,
      }
      const [att] = await resolveAttachments([spoofed], { canAttachAnyFile: false })
      expect(att!.name).toBe('Invoicexcod.docm.png')
    })

    it('refuses a malformed file id without querying for it', async () => {
      const ref = [{ fileId: "x' OR 1=1", url: '', name: '', contentType: '', size: 0 }]
      await expect(resolveAttachments(ref, { canAttachAnyFile: true })).rejects.toThrow(
        'Invalid attachment'
      )
    })

    it('caps the number of attachments', async () => {
      const ok = {
        url: '/api/storage/chat-images/a.png',
        name: 'a.png',
        contentType: 'image/png',
        size: 1,
      }
      await expect(
        resolveAttachments(Array(11).fill(ok), { canAttachAnyFile: true })
      ).rejects.toThrow('Too many attachments')
    })
  })

  describe('recordFileOpen', () => {
    it('counts each open', async () => {
      const row = await storeFile({
        bytes: pdf(),
        name: 'a.pdf',
        source: 'agent',
      })
      await recordFileOpen(row.id)
      await recordFileOpen(row.id)
      const [after] = await testDb.select().from(files).where(eq(files.id, row.id))
      expect(after!.openCount).toBe(2)
    })
  })

  describe('linkFilesToMessage', () => {
    it('records the first message a file was sent on and keeps it', async () => {
      const visitor = await newPrincipal()
      const [conversation] = await testDb
        .insert(conversations)
        .values({ visitorPrincipalId: visitor, channel: 'messenger' })
        .returning()
      const insertMessage = async () =>
        (
          await testDb
            .insert(conversationMessages)
            .values({
              conversationId: conversation!.id,
              principalId: visitor,
              senderType: 'visitor',
              content: 'hi',
            })
            .returning()
        )[0]!
      const first = await insertMessage()
      const second = await insertMessage()
      const row = await storeFile({
        bytes: pdf(),
        name: 'a.pdf',
        source: 'agent',
      })
      const atts = await resolveAttachments(
        [{ fileId: row.id, url: '', name: '', contentType: '', size: 0 }],
        {
          canAttachAnyFile: true,
        }
      )

      await linkFilesToMessage(testDb, atts, first.id)
      await linkFilesToMessage(testDb, atts, second.id)

      const [after] = await testDb.select().from(files).where(eq(files.id, row.id))
      expect(after!.messageId).toBe(first.id)
      expect(after!.attachedAt).toBeInstanceOf(Date)
    })

    it('refuses to link a file swept after the send read it', async () => {
      const visitor = await newPrincipal()
      const [conversation] = await testDb
        .insert(conversations)
        .values({ visitorPrincipalId: visitor, channel: 'messenger' })
        .returning()
      const [message] = await testDb
        .insert(conversationMessages)
        .values({
          conversationId: conversation!.id,
          principalId: visitor,
          senderType: 'visitor',
          content: 'hi',
        })
        .returning()
      const row = await storeFile({
        bytes: pdf(),
        name: 'a.pdf',
        source: 'agent',
      })
      const atts = await resolveAttachments(
        [{ fileId: row.id, url: '', name: '', contentType: '', size: 0 }],
        { canAttachAnyFile: true }
      )
      // The retention sweep claims it between the read and the link.
      await testDb.update(files).set({ deletedAt: new Date() }).where(eq(files.id, row.id))

      await expect(linkFilesToMessage(testDb, atts, message!.id)).rejects.toMatchObject({
        code: 'FILE_EXPIRED',
      })
      const [after] = await testDb.select().from(files).where(eq(files.id, row.id))
      expect(after!.attachedAt).toBeNull()
    })

    it('carries a preview the job wrote after the send read the file onto the message', async () => {
      const visitor = await newPrincipal()
      const [conversation] = await testDb
        .insert(conversations)
        .values({ visitorPrincipalId: visitor, channel: 'messenger' })
        .returning()
      const row = await storeFile({
        bytes: pdf(),
        name: 'a.pdf',
        source: 'agent',
      })
      // The send reads the row before the preview exists...
      const atts = await resolveAttachments(
        [{ fileId: row.id, url: '', name: '', contentType: '', size: 0 }],
        { canAttachAnyFile: true }
      )
      expect(atts[0]!.preview).toBeUndefined()
      // ...the job finishes while the file has no message to patch...
      await testDb
        .update(files)
        .set({ previewStatus: 'ready', meta: { pages: 3 } })
        .where(eq(files.id, row.id))
      // ...and the send then writes its message and links the file.
      const [message] = await testDb
        .insert(conversationMessages)
        .values({
          conversationId: conversation!.id,
          principalId: visitor,
          senderType: 'agent',
          content: '',
          attachments: atts,
        })
        .returning()
      await linkFilesToMessage(testDb, atts, message!.id)

      const [after] = await testDb
        .select()
        .from(conversationMessages)
        .where(eq(conversationMessages.id, message!.id))
      expect(after!.attachments![0]).toMatchObject({ fileId: row.id, preview: { pages: 3 } })
    })
  })
})
