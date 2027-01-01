'use client'

import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CheckIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline'
import { INTEGRATION_ICON_MAP } from '@/components/icons/integration-icons'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogHeader,
  DialogFooter,
} from '@/components/ui/dialog'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { toastError } from '@/lib/client/error-notice'
import { useDebouncedValue } from '@/lib/client/hooks/use-debounced-value'
import type { LinkableTrackerDTO } from '@/lib/server/integrations/manual-links'
import type { RemoteItemMatch } from '@/lib/server/integrations/types'
import { trackerNoun } from '@/lib/shared/tracker-words'
import { words, itemWords } from './words'

type Target = Pick<LinkableTrackerDTO, 'integrationType' | 'scope'>

export interface LinkedItemActions {
  sourceId: string
  title: string
  trackers: LinkableTrackerDTO[]
  onCreate: (input: Target & { title: string }) => Promise<{ state: string }>
  onSearch: (input: Target & { query: string }) => Promise<RemoteItemMatch[]>
  onLink: (input: Target & { issue: string }) => Promise<{ externalDisplayId: string | null }>
}

interface DialogProps extends LinkedItemActions {
  heading: string
  onClose: () => void
  onAdded: (pendingTracker?: string) => void
}

export function LinkedItemDialog({
  sourceId,
  trackers,
  title,
  onCreate,
  onSearch,
  onLink,
  heading,
  onClose,
  onAdded,
}: DialogProps) {
  const intl = useOptionalIntl()
  const [choice, setChoice] = useState(trackers.length === 1 ? trackers[0]?.scope : undefined)
  const selected = trackers.find((t) => t.scope === choice)
  const [existing, setExisting] = useState(false)
  const [draft, setDraft] = useState(title.slice(0, 200))
  const [reference, setReference] = useState('')
  const [match, setMatch] = useState<RemoteItemMatch>()
  const query = useDebouncedValue(reference.trim(), 300)
  const { item, items, capital } = itemWords(intl, trackerNoun(selected?.integrationType ?? ''))
  const linking = selected?.canLink && (existing || !selected.canCreate)
  const canSearch = Boolean(
    selected?.destination &&
    linking &&
    !match &&
    query &&
    query.length <= 160 &&
    !/^https?:/i.test(query) &&
    query === reference.trim()
  )
  const search = useQuery({
    queryKey: ['tracker-search', sourceId, selected?.integrationType, choice, query],
    queryFn: () =>
      onSearch({ integrationType: selected!.integrationType, scope: selected!.scope, query }),
    enabled: canSearch,
    retry: false,
    staleTime: 10_000,
    gcTime: 30_000,
  })
  const submit = useMutation({
    mutationFn: async () => {
      if (!selected?.destination) return
      const target = { integrationType: selected.integrationType, scope: selected.scope }
      if (linking) {
        const issue = match?.externalId ?? reference.trim()
        const result = await onLink({ ...target, issue })
        toast.success(
          intl.formatMessage(words.linked, {
            item: capital,
            key: result.externalDisplayId ?? issue,
          })
        )
        onAdded()
      } else {
        const { state } = await onCreate({ ...target, title: draft.trim() })
        const queued = ['queued', 'running', 'retry_wait'].includes(state)
        if (queued) toast.message(intl.formatMessage(words.queued, { item: capital }))
        else toast.message(intl.formatMessage(words.review))
        onAdded(queued ? target.integrationType : undefined)
      }
    },
    onError: (error) => toastError(error, intl.formatMessage(words.failed)),
  })
  const searchLabel = intl.formatMessage(words.search, { tracker: selected?.name ?? '', items })
  const titleLabel = intl.formatMessage(words.title, { item: capital })
  const disabled =
    !selected?.destination || submit.isPending || !(linking ? reference : draft).trim()
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submit.isPending) onClose()
      }}
    >
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-md"
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>{heading}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            event.stopPropagation()
            if (!disabled) submit.mutate()
          }}
        >
          <fieldset className="space-y-4" disabled={submit.isPending}>
            <div className="grid grid-cols-2 gap-2">
              {trackers.map((tracker) => {
                const Icon = INTEGRATION_ICON_MAP[tracker.integrationType]
                const active = tracker.scope === choice
                // A tracker syncing several repositories offers each one.
                const shared = trackers.some(
                  (other) =>
                    other.integrationType === tracker.integrationType && other.scope !== tracker.scope
                )
                return (
                  <button
                    type="button"
                    key={tracker.scope}
                    aria-pressed={active}
                    className="flex min-w-0 items-center gap-2 rounded-lg border bg-card p-2.5 text-start text-sm font-medium hover:bg-muted/40 aria-pressed:border-primary aria-pressed:bg-primary/5"
                    onClick={() => {
                      setChoice(tracker.scope)
                      setReference('')
                      setMatch(undefined)
                    }}
                  >
                    {Icon && <Icon className="size-5 shrink-0" />}
                    <span className="truncate">
                      {shared && tracker.destination ? tracker.destination : tracker.name}
                    </span>
                    {active && <CheckIcon className="ms-auto size-4 text-primary" />}
                  </button>
                )
              })}
            </div>
            {selected && (
              <>
                {selected.canCreate && selected.canLink && (
                  <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
                    {[false, true].map((link) => (
                      <button
                        key={String(link)}
                        type="button"
                        aria-pressed={existing === link}
                        onClick={() => setExisting(link)}
                        className="rounded-md px-2 py-1.5 text-sm font-medium text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
                      >
                        {intl.formatMessage(link ? words.existing : words.new, { item })}
                      </button>
                    ))}
                  </div>
                )}
                {!selected.destination ? (
                  <p className="text-sm text-muted-foreground">
                    {intl.formatMessage(words.choose)}
                  </p>
                ) : (
                  <>
                    {linking ? (
                      <div className="space-y-2">
                        <label className="relative block">
                          <MagnifyingGlassIcon className="absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                          <Input
                            type="search"
                            aria-label={searchLabel}
                            placeholder={searchLabel}
                            className="ps-9"
                            value={reference}
                            maxLength={500}
                            onChange={(e) => {
                              setReference(e.target.value)
                              setMatch(undefined)
                            }}
                          />
                        </label>
                        {canSearch && search.data?.length ? (
                          <ul className="max-h-52 overflow-y-auto rounded-md border p-1">
                            {search.data.map((result) => (
                              <li key={result.externalId}>
                                <button
                                  className="flex w-full items-center gap-2 rounded px-2 py-2 text-start text-sm hover:bg-muted"
                                  type="button"
                                  onClick={() => {
                                    setMatch(result)
                                    setReference(result.displayId ?? result.externalId)
                                  }}
                                >
                                  <span className="max-w-[45%] shrink-0 truncate text-xs font-medium text-muted-foreground">
                                    {result.displayId ?? result.externalId}
                                  </span>
                                  <span className="truncate">{result.title}</span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p role="status" className="text-xs text-muted-foreground">
                            {match?.title ??
                              (canSearch && search.isSuccess
                                ? intl.formatMessage(words.empty, { items })
                                : intl.formatMessage(words.hint))}
                          </p>
                        )}
                      </div>
                    ) : (
                      <Input
                        aria-label={titleLabel}
                        placeholder={titleLabel}
                        maxLength={200}
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                      />
                    )}
                    <p className="truncate text-xs text-muted-foreground">
                      {selected.name} · {selected.destination}
                    </p>
                  </>
                )}
              </>
            )}
          </fieldset>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={submit.isPending} onClick={onClose}>
              {intl.formatMessage({ id: 'common.cancel', defaultMessage: 'Cancel' })}
            </Button>
            {selected && (
              <Button type="submit" disabled={disabled}>
                {intl.formatMessage(linking ? words.link : words.create, { item })}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
