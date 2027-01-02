/**
 * Conversation attributes registry manager (Settings > Conversations >
 * Attributes). Rows and the card come from the shared AttributeList; one form
 * dialog is reused for create + edit. Registry semantics enforced here in the form: key and field type lock after creation, select
 * options can be renamed or appended but never removed (values store option
 * ids), lifecycle is archive/restore only.
 */
import { lazy, Suspense, useState, useEffect } from 'react'
import { defineMessages, FormattedMessage, useIntl } from 'react-intl'
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { PlusIcon, XMarkIcon, SparklesIcon } from '@heroicons/react/24/solid'
import type { ConversationAttributeId } from '@quackback/ids'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import { AttributeList, type AttributeListItem } from '@/components/admin/settings/attribute-list'
import { Badge } from '@/components/ui/badge'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import {
  createConversationAttributeFn,
  updateConversationAttributeFn,
  archiveConversationAttributeFn,
  conversationAttributeUsageFn,
  restoreConversationAttributeFn,
  previewAttributeDetectionFn,
  draftAttributeDescriptionsFn,
} from '@/lib/server/functions/conversation-attributes'
import {
  conversationAttributeQueries,
  type ConversationAttributeItem,
} from '@/lib/client/queries/conversation-attributes'
import { conversationKeys } from '@/lib/client/queries/conversation-keys'
import { workflowKeys } from '@/lib/client/queries/workflows'
import { toastError } from '@/lib/client/error-notice'

const ArchiveFieldDialog = lazy(
  () => import('@/components/admin/settings/fields/archive-field-dialog')
)

const WORDS = defineMessages({
  typeText: { id: 'admin.settings.dataFields.scalar.typeText', defaultMessage: 'Text' },
  typeNumber: { id: 'admin.settings.dataFields.scalar.typeNumber', defaultMessage: 'Number' },
  typeSelect: { id: 'admin.settings.dataFields.conversation.typeSelect', defaultMessage: 'Select' },
  typeMultiSelect: {
    id: 'admin.settings.dataFields.conversation.typeMultiSelect',
    defaultMessage: 'Multi select',
  },
  typeCheckbox: {
    id: 'admin.settings.dataFields.conversation.typeCheckbox',
    defaultMessage: 'Checkbox',
  },
  typeDate: { id: 'admin.settings.dataFields.scalar.typeDate', defaultMessage: 'Date' },
  typeDateTime: {
    id: 'admin.settings.dataFields.conversation.typeDateTime',
    defaultMessage: 'Date and time',
  },
  sourceAgent: {
    id: 'admin.settings.dataFields.conversation.sourceAgent',
    defaultMessage: 'Agent',
  },
  sourceWorkflow: {
    id: 'admin.settings.dataFields.conversation.sourceWorkflow',
    defaultMessage: 'Workflow',
  },
  sourceAi: { id: 'admin.settings.dataFields.conversation.sourceAi', defaultMessage: 'AI' },
  usuallyAgent: {
    id: 'admin.settings.dataFields.conversation.usuallyAgent',
    defaultMessage: 'Usually set by an agent',
  },
  usuallyWorkflow: {
    id: 'admin.settings.dataFields.conversation.usuallyWorkflow',
    defaultMessage: 'Usually set by a workflow',
  },
  usuallyAi: {
    id: 'admin.settings.dataFields.conversation.usuallyAi',
    defaultMessage: 'Usually set by AI',
  },
})

const FIELD_TYPES = [
  { value: 'text', label: WORDS.typeText },
  { value: 'number', label: WORDS.typeNumber },
  { value: 'select', label: WORDS.typeSelect },
  { value: 'multi_select', label: WORDS.typeMultiSelect },
  { value: 'checkbox', label: WORDS.typeCheckbox },
  { value: 'date', label: WORDS.typeDate },
  { value: 'date_time', label: WORDS.typeDateTime },
] as const

type FieldType = (typeof FIELD_TYPES)[number]['value']

const SOURCE_HINTS = [
  { value: 'agent', label: WORDS.sourceAgent, usually: WORDS.usuallyAgent },
  { value: 'workflow', label: WORDS.sourceWorkflow, usually: WORDS.usuallyWorkflow },
  { value: 'ai', label: WORDS.sourceAi, usually: WORDS.usuallyAi },
] as const

const isSelectType = (t: FieldType) => t === 'select' || t === 'multi_select'

/** AI detection is select-only (enforced again at the service layer) — the
 *  incumbent assistants we benchmarked against are enum-only too;
 *  multi_select is a possible future extension, not v1. */
const supportsAiDetect = (t: FieldType) => t === 'select'

/** Heuristic only: flags the common "Other/Uncategorized/Fallback" catch-all
 *  patterns so classification doesn't come back empty on non-exhaustive
 *  taxonomies. Doesn't attempt to detect genuinely exhaustive sets. */
const OTHER_FALLBACK_PATTERN = /other|uncategori[sz]ed|fallback/i

interface OptionDraft {
  /** Present for saved options (rename-only); absent for a newly added one. */
  id?: string
  label: string
  description: string
}

interface AttributeFormValues {
  key: string
  label: string
  description: string
  fieldType: FieldType
  options: OptionDraft[]
  requiredToClose: boolean
  sourceHint: string
  aiDetect: boolean
  detectOnClose: boolean
}

/**
 * Phase 3 monitoring: a compact per-option bar breakdown of detections over
 * the last 30 days (AI-ATTRIBUTES-PARITY-SPEC.md Phase 3). Read-only —
 * drill-through to the filtered conversation list is deferred (no cheap
 * existing inbox-filter link for a custom attribute value to reuse yet; see
 * the Phase 4 surfacing gap in the spec).
 */
function AttributeValueCountsBreakdown({ attributeKey }: { attributeKey: string }) {
  const { data, isPending, isError } = useQuery(
    conversationAttributeQueries.valueCounts(attributeKey, 30)
  )

  if (isPending || isError || !data) return null

  const total = data.reduce((sum, c) => sum + c.count, 0)

  return (
    <div className="space-y-1.5 rounded-md border border-border/50 px-3 py-2">
      <p className="text-sm font-medium">
        <FormattedMessage
          id="admin.settings.dataFields.conversation.detections"
          defaultMessage="Detections (last 30 days)"
        />
      </p>
      {total === 0 ? (
        <p className="text-[11px] text-muted-foreground">
          <FormattedMessage
            id="admin.settings.dataFields.conversation.noDetections"
            defaultMessage="No conversations in this window yet."
          />
        </p>
      ) : (
        <div className="space-y-1.5">
          {data.map((c) => {
            const pct = Math.round((c.count / total) * 100)
            return (
              <div key={c.optionId ?? 'unset'} className="space-y-0.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-foreground" dir="auto">
                    {c.label}
                  </span>
                  <span className="text-muted-foreground">{c.count}</span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-muted">
                  <div className="h-1.5 rounded-full bg-primary/70" style={{ width: `${pct}%` }} />
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function AttributeFormDialog({
  open,
  onOpenChange,
  initialValues,
  onSubmit,
  isPending,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialValues?: Partial<AttributeFormValues> & { id?: ConversationAttributeId }
  onSubmit: (values: AttributeFormValues) => Promise<void>
  isPending?: boolean
}) {
  const intl = useIntl()
  const isEditing = !!initialValues?.id

  const [key, setKey] = useState(initialValues?.key ?? '')
  const [label, setLabel] = useState(initialValues?.label ?? '')
  const [description, setDescription] = useState(initialValues?.description ?? '')
  const [fieldType, setFieldType] = useState<FieldType>(initialValues?.fieldType ?? 'text')
  const [options, setOptions] = useState<OptionDraft[]>(initialValues?.options ?? [])
  const [requiredToClose, setRequiredToClose] = useState(initialValues?.requiredToClose ?? false)
  const [sourceHint, setSourceHint] = useState(initialValues?.sourceHint ?? 'none')
  const [aiDetect, setAiDetect] = useState(initialValues?.aiDetect ?? false)
  const [detectOnClose, setDetectOnClose] = useState(initialValues?.detectOnClose ?? false)
  const [otherHintDismissed, setOtherHintDismissed] = useState(false)
  const [sampleMessage, setSampleMessage] = useState('')
  const [previewResult, setPreviewResult] = useState<{
    optionId: string | null
    optionLabel: string | null
    reasoning: string
  } | null>(null)
  const [pendingDraft, setPendingDraft] = useState<{
    attributeDescription: string
    options: { label: string; description: string }[]
  } | null>(null)

  useEffect(() => {
    if (open) {
      setKey(initialValues?.key ?? '')
      setLabel(initialValues?.label ?? '')
      setDescription(initialValues?.description ?? '')
      setFieldType(initialValues?.fieldType ?? 'text')
      setOptions(initialValues?.options ?? [])
      setRequiredToClose(initialValues?.requiredToClose ?? false)
      setSourceHint(initialValues?.sourceHint ?? 'none')
      setAiDetect(initialValues?.aiDetect ?? false)
      setDetectOnClose(initialValues?.detectOnClose ?? false)
      setOtherHintDismissed(false)
      setSampleMessage('')
      setPreviewResult(null)
      setPendingDraft(null)
    }
  }, [open])

  // AI detection is select-only: clear it if the author switches away from
  // select (only reachable pre-creation, since type locks after that). On a
  // NEW attribute it defaults ON when the type supports it, so Quackback AI assigns
  // attributes automatically unless the author opts out; editing never
  // overrides the stored choice.
  useEffect(() => {
    if (!supportsAiDetect(fieldType)) {
      setAiDetect(false)
      setDetectOnClose(false)
    } else if (!isEditing) {
      setAiDetect(initialValues?.aiDetect ?? true)
    }
  }, [fieldType])

  const updateOption = (index: number, patch: Partial<OptionDraft>) =>
    setOptions((prev) => prev.map((o, i) => (i === index ? { ...o, ...patch } : o)))

  const filledOptions = options.filter((o) => o.label.trim().length > 0)

  const draftDescriptions = useMutation({
    mutationFn: (input: Parameters<typeof draftAttributeDescriptionsFn>[0]['data']) =>
      draftAttributeDescriptionsFn({ data: input }),
    onError: (e) =>
      toastError(
        e,
        intl.formatMessage({
          id: 'admin.settings.dataFields.conversation.draftFailed',
          defaultMessage: 'Failed to draft descriptions',
        })
      ),
  })
  const previewDetection = useMutation({
    mutationFn: (input: Parameters<typeof previewAttributeDetectionFn>[0]['data']) =>
      previewAttributeDetectionFn({ data: input }),
    onSuccess: setPreviewResult,
    onError: (e) =>
      toastError(
        e,
        intl.formatMessage({
          id: 'admin.settings.dataFields.conversation.testFailed',
          defaultMessage: 'Failed to test detection',
        })
      ),
  })

  /** Fills description + per-option descriptions from a draft result, matching
   *  options by their (trimmed) label — only filled options are touched. */
  const applyDraft = (draft: {
    attributeDescription: string
    options: { label: string; description: string }[]
  }) => {
    setDescription(draft.attributeDescription)
    setOptions((prev) =>
      prev.map((o) => {
        const trimmed = o.label.trim()
        if (!trimmed) return o
        const match = draft.options.find((r) => r.label === trimmed)
        return match ? { ...o, description: match.description } : o
      })
    )
  }

  const handleDraftDescriptions = async () => {
    if (filledOptions.length === 0) return
    const draft = await draftDescriptions.mutateAsync({
      label: label.trim() || 'Untitled attribute',
      optionLabels: filledOptions.map((o) => o.label.trim()),
    })
    const hasExisting =
      description.trim().length > 0 || filledOptions.some((o) => o.description.trim().length > 0)
    if (hasExisting) {
      setPendingDraft(draft)
    } else {
      applyDraft(draft)
    }
  }

  const handleTestDetection = async () => {
    if (!sampleMessage.trim() || filledOptions.length === 0) return
    await previewDetection.mutateAsync({
      definition: {
        key: key.trim() || undefined,
        label: label.trim() || 'Untitled attribute',
        description: description.trim() || undefined,
        options: filledOptions.map((o) => ({
          id: o.id,
          label: o.label.trim(),
          description: o.description.trim() || undefined,
        })),
      },
      sampleMessage,
    })
  }
  const hasOtherFallback = filledOptions.some((o) => OTHER_FALLBACK_PATTERN.test(o.label))
  const showOtherHint =
    aiDetect && supportsAiDetect(fieldType) && !hasOtherFallback && !otherHintDismissed
  const canSubmit =
    key.trim().length > 0 &&
    label.trim().length > 0 &&
    (!isSelectType(fieldType) || filledOptions.length > 0)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    await onSubmit({
      key,
      label,
      description,
      fieldType,
      options: isSelectType(fieldType) ? filledOptions : [],
      requiredToClose,
      sourceHint,
      aiDetect: supportsAiDetect(fieldType) ? aiDetect : false,
      detectOnClose: supportsAiDetect(fieldType) ? aiDetect && detectOnClose : false,
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {isEditing
              ? intl.formatMessage({
                  id: 'admin.settings.dataFields.scalar.editTitle',
                  defaultMessage: 'Edit attribute',
                })
              : intl.formatMessage({
                  id: 'admin.settings.dataFields.conversation.createTitle',
                  defaultMessage: 'New conversation attribute',
                })}
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="conv-attr-key">
              <FormattedMessage
                id="admin.settings.dataFields.conversation.key"
                defaultMessage="Key"
              />
            </Label>
            <Input
              id="conv-attr-key"
              value={key}
              onChange={(e) => setKey(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'))}
              placeholder="issue_type"
              dir="ltr"
              disabled={isEditing}
              className={isEditing ? 'text-muted-foreground' : ''}
              required
            />
            {!isEditing && (
              <p className="text-[11px] text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.dataFields.scalar.keyRules"
                  defaultMessage="Lowercase letters, numbers, underscores only. Cannot be changed after creation."
                />
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="conv-attr-label">
              <FormattedMessage
                id="admin.settings.dataFields.scalar.displayLabel"
                defaultMessage="Display label"
              />
            </Label>
            <Input
              id="conv-attr-label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={intl.formatMessage({
                id: 'admin.settings.dataFields.conversation.labelPlaceholder',
                defaultMessage: 'Issue type',
              })}
              required
            />
          </div>

          <div className="space-y-1.5">
            <Label>
              <FormattedMessage id="admin.settings.dataFields.scalar.type" defaultMessage="Type" />
            </Label>
            <Select
              value={fieldType}
              onValueChange={(v) => setFieldType(v as FieldType)}
              disabled={isEditing}
            >
              <SelectTrigger className={isEditing ? 'text-muted-foreground' : ''}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {FIELD_TYPES.map((t) => (
                  <SelectItem key={t.value} value={t.value}>
                    {intl.formatMessage(t.label)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {isEditing && (
              <p className="text-[11px] text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.dataFields.conversation.typeFixed"
                  defaultMessage="The type is fixed after creation."
                />
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="conv-attr-desc">
              <FormattedMessage
                id="admin.settings.dataFields.scalar.descriptionLabel"
                defaultMessage="Description <muted>(optional)</muted>"
                values={{
                  muted: (chunks) => (
                    <span className="text-muted-foreground font-normal">{chunks}</span>
                  ),
                }}
              />
            </Label>
            <Textarea
              id="conv-attr-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={intl.formatMessage({
                id: 'admin.settings.dataFields.conversation.descriptionPlaceholder',
                defaultMessage: 'What this attribute captures. Also guides AI detection.',
              })}
              rows={2}
              className="resize-none text-sm"
            />
            {aiDetect && supportsAiDetect(fieldType) && (
              <p className="text-[11px] text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.dataFields.conversation.promptHint"
                  defaultMessage="This is the whole prompt Quackback AI sees, so be explicit: when the value applies, when it does not, and typical customer phrasing. Example: {example}"
                  values={{
                    example: intl.formatMessage({
                      id: 'admin.settings.dataFields.conversation.promptExample',
                      defaultMessage: `"Applies when the customer reports being charged the wrong amount. Does not apply to general billing questions. Customers usually say things like 'double charged' or 'wrong price'."`,
                    }),
                  }}
                />
              </p>
            )}
          </div>

          {isSelectType(fieldType) && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label>
                  <FormattedMessage
                    id="admin.settings.dataFields.conversation.options"
                    defaultMessage="Options"
                  />
                </Label>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                  disabled={filledOptions.length === 0 || draftDescriptions.isPending}
                  onClick={handleDraftDescriptions}
                  title={intl.formatMessage({
                    id: 'admin.settings.dataFields.conversation.draftTitle',
                    defaultMessage: 'Fill descriptions from the option labels using AI',
                  })}
                >
                  <SparklesIcon className="h-3 w-3" />
                  {draftDescriptions.isPending
                    ? intl.formatMessage({
                        id: 'admin.settings.dataFields.conversation.drafting',
                        defaultMessage: 'Drafting…',
                      })
                    : intl.formatMessage({
                        id: 'admin.settings.dataFields.conversation.draft',
                        defaultMessage: 'Draft descriptions',
                      })}
                </Button>
              </div>
              {pendingDraft && (
                <div className="flex items-center justify-between gap-2 rounded-md border border-warning/20 bg-warning/10 px-2.5 py-2">
                  <p className="text-[11px] text-warning">
                    <FormattedMessage
                      id="admin.settings.dataFields.conversation.overwriteWarning"
                      defaultMessage="This will overwrite existing descriptions."
                    />
                  </p>
                  <div className="flex shrink-0 gap-1">
                    <Button
                      type="button"
                      size="sm"
                      className="h-6 px-2 text-[11px]"
                      onClick={() => {
                        applyDraft(pendingDraft)
                        setPendingDraft(null)
                      }}
                    >
                      <FormattedMessage
                        id="admin.settings.dataFields.conversation.overwrite"
                        defaultMessage="Overwrite"
                      />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-[11px]"
                      onClick={() => setPendingDraft(null)}
                    >
                      <FormattedMessage
                        id="admin.settings.dataFields.scalar.cancel"
                        defaultMessage="Cancel"
                      />
                    </Button>
                  </div>
                </div>
              )}
              <div className="space-y-2">
                {options.map((option, i) => (
                  <div key={option.id ?? `new-${i}`} className="flex items-start gap-1.5">
                    <div className="flex-1 space-y-1">
                      <Input
                        value={option.label}
                        onChange={(e) => updateOption(i, { label: e.target.value })}
                        placeholder={intl.formatMessage({
                          id: 'admin.settings.dataFields.conversation.optionLabel',
                          defaultMessage: 'Option label',
                        })}
                        className="h-8 text-sm"
                      />
                      <Input
                        value={option.description}
                        onChange={(e) => updateOption(i, { description: e.target.value })}
                        placeholder={intl.formatMessage({
                          id: 'admin.settings.dataFields.conversation.optionDescription',
                          defaultMessage: 'Description (optional, guides AI detection)',
                        })}
                        className="h-8 text-xs"
                      />
                    </div>
                    {/* Saved options can only be renamed: stored values
                        reference their ids, so removal is not offered. */}
                    {option.id === undefined && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-8 px-2 text-muted-foreground hover:text-destructive"
                        onClick={() => setOptions((prev) => prev.filter((_, j) => j !== i))}
                        title={intl.formatMessage({
                          id: 'admin.settings.dataFields.conversation.removeOption',
                          defaultMessage: 'Remove option',
                        })}
                      >
                        <XMarkIcon className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                ))}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1 text-xs"
                  onClick={() => setOptions((prev) => [...prev, { label: '', description: '' }])}
                >
                  <PlusIcon className="h-3 w-3" />{' '}
                  <FormattedMessage
                    id="admin.settings.dataFields.conversation.addOption"
                    defaultMessage="Add option"
                  />
                </Button>
              </div>
              {isEditing && (
                <p className="text-[11px] text-muted-foreground">
                  <FormattedMessage
                    id="admin.settings.dataFields.conversation.optionsLocked"
                    defaultMessage="Existing options can be renamed but not removed, because stored values reference them."
                  />
                </p>
              )}
              {showOtherHint && (
                <div className="flex items-start justify-between gap-2 rounded-md border border-warning/20 bg-warning/10 px-2.5 py-2">
                  <p className="text-[11px] text-warning">
                    <FormattedMessage
                      id="admin.settings.dataFields.conversation.otherHint"
                      defaultMessage='Consider adding an "Other" or "Uncategorized" option so classification never comes back empty when nothing else fits.'
                    />
                  </p>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-5 shrink-0 px-1 text-warning"
                    onClick={() => setOtherHintDismissed(true)}
                    title={intl.formatMessage({
                      id: 'admin.settings.dataFields.conversation.dismiss',
                      defaultMessage: 'Dismiss',
                    })}
                  >
                    <XMarkIcon className="h-3 w-3" />
                  </Button>
                </div>
              )}
            </div>
          )}

          {supportsAiDetect(fieldType) && (
            <SettingRows>
              <SettingRow
                label={intl.formatMessage({
                  id: 'admin.settings.dataFields.conversation.aiDetect',
                  defaultMessage: 'Let AI detect this attribute',
                })}
                description={intl.formatMessage({
                  id: 'admin.settings.dataFields.conversation.aiDetectDescription',
                  defaultMessage: 'Quackback AI classifies conversations it participates in.',
                })}
                htmlFor="attr-ai-detect"
                control={
                  <Switch id="attr-ai-detect" checked={aiDetect} onCheckedChange={setAiDetect} />
                }
              />
              {aiDetect && (
                <SettingRow
                  label={intl.formatMessage({
                    id: 'admin.settings.dataFields.conversation.recheck',
                    defaultMessage: 'Re-check on close',
                  })}
                  description={intl.formatMessage({
                    id: 'admin.settings.dataFields.conversation.recheckDescription',
                    defaultMessage: 'Runs once more when a teammate closes the conversation.',
                  })}
                  htmlFor="attr-detect-on-close"
                  control={
                    <Switch
                      id="attr-detect-on-close"
                      checked={detectOnClose}
                      onCheckedChange={setDetectOnClose}
                    />
                  }
                />
              )}
            </SettingRows>
          )}

          {aiDetect && supportsAiDetect(fieldType) && (
            <div className="space-y-2 rounded-md border border-border/50 px-3 py-2">
              <div>
                <p className="text-sm font-medium">
                  <FormattedMessage
                    id="admin.settings.dataFields.conversation.testDetection"
                    defaultMessage="Test detection"
                  />
                </p>
                <p className="text-[11px] text-muted-foreground">
                  <FormattedMessage
                    id="admin.settings.dataFields.conversation.testDetectionHint"
                    defaultMessage="Paste a sample customer message to preview what Quackback AI would detect."
                  />
                </p>
              </div>
              <Textarea
                value={sampleMessage}
                onChange={(e) => setSampleMessage(e.target.value)}
                placeholder={intl.formatMessage({
                  id: 'admin.settings.dataFields.conversation.samplePlaceholder',
                  defaultMessage: 'e.g. I was charged twice for my subscription this month.',
                })}
                rows={2}
                className="resize-none text-sm"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 gap-1 text-xs"
                disabled={
                  !sampleMessage.trim() || filledOptions.length === 0 || previewDetection.isPending
                }
                onClick={handleTestDetection}
              >
                <SparklesIcon className="h-3 w-3" />
                {previewDetection.isPending
                  ? intl.formatMessage({
                      id: 'admin.settings.dataFields.conversation.testing',
                      defaultMessage: 'Testing…',
                    })
                  : intl.formatMessage({
                      id: 'admin.settings.dataFields.conversation.testDetection',
                      defaultMessage: 'Test detection',
                    })}
              </Button>
              {previewResult && (
                <div className="rounded-md bg-muted/50 px-2.5 py-2 text-xs">
                  <p className="font-medium text-foreground" dir="auto">
                    {previewResult.optionLabel ??
                      intl.formatMessage({
                        id: 'admin.settings.dataFields.conversation.noOption',
                        defaultMessage: 'No option applies',
                      })}
                  </p>
                  <p className="mt-0.5 text-muted-foreground" dir="auto">
                    {previewResult.reasoning}
                  </p>
                </div>
              )}
            </div>
          )}

          {isEditing && initialValues?.aiDetect && initialValues?.key && (
            <AttributeValueCountsBreakdown attributeKey={initialValues.key} />
          )}

          <SettingRows>
            <SettingRow
              label={intl.formatMessage({
                id: 'admin.settings.dataFields.conversation.requiredToClose',
                defaultMessage: 'Required to close',
              })}
              description={intl.formatMessage({
                id: 'admin.settings.dataFields.conversation.requiredToCloseDescription',
                defaultMessage:
                  'Teammates must fill this before closing a conversation. Automations are exempt.',
              })}
              htmlFor="attr-required-to-close"
              control={
                <Switch
                  id="attr-required-to-close"
                  checked={requiredToClose}
                  onCheckedChange={setRequiredToClose}
                />
              }
            />
          </SettingRows>

          <div className="space-y-1.5">
            <Label>
              <FormattedMessage
                id="admin.settings.dataFields.conversation.usuallySetBy"
                defaultMessage="Usually set by <muted>(optional)</muted>"
                values={{
                  muted: (chunks) => (
                    <span className="text-muted-foreground font-normal">{chunks}</span>
                  ),
                }}
              />
            </Label>
            <Select value={sourceHint} onValueChange={setSourceHint}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">
                  <FormattedMessage
                    id="admin.settings.dataFields.conversation.noHint"
                    defaultMessage="No hint"
                  />
                </SelectItem>
                {SOURCE_HINTS.map((s) => (
                  <SelectItem key={s.value} value={s.value}>
                    {intl.formatMessage(s.label)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isPending}
            >
              <FormattedMessage
                id="admin.settings.dataFields.scalar.cancel"
                defaultMessage="Cancel"
              />
            </Button>
            <Button type="submit" disabled={!canSubmit || isPending}>
              {isPending
                ? intl.formatMessage({
                    id: 'admin.settings.dataFields.scalar.saving',
                    defaultMessage: 'Saving…',
                  })
                : isEditing
                  ? intl.formatMessage({
                      id: 'admin.settings.dataFields.scalar.saveChanges',
                      defaultMessage: 'Save changes',
                    })
                  : intl.formatMessage({
                      id: 'admin.settings.dataFields.scalar.create',
                      defaultMessage: 'Create attribute',
                    })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function ConversationAttributesList() {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const registryQuery = useSuspenseQuery(conversationAttributeQueries.registry())
  const attributes = registryQuery.data

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ['admin', 'conversation-attributes'] })

  const createAttr = useMutation({
    mutationFn: (input: Parameters<typeof createConversationAttributeFn>[0]['data']) =>
      createConversationAttributeFn({ data: input }),
    onSuccess: invalidate,
    onError: (e) =>
      toastError(
        e,
        intl.formatMessage({
          id: 'admin.settings.dataFields.conversation.createFailed',
          defaultMessage: 'Failed to create attribute',
        })
      ),
  })
  const updateAttr = useMutation({
    mutationFn: (input: Parameters<typeof updateConversationAttributeFn>[0]['data']) =>
      updateConversationAttributeFn({ data: input }),
    onSuccess: invalidate,
    onError: (e) =>
      toastError(
        e,
        intl.formatMessage({
          id: 'admin.settings.dataFields.conversation.updateFailed',
          defaultMessage: 'Failed to update attribute',
        })
      ),
  })
  // The views and workflows that use the field change with it.
  const invalidateUsers = () =>
    Promise.all([
      invalidate(),
      queryClient.invalidateQueries({ queryKey: workflowKeys.all() }),
      queryClient.invalidateQueries({ queryKey: conversationKeys.agentViews() }),
    ])
  const archiveAttr = useMutation({
    mutationFn: (id: ConversationAttributeId) => archiveConversationAttributeFn({ data: { id } }),
    onSuccess: invalidateUsers,
    onError: (e) =>
      toastError(
        e,
        intl.formatMessage({
          id: 'admin.settings.dataFields.conversation.archiveFailed',
          defaultMessage: 'Failed to archive attribute',
        })
      ),
  })
  const restoreAttr = useMutation({
    mutationFn: (id: ConversationAttributeId) => restoreConversationAttributeFn({ data: { id } }),
    onSuccess: invalidateUsers,
    onError: (e) =>
      toastError(
        e,
        intl.formatMessage({
          id: 'admin.settings.dataFields.conversation.restoreFailed',
          defaultMessage: 'Failed to restore attribute',
        })
      ),
  })

  const [createOpen, setCreateOpen] = useState(false)
  const [editTarget, setEditTarget] = useState<ConversationAttributeItem | null>(null)
  const [archiveTarget, setArchiveTarget] = useState<ConversationAttributeItem | null>(null)

  const handleCreate = async (values: AttributeFormValues) => {
    await createAttr.mutateAsync({
      key: values.key,
      label: values.label,
      description: values.description || undefined,
      fieldType: values.fieldType,
      options: isSelectType(values.fieldType)
        ? values.options.map((o) => ({
            label: o.label.trim(),
            description: o.description.trim() || undefined,
          }))
        : undefined,
      requiredToClose: values.requiredToClose,
      sourceHint:
        values.sourceHint === 'none'
          ? undefined
          : (values.sourceHint as 'ai' | 'workflow' | 'agent'),
      aiDetect: values.aiDetect,
      detectOnClose: values.detectOnClose,
    })
    setCreateOpen(false)
  }

  const handleUpdate = async (values: AttributeFormValues) => {
    if (!editTarget) return
    await updateAttr.mutateAsync({
      id: editTarget.id,
      label: values.label,
      description: values.description || null,
      options: isSelectType(values.fieldType)
        ? values.options.map((o) => ({
            id: o.id,
            label: o.label.trim(),
            description: o.description.trim() || undefined,
          }))
        : undefined,
      requiredToClose: values.requiredToClose,
      sourceHint:
        values.sourceHint === 'none' ? null : (values.sourceHint as 'ai' | 'workflow' | 'agent'),
      aiDetect: values.aiDetect,
      detectOnClose: values.detectOnClose,
    })
    setEditTarget(null)
  }

  const handleArchive = async () => {
    if (!archiveTarget) return
    await archiveAttr.mutateAsync(archiveTarget.id)
    setArchiveTarget(null)
  }

  const typeWord = (fieldType: string) => {
    const message = FIELD_TYPES.find((t) => t.value === fieldType)?.label
    return message ? intl.formatMessage(message) : fieldType
  }
  const usuallyWord = (hint: string) => {
    const message = SOURCE_HINTS.find((h) => h.value === hint)?.usually
    return message
      ? intl.formatMessage(message)
      : intl.formatMessage(
          {
            id: 'admin.settings.dataFields.conversation.usuallyOther',
            defaultMessage: 'Usually set by {hint}',
          },
          { hint }
        )
  }

  const live = attributes.filter((a) => !a.archivedAt)
  const archived = attributes.filter((a) => !!a.archivedAt)

  const items: AttributeListItem[] = [...live, ...archived].map((attr) => {
    const isArchived = !!attr.archivedAt
    return {
      id: attr.id,
      label: attr.label,
      attrKey: attr.key,
      typeLabel: typeWord(attr.fieldType),
      description: attr.description,
      muted: isArchived,
      badges: (
        <>
          {attr.sourceHint && attr.sourceHint !== 'ai' && (
            <span className="text-[13px] font-normal text-muted-foreground">
              {usuallyWord(attr.sourceHint)}
            </span>
          )}
          {(attr.aiDetect || attr.sourceHint === 'ai') && (
            <Badge
              variant="secondary"
              size="sm"
              title={
                !attr.aiDetect
                  ? intl.formatMessage(WORDS.usuallyAi)
                  : attr.detectOnClose
                    ? intl.formatMessage({
                        id: 'admin.settings.dataFields.conversation.aiClassifiesRecheck',
                        defaultMessage:
                          'Quackback AI classifies this attribute and re-checks on close',
                      })
                    : intl.formatMessage({
                        id: 'admin.settings.dataFields.conversation.aiClassifies',
                        defaultMessage: 'Quackback AI classifies this attribute',
                      })
              }
            >
              <FormattedMessage
                id="admin.settings.dataFields.conversation.sourceAi"
                defaultMessage="AI"
              />
            </Badge>
          )}
          {attr.requiredToClose && (
            <Badge variant="outline" size="sm">
              <FormattedMessage
                id="admin.settings.dataFields.conversation.requiredToClose"
                defaultMessage="Required to close"
              />
            </Badge>
          )}
          {isArchived && (
            <Badge variant="secondary" size="sm">
              <FormattedMessage
                id="admin.settings.dataFields.conversation.archived"
                defaultMessage="Archived"
              />
            </Badge>
          )}
        </>
      ),
      actions: isArchived
        ? [
            {
              label: intl.formatMessage({
                id: 'admin.settings.dataFields.conversation.restore',
                defaultMessage: 'Restore',
              }),
              onSelect: () => restoreAttr.mutate(attr.id),
            },
          ]
        : [
            {
              label: intl.formatMessage({
                id: 'admin.settings.dataFields.scalar.edit',
                defaultMessage: 'Edit',
              }),
              onSelect: () => setEditTarget(attr),
            },
            {
              label: intl.formatMessage({
                id: 'admin.settings.dataFields.conversation.archive',
                defaultMessage: 'Archive',
              }),
              onSelect: () => setArchiveTarget(attr),
            },
          ],
    }
  })

  return (
    <AttributeList
      items={items}
      onNew={() => setCreateOpen(true)}
      emptyDescription={intl.formatMessage({
        id: 'admin.settings.dataFields.conversation.emptyDescription',
        defaultMessage: 'Capture structured data on conversations and tickets.',
      })}
    >
      <AttributeFormDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onSubmit={handleCreate}
        isPending={createAttr.isPending}
      />

      <AttributeFormDialog
        open={!!editTarget}
        onOpenChange={(open) => !open && setEditTarget(null)}
        initialValues={
          editTarget
            ? {
                id: editTarget.id,
                key: editTarget.key,
                label: editTarget.label,
                description: editTarget.description ?? '',
                fieldType: editTarget.fieldType as FieldType,
                options: (editTarget.options ?? []).map((o) => ({
                  id: o.id,
                  label: o.label,
                  description: o.description ?? '',
                })),
                requiredToClose: editTarget.requiredToClose,
                sourceHint: editTarget.sourceHint ?? 'none',
                aiDetect: editTarget.aiDetect,
                detectOnClose: editTarget.detectOnClose,
              }
            : undefined
        }
        onSubmit={handleUpdate}
        isPending={updateAttr.isPending}
      />

      {archiveTarget && (
        <Suspense fallback={null}>
          <ArchiveFieldDialog
            field={archiveTarget.id}
            loadUsage={() => conversationAttributeUsageFn({ data: { key: archiveTarget.key } })}
            onClose={() => setArchiveTarget(null)}
            title={intl.formatMessage(
              {
                id: 'admin.settings.dataFields.conversation.archiveTitle',
                defaultMessage: 'Archive "{label}"?',
              },
              { label: archiveTarget.label }
            )}
            description={intl.formatMessage({
              id: 'admin.settings.dataFields.conversation.archiveDescription',
              defaultMessage:
                'Archived attributes disappear from pickers and the inbox editor. Stored values are kept and the key stays reserved. You can restore it at any time.',
            })}
            confirmLabel={intl.formatMessage({
              id: 'admin.settings.dataFields.conversation.archiveConfirm',
              defaultMessage: 'Archive attribute',
            })}
            isPending={archiveAttr.isPending}
            onConfirm={handleArchive}
          />
        </Suspense>
      )}
    </AttributeList>
  )
}
