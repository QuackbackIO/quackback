import { useRef, useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { useQuery } from '@tanstack/react-query'
import { PlusIcon } from '@heroicons/react/24/outline'
import { toast } from 'sonner'
import type { MacroId } from '@quackback/ids'
import type { MacroAction, MacroScope } from '@/lib/shared/db-types'
import { useCreateMacro, useUpdateMacro } from '@/lib/client/mutations/macros'
import { fetchConversationTagsFn } from '@/lib/server/functions/conversation-tags'
import { conversationAttributeQueries } from '@/lib/client/queries/conversation-attributes'
import { useAdminTeamMembers } from '@/lib/client/hooks/use-team-members'
import { useInboxTeams } from '@/lib/client/queries/inbox-teams'
import { MACRO_VARIABLES } from '@/lib/shared/conversation/macros'
import { errorText } from '@/lib/client/error-text'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { MacroActionRow } from './macro-action-row'
import { SCOPE_LABELS, defaultAction } from './macro-words'

export interface MacroRow {
  id: MacroId
  name: string
  body: string
  scope: MacroScope
  actions: MacroAction[]
}

/**
 * The dialog that creates or edits a macro: name, scope, a body with a
 * variables helper row, and a builder for the bundled actions.
 */
export function MacroEditorDialog({
  macro,
  onClose,
}: {
  macro: MacroRow | null
  onClose: () => void
}) {
  const intl = useIntl()
  const create = useCreateMacro()
  const update = useUpdateMacro()
  const bodyRef = useRef<HTMLTextAreaElement>(null)
  const [name, setName] = useState(macro?.name ?? '')
  const [scope, setScope] = useState<MacroScope>(macro?.scope ?? 'support')
  const [body, setBody] = useState(macro?.body ?? '')
  const [actions, setActions] = useState<MacroAction[]>(macro?.actions ?? [])

  const { data: members } = useAdminTeamMembers()
  const { data: tags } = useQuery({
    queryKey: ['admin', 'conversation-tags', 'all'],
    queryFn: () => fetchConversationTagsFn(),
    staleTime: 60_000,
  })
  const { data: teams } = useInboxTeams()
  const { data: attributeDefs } = useQuery(conversationAttributeQueries.live())

  const saving = create.isPending || update.isPending

  function insertVariable(variable: string) {
    const el = bodyRef.current
    const token = `{${variable}}`
    if (!el) {
      setBody((b) => b + token)
      return
    }
    const start = el.selectionStart ?? body.length
    const end = el.selectionEnd ?? body.length
    setBody(body.slice(0, start) + token + body.slice(end))
    requestAnimationFrame(() => {
      el.focus()
      const cursor = start + token.length
      el.setSelectionRange(cursor, cursor)
    })
  }

  function updateAction(index: number, next: MacroAction) {
    setActions((prev) => prev.map((a, i) => (i === index ? next : a)))
  }

  function save() {
    const trimmedName = name.trim()
    if (!trimmedName || !body.trim()) {
      toast.error(
        intl.formatMessage({
          id: 'admin.settings.macros.editor.required',
          defaultMessage: 'Name and body are required',
        })
      )
      return
    }
    // Drop rows the admin left unfilled (no agent/tag/attribute chosen).
    const cleanedActions = actions.filter((a) => {
      if (a.type === 'assign_agent') return Boolean(a.principalId)
      if (a.type === 'assign_team') return Boolean(a.teamId)
      if (a.type === 'add_tag') return Boolean(a.tagId)
      if (a.type === 'set_attribute') return Boolean(a.key)
      return true
    })
    const input = { name: trimmedName, body, scope, actions: cleanedActions }
    const opts = {
      onSuccess: () => {
        toast.success(
          macro
            ? intl.formatMessage({
                id: 'admin.settings.macros.editor.updated',
                defaultMessage: 'Macro updated',
              })
            : intl.formatMessage({
                id: 'admin.settings.macros.editor.created',
                defaultMessage: 'Macro created',
              })
        )
        onClose()
      },
      onError: (error: unknown) =>
        toast.error(
          errorText(
            error,
            intl.formatMessage({
              id: 'admin.settings.macros.editor.saveFailed',
              defaultMessage: 'Failed to save macro',
            })
          )
        ),
    }
    if (macro) update.mutate({ id: macro.id, ...input }, opts)
    else create.mutate(input, opts)
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {macro ? (
              <FormattedMessage
                id="admin.settings.macros.editor.editTitle"
                defaultMessage="Edit macro"
              />
            ) : (
              <FormattedMessage
                id="admin.settings.macros.editor.newTitle"
                defaultMessage="New macro"
              />
            )}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="macro-name">
              <FormattedMessage id="admin.settings.macros.editor.name" defaultMessage="Name" />
            </Label>
            <Input
              id="macro-name"
              dir="auto"
              className="typed-field"
              value={name}
              maxLength={80}
              placeholder={intl.formatMessage({
                id: 'admin.settings.macros.editor.namePlaceholder',
                defaultMessage: 'e.g. Password reset',
              })}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label>
              <FormattedMessage id="admin.settings.macros.editor.scope" defaultMessage="Scope" />
            </Label>
            <Select value={scope} onValueChange={(v) => setScope(v as MacroScope)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(['support', 'feedback', 'both'] as const).map((value) => (
                  <SelectItem key={value} value={value}>
                    {intl.formatMessage(SCOPE_LABELS[value])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="macro-body">
              <FormattedMessage id="admin.settings.macros.editor.body" defaultMessage="Body" />
            </Label>
            <Textarea
              id="macro-body"
              ref={bodyRef}
              dir="auto"
              className="typed-field"
              value={body}
              maxLength={4000}
              rows={4}
              placeholder={intl.formatMessage(
                {
                  id: 'admin.settings.macros.editor.bodyPlaceholder',
                  defaultMessage: 'Hi {variable}, thanks for reaching out…',
                },
                { variable: '{firstName}' }
              )}
              onChange={(e) => setBody(e.target.value)}
            />
            <div className="flex flex-wrap gap-1">
              <span className="text-[11px] text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.macros.editor.insert"
                  defaultMessage="Insert:"
                />
              </span>
              {MACRO_VARIABLES.map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => insertVariable(v)}
                  className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-muted/70"
                  dir="ltr"
                >
                  {`{${v}}`}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <Label>
              <FormattedMessage
                id="admin.settings.macros.editor.actions"
                defaultMessage="Actions"
              />
            </Label>
            {actions.length === 0 && (
              <p className="text-xs text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.macros.editor.noActions"
                  defaultMessage="No actions. The macro just inserts its text."
                />
              </p>
            )}
            {actions.map((action, i) => (
              <MacroActionRow
                key={i}
                action={action}
                onChange={(next) => updateAction(i, next)}
                onRemove={() => setActions((prev) => prev.filter((_, idx) => idx !== i))}
                members={(members ?? []).map((m) => ({ id: m.id, name: m.name }))}
                teams={(teams ?? []).map((t) => ({ id: t.id, name: t.name }))}
                tags={(tags ?? []).map((t) => ({ id: t.id, name: t.name }))}
                attributeDefs={attributeDefs ?? []}
              />
            ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setActions((prev) => [...prev, defaultAction('assign_agent')])}
            >
              <PlusIcon className="h-4 w-4" />{' '}
              <FormattedMessage
                id="admin.settings.macros.editor.addAction"
                defaultMessage="Add action"
              />
            </Button>
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
          </Button>
          <Button type="button" onClick={save} disabled={saving}>
            {macro ? (
              <FormattedMessage id="admin.settings.macros.editor.save" defaultMessage="Save" />
            ) : (
              <FormattedMessage id="admin.settings.macros.editor.create" defaultMessage="Create" />
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
