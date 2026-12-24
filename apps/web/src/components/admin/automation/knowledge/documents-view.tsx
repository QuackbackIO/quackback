import { useEffect, useRef, useState, type DragEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useIntl, type IntlShape } from 'react-intl'
import { toast } from 'sonner'
import { ArrowUpTrayIcon, DocumentTextIcon, TrashIcon } from '@heroicons/react/24/outline'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { usePermission } from '@/lib/client/hooks/use-permission'
import {
  assistantKnowledgeKeys,
  assistantKnowledgeQueries,
} from '@/lib/client/queries/assistant-knowledge'
import {
  deleteAssistantDocumentFn,
  dismissAssistantDocumentReplacementFn,
  renameAssistantDocumentFn,
  setAssistantDocumentAvailabilityFn,
} from '@/lib/server/functions/assistant-documents'
import type { AssistantDocumentListItem } from '@/lib/server/domains/assistant/document-list'
import { canChangeAiItem } from '@/lib/shared/ai-permissions'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'
import type {
  KnowledgeDocumentFailureReason,
  KnowledgeDocumentMimeType,
} from '@/lib/shared/assistant/knowledge-documents'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { cn } from '@/lib/shared/utils'
import { AgentCopilotSwitches } from '../agent-copilot-switches'
import type { TrainingSectionHead } from '../training-sections'
import { uploadKnowledgeDocument } from './document-upload'
import {
  DOCUMENT_ACCEPT,
  documentKind,
  heldAiPermissions,
  lockedSides,
  matchesQuery,
  precheckFile,
  uploadRefusal,
  type UploadProblem,
} from './knowledge-library'
import {
  AvailabilityBadge,
  BusyBadge,
  KnowledgeRow,
  LibrarySearch,
  ProblemBadge,
  RowMenu,
  type RowMenuItem,
} from './knowledge-row'

/** The English source of each failure reason is KNOWLEDGE_DOCUMENT_FAILURE_MESSAGES. */
const FAILURE_MESSAGES: Record<
  KnowledgeDocumentFailureReason | UploadProblem,
  { id: string; defaultMessage: string }
> = {
  no_text: {
    id: 'automation.knowledge.documents.failure.noText',
    defaultMessage: 'No text to read',
  },
  password_protected: {
    id: 'automation.knowledge.documents.failure.passwordProtected',
    defaultMessage: 'Password-protected PDF',
  },
  too_large: {
    id: 'automation.knowledge.documents.failure.tooLarge',
    defaultMessage: 'File is too large',
  },
  unsupported_type: {
    id: 'automation.knowledge.documents.failure.unsupportedType',
    defaultMessage: 'Not a PDF or Word file',
  },
  unreadable: {
    id: 'automation.knowledge.documents.failure.unreadable',
    defaultMessage: "Couldn't read this file",
  },
  upload_incomplete: {
    id: 'automation.knowledge.documents.failure.uploadIncomplete',
    defaultMessage: "Upload didn't finish",
  },
  empty: {
    id: 'automation.knowledge.documents.failure.empty',
    defaultMessage: 'The file is empty',
  },
  document_gone: {
    id: 'automation.knowledge.documents.failure.documentGone',
    defaultMessage: 'This document was deleted',
  },
  access_denied: {
    id: 'automation.knowledge.documents.failure.accessDenied',
    defaultMessage: "You can't change this document",
  },
}

function failureText(
  intl: IntlShape,
  reason: KnowledgeDocumentFailureReason | UploadProblem | null
): string {
  const message = FAILURE_MESSAGES[reason ?? 'unreadable'] ?? FAILURE_MESSAGES.unreadable
  return intl.formatMessage(message)
}

/** A failed Replace file, in words: the document still works on its current file. */
function replacementFailedText(intl: IntlShape, reason: KnowledgeDocumentFailureReason): string {
  return intl.formatMessage(
    {
      id: 'automation.knowledge.documents.replacementFailed',
      defaultMessage: 'Replacement failed: {reason}',
    },
    { reason: failureText(intl, reason) }
  )
}

function kindLabel(intl: IntlShape, mimeType: string): string {
  return documentKind(mimeType) === 'word'
    ? intl.formatMessage({ id: 'automation.knowledge.documents.kind.word', defaultMessage: 'Word' })
    : intl.formatMessage({ id: 'automation.knowledge.documents.kind.pdf', defaultMessage: 'PDF' })
}

function formatBytes(intl: IntlShape, bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${intl.formatNumber(bytes / (1024 * 1024), { maximumFractionDigits: 1 })} MB`
  }
  return `${intl.formatNumber(Math.max(1, Math.round(bytes / 1024)))} KB`
}

/** A file on its way up, or one that never got there. */
interface PendingUpload {
  key: string
  file: File
  mimeType: KnowledgeDocumentMimeType | null
  replaceId?: string
  progress: number
  /** Why it stopped; null while it is still going. */
  problem: UploadProblem | null
  /** False for a file the server will never take (wrong type, too large, empty, refused). */
  retryable: boolean
  /** The documents listed when the upload began, to tell a new one apart on Retry. */
  knownIds: string[]
  /** For Replace file: the document's last change when the upload began. */
  replacedAt: string | null
  /** Whether it has been sent at least once (a Retry checks it did not land first). */
  attempted: boolean
}

let pendingCounter = 0

/**
 * The Documents library: the files Quackback AI answers from. Upload takes
 * several PDF or Word files at once, from the section's Upload button or dropped
 * anywhere on the view; each is checked against the server's limits first,
 * uploads with its own progress, then reads in the background (the list
 * rereads until none is left reading). A row opens a sheet with its title,
 * who uses it and its file. What a viewer cannot change (anything on an
 * assistant they do not manage) is shown, not offered.
 */
export function DocumentsView({ head: sectionHead }: { head: TrainingSectionHead }) {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const canAgent = usePermission(PERMISSIONS.AI_CUSTOMER_MANAGE)
  const canCopilot = usePermission(PERMISSIONS.AI_TEAMMATE_MANAGE)
  const held = heldAiPermissions(canAgent, canCopilot)
  const documentsQuery = useQuery(assistantKnowledgeQueries.documents())
  const [query, setQuery] = useState('')
  const [pending, setPending] = useState<PendingUpload[]>([])
  const [openId, setOpenId] = useState<string | null>(null)
  const [focusTitle, setFocusTitle] = useState(false)
  const [deleting, setDeleting] = useState<AssistantDocumentListItem | null>(null)
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const fileInput = useRef<HTMLInputElement>(null)
  const replaceInput = useRef<HTMLInputElement>(null)
  const replaceTarget = useRef<string | null>(null)

  // The section's Upload button opens the picker.
  const head = {
    ...sectionHead,
    action: (
      <Button size="sm" onClick={() => fileInput.current?.click()}>
        <ArrowUpTrayIcon className="size-4" aria-hidden="true" />
        {intl.formatMessage({
          id: 'automation.knowledge.documents.upload',
          defaultMessage: 'Upload',
        })}
      </Button>
    ),
  }

  const documents = documentsQuery.data ?? []
  const canEdit = (doc: AssistantDocumentListItem) => canChangeAiItem(held, doc.availability, null)
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: assistantKnowledgeKeys.documents() })

  function patchPending(key: string, patch: Partial<PendingUpload>) {
    setPending((current) => current.map((p) => (p.key === key ? { ...p, ...patch } : p)))
  }

  const dropPending = (key: string) => setPending((current) => current.filter((p) => p.key !== key))

  /**
   * Whether an earlier attempt landed after all: the server took the file but
   * its answer was lost. A new document is one not listed when the upload
   * began, with this file's name; a replaced one has changed since then.
   */
  async function landedAlready(entry: PendingUpload): Promise<boolean> {
    const docs = await queryClient.fetchQuery({
      ...assistantKnowledgeQueries.documents(),
      staleTime: 0,
    })
    const known = new Set(entry.knownIds)
    return docs.some((doc) =>
      entry.replaceId
        ? doc.id === entry.replaceId &&
          (doc.fileName === entry.file.name || doc.replacementFileName === entry.file.name) &&
          new Date(doc.updatedAt).toISOString() !== entry.replacedAt
        : !known.has(doc.id) && doc.fileName === entry.file.name
    )
  }

  async function runUpload(entry: PendingUpload) {
    if (!entry.mimeType) return
    patchPending(entry.key, { progress: 0, problem: null, attempted: true })
    try {
      if (entry.attempted && (await landedAlready(entry))) {
        dropPending(entry.key)
        return
      }
      const result = await uploadKnowledgeDocument({
        file: entry.file,
        mimeType: entry.mimeType,
        replaceId: entry.replaceId,
        onProgress: (fraction) => patchPending(entry.key, { progress: fraction }),
      })
      if (result.ok) {
        await refresh()
        dropPending(entry.key)
        return
      }
      // The server said no: its refusal code, worded in the teammate's language, and
      // only a passing problem offers Retry.
      patchPending(entry.key, uploadRefusal(result.code))
      return
    } catch {
      // A dropped connection: the file can be tried again.
    }
    patchPending(entry.key, { problem: 'upload_incomplete', retryable: true })
  }

  function addFiles(files: FileList | File[], replaceId?: string) {
    const knownIds = documents.map((doc) => doc.id)
    const target = replaceId ? documents.find((doc) => doc.id === replaceId) : undefined
    const replacedAt = target ? new Date(target.updatedAt).toISOString() : null
    const entries = Array.from(files).map((file): PendingUpload => {
      const check = precheckFile(file)
      return {
        key: `upload-${++pendingCounter}`,
        file,
        mimeType: check.ok ? check.mimeType : null,
        replaceId,
        progress: 0,
        problem: check.ok ? null : check.reason,
        retryable: check.ok,
        knownIds,
        replacedAt,
        attempted: false,
      }
    })
    if (entries.length === 0) return
    setPending((current) => [...entries, ...current])
    for (const entry of entries) if (entry.mimeType) void runUpload(entry)
  }

  async function confirmDelete() {
    if (!deleting) return
    try {
      await deleteAssistantDocumentFn({ data: { id: deleting.id } })
      if (openId === deleting.id) setOpenId(null)
      setDeleting(null)
      await refresh()
    } catch {
      toast.error(
        intl.formatMessage({
          id: 'automation.knowledge.library.deleteError',
          defaultMessage: 'This could not be deleted.',
        })
      )
    }
  }

  async function dismissReplacement(doc: AssistantDocumentListItem) {
    try {
      const result = await dismissAssistantDocumentReplacementFn({ data: { id: doc.id } })
      if (!result.ok) throw new Error(result.error)
      await refresh()
    } catch {
      toast.error(
        intl.formatMessage({
          id: 'automation.knowledge.documents.dismissError',
          defaultMessage: 'This could not be dismissed.',
        })
      )
    }
  }

  function startReplace(id: string) {
    replaceTarget.current = id
    replaceInput.current?.click()
  }

  function onDragEnter(e: DragEvent) {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    dragDepth.current += 1
    setDragging(true)
  }
  function onDragLeave() {
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDragging(false)
  }
  function onDrop(e: DragEvent) {
    e.preventDefault()
    dragDepth.current = 0
    setDragging(false)
    if (e.dataTransfer.files.length > 0) addFiles(e.dataTransfer.files)
  }

  // A file being replaced hides its row while the new one uploads; a failed
  // replace shows the document again, still on its old file.
  const replacing = new Set(
    pending.flatMap((p) => (p.replaceId && p.problem === null ? [p.replaceId] : []))
  )
  const shown = documents.filter(
    (doc) =>
      !replacing.has(doc.id) &&
      matchesQuery(query, doc.title, doc.fileName, kindLabel(intl, doc.mimeType))
  )
  const shownPending = pending.filter((p) => matchesQuery(query, p.file.name))
  const openDoc = documents.find((doc) => doc.id === openId) ?? null
  const empty = documentsQuery.isSuccess && documents.length === 0 && pending.length === 0

  const pickers = (
    <>
      <input
        ref={fileInput}
        type="file"
        multiple
        accept={DOCUMENT_ACCEPT}
        className="hidden"
        data-testid="documents-file-input"
        onChange={(e) => {
          if (e.target.files) addFiles(e.target.files)
          e.target.value = ''
        }}
      />
      <input
        ref={replaceInput}
        type="file"
        accept={DOCUMENT_ACCEPT}
        className="hidden"
        data-testid="documents-replace-input"
        onChange={(e) => {
          const id = replaceTarget.current
          if (e.target.files && id) addFiles(e.target.files, id)
          replaceTarget.current = null
          e.target.value = ''
        }}
      />
    </>
  )

  let body
  if (documentsQuery.isError) {
    body = (
      <SettingsCard {...head}>
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-sm text-destructive">
            {intl.formatMessage({
              id: 'automation.knowledge.library.loadError',
              defaultMessage: 'This list could not be loaded.',
            })}
          </p>
          <Button variant="outline" size="sm" onClick={() => void documentsQuery.refetch()}>
            {intl.formatMessage({ id: 'automation.agent.retry', defaultMessage: 'Try again' })}
          </Button>
        </div>
      </SettingsCard>
    )
  } else if (documentsQuery.isPending) {
    body = (
      <SettingsCard {...head}>
        <p role="status" className="text-sm text-muted-foreground">
          {intl.formatMessage({
            id: 'automation.knowledge.library.loading',
            defaultMessage: 'Loading…',
          })}
        </p>
      </SettingsCard>
    )
  } else if (empty) {
    body = (
      <SettingsCard {...head}>
        <div
          data-testid="documents-drop-zone"
          className={cn(
            'flex flex-col items-center justify-center rounded-xl border-[1.5px] border-dashed border-border px-4 py-11 text-center',
            dragging && 'border-foreground/40 bg-muted/40'
          )}
        >
          <div className="mb-3 flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <ArrowUpTrayIcon className="size-4" aria-hidden="true" />
          </div>
          <h3 className="text-[15px] font-semibold">
            {intl.formatMessage({
              id: 'automation.knowledge.documents.emptyTitle',
              defaultMessage: 'Drop PDF or Word files here',
            })}
          </h3>
          <p className="mt-1 max-w-md text-[13px] text-muted-foreground">
            {intl.formatMessage({
              id: 'automation.knowledge.documents.emptyDescription',
              defaultMessage: 'Customers never see the files.',
            })}
          </p>
          <Button
            variant="outline"
            size="sm"
            className="mt-4"
            onClick={() => fileInput.current?.click()}
          >
            {intl.formatMessage({
              id: 'automation.knowledge.documents.chooseFiles',
              defaultMessage: 'Choose files',
            })}
          </Button>
        </div>
      </SettingsCard>
    )
  } else {
    body = (
      <SettingsCard {...head} flush>
        <LibrarySearch
          value={query}
          onChange={setQuery}
          placeholder={intl.formatMessage({
            id: 'automation.knowledge.documents.search',
            defaultMessage: 'Search documents',
          })}
        />
        {shown.length === 0 && shownPending.length === 0 ? (
          <p className="px-4 py-5 text-center text-sm text-muted-foreground sm:px-6">
            {intl.formatMessage(
              {
                id: 'automation.knowledge.library.noResults',
                defaultMessage: 'Nothing matches "{query}".',
              },
              { query: query.trim() }
            )}
          </p>
        ) : (
          <div className="divide-y divide-border/50">
            {shownPending.map((entry) => (
              <PendingRow
                key={entry.key}
                entry={entry}
                onRetry={() => void runUpload(entry)}
                onRemove={() => setPending((current) => current.filter((p) => p.key !== entry.key))}
              />
            ))}
            {shown.map((doc) => (
              <DocumentRow
                key={doc.id}
                doc={doc}
                editable={canEdit(doc)}
                selected={doc.id === openId}
                onOpen={() => {
                  setFocusTitle(false)
                  setOpenId(doc.id)
                }}
                onRename={() => {
                  setFocusTitle(true)
                  setOpenId(doc.id)
                }}
                onReplace={() => startReplace(doc.id)}
                onDismiss={() => void dismissReplacement(doc)}
                onDelete={() => setDeleting(doc)}
              />
            ))}
          </div>
        )}
      </SettingsCard>
    )
  }

  return (
    <div
      data-testid="documents-view"
      onDragEnter={onDragEnter}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault()
      }}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={cn('rounded-panel', dragging && !empty && 'ring-2 ring-foreground/20')}
    >
      {pickers}
      {body}

      <DocumentSheet
        doc={openDoc}
        focusTitle={focusTitle}
        held={held}
        editable={openDoc ? canEdit(openDoc) : false}
        onClose={() => setOpenId(null)}
        onChanged={refresh}
        onReplace={() => openDoc && startReplace(openDoc.id)}
        onDismiss={() => openDoc && void dismissReplacement(openDoc)}
        onDelete={() => openDoc && setDeleting(openDoc)}
      />

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open) setDeleting(null)
        }}
        title={intl.formatMessage({
          id: 'automation.knowledge.documents.deleteTitle',
          defaultMessage: 'Delete document?',
        })}
        description={intl.formatMessage(
          {
            id: 'automation.knowledge.documents.deleteDescription',
            defaultMessage: '"{name}" will no longer be used. This cannot be undone.',
          },
          { name: deleting?.title ?? '' }
        )}
        confirmLabel={intl.formatMessage({
          id: 'automation.agent.guidance.delete',
          defaultMessage: 'Delete',
        })}
        cancelLabel={intl.formatMessage({
          id: 'automation.common.cancel',
          defaultMessage: 'Cancel',
        })}
        variant="destructive"
        onConfirm={confirmDelete}
      />
    </div>
  )
}

function PendingRow({
  entry,
  onRetry,
  onRemove,
}: {
  entry: PendingUpload
  onRetry: () => void
  onRemove: () => void
}) {
  const intl = useIntl()
  const percent = Math.round(entry.progress * 100)
  return (
    <KnowledgeRow
      icon={DocumentTextIcon}
      title={entry.file.name}
      muted
      trailing={
        entry.problem ? (
          <>
            <ProblemBadge>{failureText(intl, entry.problem)}</ProblemBadge>
            {entry.retryable && (
              <Button variant="ghost" size="sm" className="h-[26px] px-2" onClick={onRetry}>
                {intl.formatMessage({
                  id: 'automation.knowledge.library.retry',
                  defaultMessage: 'Retry',
                })}
              </Button>
            )}
            <Button variant="ghost" size="sm" className="h-[26px] px-2" onClick={onRemove}>
              {intl.formatMessage({
                id: 'automation.knowledge.library.remove',
                defaultMessage: 'Remove',
              })}
            </Button>
          </>
        ) : (
          <>
            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              aria-label={entry.file.name}
              className="hidden h-1 w-[120px] overflow-hidden rounded-full bg-muted sm:block"
            >
              <div className="h-full bg-foreground/55" style={{ width: `${percent}%` }} />
            </div>
            <span className="w-8 text-end text-[12px] text-muted-foreground tabular-nums">
              {intl.formatNumber(entry.progress, { style: 'percent' })}
            </span>
          </>
        )
      }
      menu={<span className="size-7 shrink-0" aria-hidden="true" />}
    />
  )
}

function DocumentRow({
  doc,
  editable,
  selected,
  onOpen,
  onRename,
  onReplace,
  onDismiss,
  onDelete,
}: {
  doc: AssistantDocumentListItem
  editable: boolean
  selected: boolean
  onOpen: () => void
  onRename: () => void
  onReplace: () => void
  onDismiss: () => void
  onDelete: () => void
}) {
  const intl = useIntl()
  const failed = doc.status === 'failed'
  const items: RowMenuItem[] = [
    ...(editable
      ? [
          {
            label: intl.formatMessage({
              id: 'automation.knowledge.documents.rename',
              defaultMessage: 'Rename',
            }),
            onSelect: onRename,
          },
        ]
      : []),
    {
      label: intl.formatMessage({
        id: 'automation.knowledge.library.usedBy',
        defaultMessage: 'Used by',
      }),
      onSelect: onOpen,
    },
    ...(editable
      ? [
          {
            label: intl.formatMessage({
              id: 'automation.knowledge.documents.replace',
              defaultMessage: 'Replace file',
            }),
            onSelect: onReplace,
          },
          {
            label: intl.formatMessage({
              id: 'automation.agent.guidance.delete',
              defaultMessage: 'Delete',
            }),
            onSelect: onDelete,
            destructive: true,
          },
        ]
      : []),
  ]
  return (
    <KnowledgeRow
      icon={DocumentTextIcon}
      title={failed ? doc.fileName : doc.title}
      muted={failed}
      meta={failed ? undefined : kindLabel(intl, doc.mimeType)}
      selected={selected}
      onOpen={onOpen}
      trailing={
        doc.status === 'processing' || doc.replacementFileName !== null ? (
          <BusyBadge>
            {intl.formatMessage({
              id: 'automation.knowledge.documents.reading',
              defaultMessage: 'Reading',
            })}
          </BusyBadge>
        ) : failed ? (
          <>
            <ProblemBadge>{failureText(intl, doc.failureReason)}</ProblemBadge>
            {editable && (
              <Button variant="ghost" size="sm" className="h-[26px] px-2" onClick={onDelete}>
                {intl.formatMessage({
                  id: 'automation.knowledge.library.remove',
                  defaultMessage: 'Remove',
                })}
              </Button>
            )}
          </>
        ) : doc.replacementFailure ? (
          <>
            <ProblemBadge>{replacementFailedText(intl, doc.replacementFailure)}</ProblemBadge>
            {editable && <DismissButton onClick={onDismiss} />}
          </>
        ) : (
          <AvailabilityBadge availability={doc.availability} />
        )
      }
      menu={<RowMenu label={doc.title} items={items} />}
    />
  )
}

interface DocumentSheetProps {
  doc: AssistantDocumentListItem | null
  focusTitle: boolean
  held: ReturnType<typeof heldAiPermissions>
  editable: boolean
  onClose: () => void
  onChanged: () => Promise<unknown>
  onReplace: () => void
  onDismiss: () => void
  onDelete: () => void
}

/** Clears a failed Replace file from a document. */
function DismissButton({ onClick }: { onClick: () => void }) {
  const intl = useIntl()
  return (
    <Button variant="ghost" size="sm" className="h-[26px] px-2" onClick={onClick}>
      {intl.formatMessage({
        id: 'automation.knowledge.documents.dismiss',
        defaultMessage: 'Dismiss',
      })}
    </Button>
  )
}

/** The side sheet a document row opens. */
function DocumentSheet(props: DocumentSheetProps) {
  const { doc, onClose } = props
  return (
    <Sheet
      open={Boolean(doc)}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <SheetContent side="right" className="w-full gap-0 p-0 sm:max-w-[520px]">
        {/* Keyed by document, so a poll's refetch never undoes typing. */}
        {doc && <DocumentSheetBody key={doc.id} {...props} doc={doc} />}
      </SheetContent>
    </Sheet>
  )
}

function DocumentSheetBody({
  doc,
  focusTitle,
  held,
  editable,
  onChanged,
  onReplace,
  onDismiss,
  onDelete,
}: DocumentSheetProps & { doc: AssistantDocumentListItem }) {
  const intl = useIntl()
  const [title, setTitle] = useState(doc.title)
  const [availability, setAvailability] = useState<AssistantAvailability>(doc.availability)
  const [savingAvailability, setSavingAvailability] = useState(false)
  const titleRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (focusTitle) titleRef.current?.focus()
  }, [focusTitle])

  async function saveTitle() {
    const next = title.trim()
    if (!next || next === doc.title) {
      setTitle(doc.title)
      return
    }
    try {
      const result = await renameAssistantDocumentFn({ data: { id: doc.id, title: next } })
      if (!result.ok) throw new Error(result.error)
      await onChanged()
    } catch {
      setTitle(doc.title)
      toast.error(
        intl.formatMessage({
          id: 'automation.knowledge.documents.renameError',
          defaultMessage: 'The title could not be saved.',
        })
      )
    }
  }

  async function changeAvailability(next: AssistantAvailability) {
    const previous = availability
    setAvailability(next)
    setSavingAvailability(true)
    try {
      const result = await setAssistantDocumentAvailabilityFn({
        data: { id: doc.id, availability: next },
      })
      if (!result.ok) throw new Error(result.error)
      await onChanged()
    } catch {
      setAvailability(previous)
      toast.error(
        intl.formatMessage({
          id: 'automation.knowledge.library.usedByError',
          defaultMessage: 'Could not change who uses this.',
        })
      )
    } finally {
      setSavingAvailability(false)
    }
  }

  // Locks follow what is stored: the server checks the change against it.
  // While one change saves, both switches wait: a second change made on top
  // of it would be undone if the first failed.
  const locked = savingAvailability
    ? { agent: true, copilot: true }
    : lockedSides(held, doc.availability, availability)
  const titleId = 'knowledge-document-title'

  return (
    <>
      <div className="flex h-14 items-center gap-2 border-b border-border/50 px-6 pe-12">
        <DocumentTextIcon className="size-4 shrink-0 text-muted-foreground" />
        <SheetTitle dir="auto" className="truncate text-base">
          {doc.title}
        </SheetTitle>
      </div>
      <div className="flex-1 space-y-5 overflow-auto px-6 py-5">
        {doc.replacementFailure && (
          <div className="flex flex-wrap items-center gap-2">
            <ProblemBadge>{replacementFailedText(intl, doc.replacementFailure)}</ProblemBadge>
            {editable && <DismissButton onClick={onDismiss} />}
          </div>
        )}
        <div className="space-y-1.5">
          <Label htmlFor={titleId}>
            {intl.formatMessage({
              id: 'automation.knowledge.documents.title',
              defaultMessage: 'Title',
            })}
          </Label>
          <Input
            id={titleId}
            ref={titleRef}
            value={title}
            maxLength={200}
            disabled={!editable}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => void saveTitle()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                e.currentTarget.blur()
              }
            }}
          />
        </div>
        <div className="space-y-1.5">
          <p className="text-sm font-medium">
            {intl.formatMessage({
              id: 'automation.knowledge.library.usedBy',
              defaultMessage: 'Used by',
            })}
          </p>
          <AgentCopilotSwitches
            value={availability}
            onChange={(next) => void changeAvailability(next)}
            disabled={locked}
          />
        </div>
        <dl className="divide-y divide-border/50 border-y border-border/50 text-[13px]">
          <DetailRow
            label={intl.formatMessage({
              id: 'automation.knowledge.documents.file',
              defaultMessage: 'File',
            })}
            value={
              doc.byteSize !== null
                ? `${doc.fileName} · ${formatBytes(intl, doc.byteSize)}`
                : doc.fileName
            }
          />
          {doc.pageCount !== null && (
            <DetailRow
              label={intl.formatMessage({
                id: 'automation.knowledge.documents.pages',
                defaultMessage: 'Pages',
              })}
              value={intl.formatNumber(doc.pageCount)}
            />
          )}
          <DetailRow
            label={intl.formatMessage({
              id: 'automation.knowledge.documents.uploaded',
              defaultMessage: 'Uploaded',
            })}
            value={
              doc.uploadedBy?.name
                ? intl.formatMessage(
                    {
                      id: 'automation.knowledge.documents.uploadedBy',
                      defaultMessage: '{date} by {name}',
                    },
                    {
                      date: intl.formatDate(doc.createdAt, { day: 'numeric', month: 'short' }),
                      name: doc.uploadedBy.name,
                    }
                  )
                : intl.formatDate(doc.createdAt, { day: 'numeric', month: 'short' })
            }
          />
        </dl>
      </div>
      {editable && (
        <div className="flex h-[60px] items-center justify-between border-t border-border/50 px-6">
          <Button
            variant="ghost"
            size="sm"
            className="text-destructive hover:text-destructive"
            onClick={onDelete}
          >
            <TrashIcon className="size-4" />
            {intl.formatMessage({
              id: 'automation.agent.guidance.delete',
              defaultMessage: 'Delete',
            })}
          </Button>
          <Button variant="outline" size="sm" onClick={onReplace}>
            <ArrowUpTrayIcon className="size-4" />
            {intl.formatMessage({
              id: 'automation.knowledge.documents.replace',
              defaultMessage: 'Replace file',
            })}
          </Button>
        </div>
      )}
    </>
  )
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-end text-foreground wrap-anywhere">{value}</dd>
    </div>
  )
}
