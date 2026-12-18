// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'

const PDF = 'application/pdf'
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

function doc(over: Record<string, unknown>) {
  return {
    id: 'assistant_document_1',
    title: 'Admin guide v4.2',
    fileName: 'admin-guide-v4.2.pdf',
    mimeType: PDF,
    status: 'ready',
    failureReason: null,
    byteSize: 3.1 * 1024 * 1024,
    pageCount: 86,
    availability: { agent: true, copilot: true },
    replacementFileName: null,
    replacementFailure: null,
    createdAt: new Date('2026-11-28T10:00:00Z'),
    updatedAt: new Date('2026-11-28T10:00:00Z'),
    uploadedBy: { id: 'principal_1', name: 'Demo User' },
    ...over,
  }
}

const state = vi.hoisted(() => ({
  docs: [] as unknown[],
  held: new Set<string>(),
}))
const listDocuments = vi.fn(async () => state.docs)
const deleteDocument = vi.fn()
const renameDocument = vi.fn()
const setAvailability = vi.fn()
const dismissReplacement = vi.fn()
const upload = vi.fn()

vi.mock('@/lib/client/hooks/use-permission', () => ({
  usePermission: (key: string) => state.held.has(key),
}))
vi.mock('@/lib/server/functions/assistant-documents', () => ({
  listAssistantDocumentsFn: () => listDocuments(),
  deleteAssistantDocumentFn: (input: unknown) => deleteDocument(input),
  renameAssistantDocumentFn: (input: unknown) => renameDocument(input),
  setAssistantDocumentAvailabilityFn: (input: unknown) => setAvailability(input),
  dismissAssistantDocumentReplacementFn: (input: unknown) => dismissReplacement(input),
}))
vi.mock('@/lib/server/functions/assistant-snippets', () => ({ listSnippetsFn: vi.fn() }))
vi.mock('@/lib/server/functions/assistant-web-sources', () => ({ listWebsitesFn: vi.fn() }))
vi.mock('../document-upload', () => ({
  uploadKnowledgeDocument: (input: unknown) => upload(input),
}))

import { DocumentsView } from '../documents-view'
import { useTrainingSectionHead } from '../../training-sections'

function DocumentsViewInPage() {
  return <DocumentsView head={useTrainingSectionHead('documents')} />
}
import {
  assistantKnowledgeQueries,
  DOCUMENTS_POLL_MS,
} from '@/lib/client/queries/assistant-knowledge'

const BOTH = ['ai.customer.manage', 'ai.teammate.manage']

function renderView() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <IntlProvider locale="en">
        <DocumentsViewInPage />
      </IntlProvider>
    </QueryClientProvider>
  )
  return { ...utils, queryClient }
}

function pick(input: HTMLElement, files: File[]) {
  fireEvent.change(input, { target: { files } })
}

beforeEach(() => {
  state.held = new Set(BOTH)
  state.docs = []
})
afterEach(() => {
  cleanup()
  listDocuments.mockClear()
  deleteDocument.mockReset()
  renameDocument.mockReset()
  setAvailability.mockReset()
  dismissReplacement.mockReset()
  upload.mockReset()
})

describe('DocumentsView list', () => {
  it('shows each document with its type, and a chip only when it is limited', async () => {
    state.docs = [
      doc({ id: 'd1', title: 'Returns and refunds policy' }),
      doc({
        id: 'd2',
        title: 'Security whitepaper',
        availability: { agent: false, copilot: true },
      }),
      doc({ id: 'd3', title: 'Onboarding checklist', mimeType: DOCX }),
    ]
    renderView()
    await screen.findByText('Returns and refunds policy')
    const rows = [...document.querySelectorAll<HTMLElement>('[data-slot="knowledge-row"]')]
    expect(rows).toHaveLength(3)
    expect(within(rows[0]).getByText('PDF')).toBeTruthy()
    expect(within(rows[0]).queryByText(/only/)).toBeNull()
    expect(within(rows[1]).getByText('Copilot only')).toBeTruthy()
    expect(within(rows[2]).getByText('Word')).toBeTruthy()
  })

  it('says Reading while a file is read, and a failure in plain words with Remove', async () => {
    state.docs = [
      doc({ id: 'd1', title: 'Warranty terms', status: 'processing' }),
      doc({
        id: 'd2',
        title: 'Signed contract scan',
        fileName: 'Signed contract scan.pdf',
        status: 'failed',
        failureReason: 'no_text',
      }),
    ]
    deleteDocument.mockResolvedValue({ ok: true })
    renderView()
    expect(await screen.findByText('Reading')).toBeTruthy()
    expect(screen.getByText('No text to read')).toBeTruthy()
    expect(screen.getByText('Signed contract scan.pdf')).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(deleteDocument).toHaveBeenCalledWith({ data: { id: 'd2' } }))
  })

  it('a failed replacement keeps the document working, says why, and Dismiss clears it', async () => {
    state.docs = [
      doc({
        id: 'd1',
        title: 'Warranty terms',
        availability: { agent: false, copilot: true },
        replacementFailure: 'password_protected',
      }),
    ]
    dismissReplacement.mockResolvedValue({ ok: true })
    renderView()
    expect(await screen.findByText('Replacement failed: Password-protected PDF')).toBeTruthy()
    // Still the working document: its title and type, not the failed file's name.
    const row = document.querySelector<HTMLElement>('[data-slot="knowledge-row"]')!
    expect(within(row).getByText('Warranty terms')).toBeTruthy()
    expect(within(row).getByText('PDF')).toBeTruthy()
    expect(within(row).queryByRole('button', { name: 'Remove' })).toBeNull()

    listDocuments.mockClear()
    await userEvent.click(within(row).getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(dismissReplacement).toHaveBeenCalledWith({ data: { id: 'd1' } }))
    await waitFor(() => expect(listDocuments).toHaveBeenCalled())
  })

  it('a replacement failure offers no Dismiss to someone who cannot change the document', async () => {
    state.held = new Set(['ai.teammate.manage'])
    state.docs = [doc({ id: 'd1', title: 'Agent FAQ', replacementFailure: 'no_text' })]
    renderView()
    expect(await screen.findByText('Replacement failed: No text to read')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull()
  })

  it('says Reading while a replacement file is read', async () => {
    state.docs = [
      doc({ id: 'd1', title: 'Warranty terms', replacementFileName: 'warranty-2027.pdf' }),
    ]
    renderView()
    expect(await screen.findByText('Reading')).toBeTruthy()
    expect(screen.getByText('Warranty terms')).toBeTruthy()
  })

  it('rereads the list while any document is still being read, and stops after', () => {
    const options = assistantKnowledgeQueries.documents()
    const interval = options.refetchInterval as (query: { state: { data: unknown } }) => unknown
    expect(interval({ state: { data: [doc({ status: 'processing' })] } })).toBe(DOCUMENTS_POLL_MS)
    expect(interval({ state: { data: [doc({ replacementFileName: 'next.pdf' })] } })).toBe(
      DOCUMENTS_POLL_MS
    )
    expect(interval({ state: { data: [doc({ replacementFailure: 'no_text' })] } })).toBe(false)
    expect(
      interval({ state: { data: [doc({ status: 'ready' }), doc({ status: 'failed' })] } })
    ).toBe(false)
  })

  it('filters by the search box', async () => {
    state.docs = [doc({ id: 'd1', title: 'Pricing FAQ' }), doc({ id: 'd2', title: 'Admin guide' })]
    renderView()
    await screen.findByText('Pricing FAQ')
    await userEvent.type(screen.getByLabelText('Search documents'), 'pricing')
    expect(screen.queryByText('Admin guide')).toBeNull()
    expect(screen.getByText('Pricing FAQ')).toBeTruthy()
  })
})

describe('DocumentsView empty state', () => {
  it('offers a drop zone and a file picker, and one line of copy', async () => {
    renderView()
    expect(await screen.findByText('Drop PDF or Word files here')).toBeTruthy()
    expect(screen.getByText('Customers never see the files.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Choose files' })).toBeTruthy()
    expect(screen.queryByLabelText('Search documents')).toBeNull()
  })
})

describe('DocumentsView upload', () => {
  it('refuses a file over the limit or of the wrong type before uploading it', async () => {
    renderView()
    await screen.findByText('Drop PDF or Word files here')
    const big = new File(['x'], 'huge.pdf', { type: PDF })
    Object.defineProperty(big, 'size', { value: 50 * 1024 * 1024 + 1 })
    pick(screen.getByTestId('documents-file-input'), [
      big,
      new File(['x'], 'photo.png', { type: 'image/png' }),
    ])
    expect(await screen.findByText('File is too large')).toBeTruthy()
    expect(screen.getByText('Not a PDF or Word file')).toBeTruthy()
    // Neither can ever succeed, so neither offers Retry.
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(upload).not.toHaveBeenCalled()
  })

  it('uploads several files at once with progress, then shows them from the list', async () => {
    let finish: (value: { ok: true }) => void = () => {}
    upload.mockImplementation(
      (input: { onProgress: (f: number) => void; file: File }) =>
        new Promise((resolve) => {
          input.onProgress(0.64)
          if (input.file.name === 'Product manual.pdf') finish = resolve
          else resolve({ ok: true })
        })
    )
    renderView()
    await screen.findByText('Drop PDF or Word files here')
    const manual = new File(['%PDF-'], 'Product manual.pdf', { type: PDF })
    const terms = new File(['PK'], 'Terms.docx', { type: '' })
    pick(screen.getByTestId('documents-file-input'), [manual, terms])

    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2))
    expect(upload).toHaveBeenCalledWith(
      expect.objectContaining({ file: manual, mimeType: PDF, replaceId: undefined })
    )
    // A .docx the browser gave no type is sent as Word.
    expect(upload).toHaveBeenCalledWith(expect.objectContaining({ file: terms, mimeType: DOCX }))
    expect(await screen.findByText('64%')).toBeTruthy()
    expect(screen.getByRole('progressbar', { name: 'Product manual.pdf' })).toBeTruthy()

    state.docs = [doc({ id: 'd9', title: 'Product manual', status: 'processing' })]
    finish({ ok: true })
    expect(await screen.findByText('Reading')).toBeTruthy()
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('keeps a failed upload with Retry, which sends the same file again', async () => {
    upload
      .mockResolvedValueOnce({ ok: false, error: null, code: null })
      .mockResolvedValueOnce({ ok: true })
    renderView()
    await screen.findByText('Drop PDF or Word files here')
    const file = new File(['%PDF-'], 'Retry me.pdf', { type: PDF })
    pick(screen.getByTestId('documents-file-input'), [file])
    expect(await screen.findByText("Upload didn't finish")).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2))
    expect(upload.mock.calls[1][0]).toEqual(expect.objectContaining({ file }))
  })

  it('shows the server refusal in plain words, with Remove only when a retry cannot help', async () => {
    upload
      .mockResolvedValueOnce({
        ok: false,
        error: 'Upload a PDF or Word document.',
        code: 'unsupported_type',
      })
      .mockResolvedValueOnce({
        ok: false,
        error: 'This upload has expired. Upload the file again.',
        code: 'upload_incomplete',
      })
    renderView()
    await screen.findByText('Drop PDF or Word files here')
    pick(screen.getByTestId('documents-file-input'), [
      new File(['x'], 'renamed.pdf', { type: PDF }),
    ])
    expect(await screen.findByText('Not a PDF or Word file')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy()

    pick(screen.getByTestId('documents-file-input'), [new File(['x'], 'late.pdf', { type: PDF })])
    expect(await screen.findByText("Upload didn't finish")).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1)
  })

  it('says when the document being replaced is gone, without Retry', async () => {
    state.docs = [doc({})]
    upload.mockResolvedValue({ ok: false, error: 'Document not found.', code: 'document_gone' })
    renderView()
    await screen.findByText('Admin guide v4.2')
    const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Admin guide v4.2' }))
    await userEvent.click(within(await screen.findByRole('menu')).getByText('Replace file'))
    click.mockRestore()
    pick(screen.getByTestId('documents-replace-input'), [
      new File(['%PDF-'], 'v5.pdf', { type: PDF }),
    ])
    expect(await screen.findByText('This document was deleted')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it('refuses an empty file before uploading it', async () => {
    renderView()
    await screen.findByText('Drop PDF or Word files here')
    pick(screen.getByTestId('documents-file-input'), [new File([], 'blank.pdf', { type: PDF })])
    expect(await screen.findByText('The file is empty')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(upload).not.toHaveBeenCalled()
  })

  it('does not upload again on Retry when the first attempt landed after all', async () => {
    state.docs = [doc({ id: 'd0', title: 'Older doc' })]
    upload.mockResolvedValueOnce({ ok: false, error: null, code: null })
    renderView()
    await screen.findByText('Older doc')
    const file = new File(['%PDF-'], 'Lost answer.pdf', { type: PDF })
    pick(screen.getByTestId('documents-file-input'), [file])
    expect(await screen.findByText("Upload didn't finish")).toBeTruthy()

    // The server stored it; only the answer was lost.
    state.docs = [
      doc({ id: 'd9', title: 'Lost answer', fileName: 'Lost answer.pdf', status: 'processing' }),
      doc({ id: 'd0', title: 'Older doc' }),
    ]
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Reading')).toBeTruthy()
    expect(screen.queryByText("Upload didn't finish")).toBeNull()
    expect(upload).toHaveBeenCalledTimes(1)
  })

  it('replaces a file with the document id, and shows the document again if that fails', async () => {
    state.docs = [doc({})]
    let fail: (value: { ok: false; error: null }) => void = () => {}
    upload.mockImplementation(() => new Promise((resolve) => (fail = resolve)))
    renderView()
    await screen.findByText('Admin guide v4.2')
    const file = new File(['%PDF-'], 'admin-guide-v5.pdf', { type: PDF })
    pick(screen.getByTestId('documents-replace-input'), [file])
    // Without a target the picker does nothing; pick through the menu.
    expect(upload).not.toHaveBeenCalled()
    const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Admin guide v4.2' }))
    await userEvent.click(within(await screen.findByRole('menu')).getByText('Replace file'))
    click.mockRestore()
    pick(screen.getByTestId('documents-replace-input'), [file])
    await waitFor(() =>
      expect(upload).toHaveBeenCalledWith(
        expect.objectContaining({ file, replaceId: 'assistant_document_1' })
      )
    )
    expect(screen.queryByText('Admin guide v4.2')).toBeNull()
    fail({ ok: false, error: null })
    expect(await screen.findByText("Upload didn't finish")).toBeTruthy()
    expect(screen.getByText('Admin guide v4.2')).toBeTruthy()
  })

  it('takes files dropped anywhere on the view', async () => {
    upload.mockResolvedValue({ ok: true })
    state.docs = [doc({})]
    renderView()
    await screen.findByText('Admin guide v4.2')
    const file = new File(['%PDF-'], 'Dropped.pdf', { type: PDF })
    fireEvent.drop(screen.getByTestId('documents-view'), {
      dataTransfer: { files: [file], types: ['Files'] },
    })
    await waitFor(() => expect(upload).toHaveBeenCalledWith(expect.objectContaining({ file })))
  })

  it('opens the picker from the section Upload button, not on mount', async () => {
    state.docs = [doc({})]
    const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    renderView()
    await screen.findByText('Admin guide v4.2')
    expect(click).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }))
    expect(click).toHaveBeenCalledTimes(1)
    click.mockRestore()
  })

  it('is the Documents section of Training, anchored at #documents', async () => {
    renderView()
    const heading = await screen.findByRole('heading', { name: 'Documents' })
    expect(heading.closest('section')?.id).toBe('documents')
  })
})

describe('DocumentsView sheet and permissions', () => {
  it('opens a sheet with the title, who uses it, the file, pages and uploader', async () => {
    state.docs = [doc({})]
    setAvailability.mockResolvedValue({ ok: true })
    renderView()
    await userEvent.click(await screen.findByText('Admin guide v4.2'))
    const sheet = await screen.findByRole('dialog')
    expect(within(sheet).getByLabelText('Title')).toHaveProperty('value', 'Admin guide v4.2')
    expect(within(sheet).getByText('admin-guide-v4.2.pdf · 3.1 MB')).toBeTruthy()
    expect(within(sheet).getByText('86')).toBeTruthy()
    expect(within(sheet).getByText('Nov 28 by Demo User')).toBeTruthy()
    expect(within(sheet).getByRole('button', { name: /Replace file/ })).toBeTruthy()

    await userEvent.click(within(sheet).getByRole('switch', { name: 'Copilot' }))
    await waitFor(() =>
      expect(setAvailability).toHaveBeenCalledWith({
        data: { id: 'assistant_document_1', availability: { agent: true, copilot: false } },
      })
    )
  })

  it('holds both switches while one change saves, so a failure undoes only that change', async () => {
    state.docs = [doc({})]
    let finish: (value: { ok: false; error: string }) => void = () => {}
    setAvailability.mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    renderView()
    await userEvent.click(await screen.findByText('Admin guide v4.2'))
    const sheet = await screen.findByRole('dialog')
    const agent = within(sheet).getByRole('switch', { name: 'Agent' })
    const copilot = within(sheet).getByRole('switch', { name: 'Copilot' })
    await userEvent.click(agent)
    expect(copilot).toHaveProperty('disabled', true)
    expect(agent).toHaveProperty('disabled', true)
    finish({ ok: false, error: 'Access denied' })
    await waitFor(() => expect(copilot).toHaveProperty('disabled', false))
    expect(agent.getAttribute('aria-checked')).toBe('true')
    expect(copilot.getAttribute('aria-checked')).toBe('true')
    expect(setAvailability).toHaveBeenCalledTimes(1)
  })

  it('saves a new title when the field is left', async () => {
    state.docs = [doc({})]
    renameDocument.mockResolvedValue({ ok: true })
    renderView()
    await userEvent.click(await screen.findByText('Admin guide v4.2'))
    const title = within(await screen.findByRole('dialog')).getByLabelText('Title')
    await userEvent.clear(title)
    await userEvent.type(title, 'Admin guide v5{Enter}')
    await waitFor(() =>
      expect(renameDocument).toHaveBeenCalledWith({
        data: { id: 'assistant_document_1', title: 'Admin guide v5' },
      })
    )
  })

  it('shows a Copilot-only manager a document the Agent uses, without anything to change', async () => {
    state.held = new Set(['ai.teammate.manage'])
    state.docs = [
      doc({ id: 'd1', title: 'Shared doc' }),
      doc({ id: 'd2', title: 'Team doc', availability: { agent: false, copilot: true } }),
    ]
    renderView()
    await screen.findByText('Shared doc')

    await userEvent.click(screen.getByRole('button', { name: 'Actions for Shared doc' }))
    let menu = await screen.findByRole('menu')
    expect(within(menu).queryByText('Delete')).toBeNull()
    expect(within(menu).queryByText('Rename')).toBeNull()
    expect(within(menu).queryByText('Replace file')).toBeNull()
    await userEvent.click(within(menu).getByText('Used by'))
    const sheet = await screen.findByRole('dialog')
    expect(within(sheet).getByRole('switch', { name: 'Agent' })).toHaveProperty('disabled', true)
    expect(within(sheet).getByRole('switch', { name: 'Copilot' })).toHaveProperty('disabled', true)
    expect(within(sheet).getByLabelText('Title')).toHaveProperty('disabled', true)
    expect(within(sheet).queryByRole('button', { name: /Delete/ })).toBeNull()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await userEvent.click(screen.getByRole('button', { name: 'Actions for Team doc' }))
    menu = await screen.findByRole('menu')
    expect(within(menu).getByText('Delete')).toBeTruthy()
    await userEvent.click(within(menu).getByText('Used by'))
    const teamSheet = await screen.findByRole('dialog')
    // Copilot may be switched off; the Agent may never be switched on.
    expect(within(teamSheet).getByRole('switch', { name: 'Agent' })).toHaveProperty(
      'disabled',
      true
    )
    expect(within(teamSheet).getByRole('switch', { name: 'Copilot' })).toHaveProperty(
      'disabled',
      false
    )
  })
})
