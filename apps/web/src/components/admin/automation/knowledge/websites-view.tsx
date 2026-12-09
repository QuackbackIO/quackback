import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useIntl, type IntlShape } from 'react-intl'
import { toast } from 'sonner'
import { ArrowPathIcon, GlobeAltIcon } from '@heroicons/react/24/outline'
import { PlusIcon } from '@heroicons/react/16/solid'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { Alert } from '@/components/ui/alert'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RADIO_TILE_DOT, RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { getTimeAgo } from '@/components/ui/time-ago'
import { usePermission } from '@/lib/client/hooks/use-permission'
import {
  assistantKnowledgeKeys,
  assistantKnowledgeQueries,
} from '@/lib/client/queries/assistant-knowledge'
import {
  addWebSourceFn,
  deleteWebsiteFn,
  dismissWebsiteDropNoticeFn,
  setWebsiteAvailabilityFn,
  syncWebsiteFn,
  type listWebsiteDropNoticesFn,
} from '@/lib/server/functions/assistant-web-sources'
import { canChangeAiItem } from '@/lib/shared/ai-permissions'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { cn } from '@/lib/shared/utils'
import { AgentCopilotSwitches } from '../agent-copilot-switches'
import type { TrainingSectionHead } from '../training-sections'
import {
  defaultAvailability,
  heldAiPermissions,
  lockedSides,
  normalizeWebsiteAddress,
  pagePath,
  pathPrefixesToGlobs,
  type WebsiteFailureReason,
  type WebsiteRow,
} from './knowledge-library'
import {
  AvailabilityBadge,
  KnowledgeRow,
  ProblemBadge,
  RowMenu,
  type RowMenuItem,
} from './knowledge-row'

function failureLabel(intl: IntlShape, reason: WebsiteFailureReason): string {
  switch (reason) {
    case 'not_found':
      return intl.formatMessage({
        id: 'automation.knowledge.websites.failure.notFound',
        defaultMessage: 'Page not found',
      })
    case 'moved':
      return intl.formatMessage({
        id: 'automation.knowledge.websites.failure.moved',
        defaultMessage: 'Page moved',
      })
    case 'forbidden':
      return intl.formatMessage({
        id: 'automation.knowledge.websites.failure.forbidden',
        defaultMessage: 'Needs a sign-in',
      })
    case 'error':
      return intl.formatMessage({
        id: 'automation.knowledge.websites.failure.error',
        defaultMessage: 'Could not be read',
      })
    case 'http_error':
      return intl.formatMessage({
        id: 'automation.knowledge.websites.failure.httpError',
        defaultMessage: 'The site returned an error',
      })
    case 'not_html':
      return intl.formatMessage({
        id: 'automation.knowledge.websites.failure.notHtml',
        defaultMessage: 'Not a web page',
      })
    case 'no_text':
      return intl.formatMessage({
        id: 'automation.knowledge.websites.failure.noText',
        defaultMessage: 'No readable text',
      })
    case 'blocked':
      return intl.formatMessage({
        id: 'automation.knowledge.websites.failure.blocked',
        defaultMessage: 'Address not allowed',
      })
    default:
      return intl.formatMessage({
        id: 'automation.knowledge.websites.failure.unreachable',
        defaultMessage: 'Could not connect',
      })
  }
}

/** An add refused because another website already holds the page. */
type AlreadyAdded = Extract<
  Awaited<ReturnType<typeof addWebSourceFn>>,
  { ok: false; reason: 'already_added' }
>

/** A page address as the list names it: host and path, no trailing slash. */
function pageLabel(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`
  } catch {
    return url
  }
}

/** A website removed after its crawl found nothing new (the server's `listWebsiteDropNotices`). */
type DropNotice = Awaited<ReturnType<typeof listWebsiteDropNoticesFn>>[number]

/** Why a new website is gone: nothing new at its address, and who already has it. */
function dropNoticeText(intl: IntlShape, notice: DropNotice): string {
  if (notice.holder && notice.holder !== notice.site) {
    return intl.formatMessage(
      {
        id: 'automation.knowledge.websites.droppedHeldBy',
        defaultMessage:
          'Nothing new found at {site}, so it was not added. {holder} already covers it.',
      },
      { site: notice.site, holder: notice.holder }
    )
  }
  return intl.formatMessage(
    {
      id: 'automation.knowledge.websites.dropped',
      defaultMessage:
        'Nothing new found at {site}, so it was not added. It is already in this list.',
    },
    { site: notice.site }
  )
}

/** Where a page that is already added lives, and where to change who uses it. */
function alreadyAddedLabel(intl: IntlShape, { url, website }: AlreadyAdded): string {
  const page = pageLabel(url)
  if (website?.mode === 'site' && website.label !== page) {
    return intl.formatMessage(
      {
        id: 'automation.knowledge.websites.alreadyInSite',
        defaultMessage: '{page} is already part of {site}. Change who uses it there.',
      },
      { page, site: website.label }
    )
  }
  if (website) {
    return intl.formatMessage(
      {
        id: 'automation.knowledge.websites.alreadyAddedPage',
        defaultMessage: '{page} is already added. Change who uses it in the list.',
      },
      { page }
    )
  }
  return intl.formatMessage(
    {
      id: 'automation.knowledge.websites.alreadyAdded',
      defaultMessage: '{page} is already added.',
    },
    { page }
  )
}

/**
 * A website's page count and last sync. A website whose last crawl stopped
 * at its cap says so, so a missing page is not a mystery.
 */
function websiteMeta(intl: IntlShape, site: WebsiteRow): string {
  const ago = site.lastSyncedAt ? getTimeAgo(new Date(site.lastSyncedAt), intl.locale) : null
  if (site.pageLimit !== null) {
    return ago
      ? intl.formatMessage(
          {
            id: 'automation.knowledge.websites.cappedMeta',
            defaultMessage: 'Page limit reached ({count}) · synced {ago}',
          },
          { count: site.pageLimit, ago }
        )
      : intl.formatMessage(
          {
            id: 'automation.knowledge.websites.capped',
            defaultMessage: 'Page limit reached ({count})',
          },
          { count: site.pageLimit }
        )
  }
  return ago
    ? intl.formatMessage(
        {
          id: 'automation.knowledge.websites.meta',
          defaultMessage: '{count, plural, one {# page} other {# pages}} · synced {ago}',
        },
        { count: site.pageCount, ago }
      )
    : intl.formatMessage(
        {
          id: 'automation.knowledge.websites.pages',
          defaultMessage: '{count, plural, one {# page} other {# pages}}',
        },
        { count: site.pageCount }
      )
}

/**
 * Websites: the public pages Quackback AI answers from, one row per website.
 * A change to a website (who uses it, Sync now, deleting it) applies to every
 * one of its pages, so it takes the permission of every assistant the
 * website or any of its pages is on.
 */
export function WebsitesView({ head: sectionHead }: { head: TrainingSectionHead }) {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const canAgent = usePermission(PERMISSIONS.AI_CUSTOMER_MANAGE)
  const canCopilot = usePermission(PERMISSIONS.AI_TEAMMATE_MANAGE)
  const held = heldAiPermissions(canAgent, canCopilot)
  const websitesQuery = useQuery(assistantKnowledgeQueries.websites())
  const noticesQuery = useQuery(assistantKnowledgeQueries.websiteDropNotices())
  // A run removes a website and records its notice together: whenever the
  // list is read again after the page has it, so are the notices.
  const listReadAt = websitesQuery.dataUpdatedAt
  const firstListReadAt = useRef(listReadAt)
  useEffect(() => {
    if (firstListReadAt.current === 0) firstListReadAt.current = listReadAt
    if (listReadAt === firstListReadAt.current) return
    void queryClient.invalidateQueries({
      queryKey: assistantKnowledgeKeys.websiteDropNotices(),
    })
  }, [listReadAt, queryClient])
  const [adding, setAdding] = useState(false)
  const [usedByKey, setUsedByKey] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<WebsiteRow | null>(null)
  const [asking, setAsking] = useState<ReadonlySet<string>>(new Set())

  const head = {
    ...sectionHead,
    action: (
      <Button size="sm" onClick={() => setAdding(true)}>
        <PlusIcon className="size-4" aria-hidden="true" />
        {intl.formatMessage({
          id: 'automation.knowledge.websites.add',
          defaultMessage: 'Add website',
        })}
      </Button>
    ),
  }

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: assistantKnowledgeKeys.websites() })
  const websites = websitesQuery.data ?? []
  const canEdit = (site: WebsiteRow) =>
    site.id !== null && canChangeAiItem(held, site.availability, null)

  async function syncNow(id: string) {
    setAsking((prev) => new Set(prev).add(id))
    try {
      await syncWebsiteFn({ data: { id } })
      await refresh()
    } catch {
      toast.error(
        intl.formatMessage({
          id: 'automation.knowledge.websites.syncError',
          defaultMessage: "Couldn't start a sync.",
        })
      )
    } finally {
      setAsking((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
    }
  }

  async function dismissNotice(id: string) {
    try {
      await dismissWebsiteDropNoticeFn({ data: { id } })
    } catch {
      toast.error(
        intl.formatMessage({
          id: 'automation.knowledge.documents.dismissError',
          defaultMessage: 'This could not be dismissed.',
        })
      )
    }
    await queryClient.invalidateQueries({
      queryKey: assistantKnowledgeKeys.websiteDropNotices(),
    })
  }

  const dropNotices = noticesQuery.data ?? []
  const notices =
    dropNotices.length > 0 ? (
      <div data-testid="website-drop-notices" className="space-y-2">
        {dropNotices.map((notice) => (
          <Alert key={notice.id} role="status" className="flex items-center gap-3 py-2">
            <p className="min-w-0 flex-1">{dropNoticeText(intl, notice)}</p>
            <Button
              variant="ghost"
              size="sm"
              className="h-[26px] shrink-0 px-2"
              onClick={() => void dismissNotice(notice.id)}
            >
              {intl.formatMessage({
                id: 'automation.knowledge.documents.dismiss',
                defaultMessage: 'Dismiss',
              })}
            </Button>
          </Alert>
        ))}
      </div>
    ) : null

  async function confirmDelete() {
    if (!deleting?.id) return
    try {
      await deleteWebsiteFn({ data: { id: deleting.id } })
      setDeleting(null)
    } catch {
      toast.error(
        intl.formatMessage({
          id: 'automation.knowledge.library.deleteError',
          defaultMessage: 'This could not be deleted.',
        })
      )
    }
    await refresh()
  }

  let body
  if (websitesQuery.isError) {
    body = (
      <SettingsCard {...head}>
        {notices && <div className="mb-4">{notices}</div>}
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-sm text-destructive">
            {intl.formatMessage({
              id: 'automation.knowledge.library.loadError',
              defaultMessage: 'This list could not be loaded.',
            })}
          </p>
          <Button variant="outline" size="sm" onClick={() => void websitesQuery.refetch()}>
            {intl.formatMessage({ id: 'automation.agent.retry', defaultMessage: 'Try again' })}
          </Button>
        </div>
      </SettingsCard>
    )
  } else if (websitesQuery.isPending) {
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
  } else if (websites.length === 0) {
    body = (
      <SettingsCard {...head}>
        {notices && <div className="mb-4">{notices}</div>}
        <div
          data-testid="websites-empty"
          className="flex flex-col items-center justify-center rounded-xl border-[1.5px] border-dashed border-border px-4 py-11 text-center"
        >
          <h3 className="text-[15px] font-semibold">
            {intl.formatMessage({
              id: 'automation.knowledge.websites.emptyTitle',
              defaultMessage: 'No websites yet',
            })}
          </h3>
        </div>
      </SettingsCard>
    )
  } else {
    body = (
      <SettingsCard {...head} flush>
        {notices && <div className="px-4 pt-3 pb-1 sm:px-6">{notices}</div>}
        <div className="divide-y divide-border/50">
          {websites.map((site) => {
            const editable = canEdit(site)
            const items: RowMenuItem[] =
              site.id === null
                ? []
                : [
                    {
                      label: intl.formatMessage({
                        id: 'automation.knowledge.library.usedBy',
                        defaultMessage: 'Used by',
                      }),
                      onSelect: () => setUsedByKey(site.key),
                    },
                    ...(editable
                      ? [
                          {
                            label: intl.formatMessage({
                              id: 'automation.agent.guidance.delete',
                              defaultMessage: 'Delete',
                            }),
                            onSelect: () => setDeleting(site),
                            destructive: true,
                          },
                        ]
                      : []),
                  ]
            const failed = site.failedPages
            const header =
              failed.length > 0 ? (
                <>
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>
                      {intl.formatMessage({
                        id: 'automation.knowledge.websites.failedPages',
                        defaultMessage: 'Failed pages',
                      })}
                    </DropdownMenuLabel>
                    <ul className="max-h-56 max-w-72 overflow-y-auto">
                      {failed.map((page) => (
                        <li key={page.id} className="flex min-w-0 flex-col px-2 py-1.5">
                          <span className="truncate text-[13px]">{pagePath(page.url)}</span>
                          <span className="text-[12px] text-muted-foreground">
                            {failureLabel(intl, page.reason)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </DropdownMenuGroup>
                  {items.length > 0 && <DropdownMenuSeparator />}
                </>
              ) : undefined
            const syncing = site.syncing || (site.id !== null && asking.has(site.id))
            return (
              <KnowledgeRow
                key={site.key}
                icon={GlobeAltIcon}
                title={site.label}
                meta={websiteMeta(intl, site)}
                trailing={
                  <>
                    <AvailabilityBadge availability={site.availability} />
                    {failed.length > 0 && (
                      <ProblemBadge>
                        {intl.formatMessage(
                          {
                            id: 'automation.knowledge.websites.failedChip',
                            defaultMessage:
                              '{count, plural, one {# page failed} other {# pages failed}}',
                          },
                          { count: failed.length }
                        )}
                      </ProblemBadge>
                    )}
                    {site.id !== null && editable && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={syncing}
                        onClick={() => site.id && void syncNow(site.id)}
                      >
                        <ArrowPathIcon
                          className={cn('size-4', syncing && 'animate-spin')}
                          aria-hidden="true"
                        />
                        {syncing
                          ? intl.formatMessage({
                              id: 'automation.knowledge.websites.syncing',
                              defaultMessage: 'Syncing…',
                            })
                          : intl.formatMessage({
                              id: 'automation.knowledge.websites.syncNow',
                              defaultMessage: 'Sync now',
                            })}
                      </Button>
                    )}
                  </>
                }
                menu={<RowMenu label={site.label} items={items} header={header} />}
              />
            )
          })}
        </div>
      </SettingsCard>
    )
  }

  return (
    <div data-testid="websites-view">
      {body}
      <AddWebsiteDialog
        open={adding}
        held={held}
        newAvailability={defaultAvailability(canAgent, canCopilot)}
        onOpenChange={setAdding}
        onAdded={async () => {
          setAdding(false)
          await refresh()
        }}
      />
      <WebsiteUsedByDialog
        site={websites.find((site) => site.key === usedByKey) ?? null}
        held={held}
        onClose={() => setUsedByKey(null)}
        onChange={async (site, availability) => {
          if (!site.id) return false
          try {
            await setWebsiteAvailabilityFn({ data: { id: site.id, availability } })
            return true
          } catch {
            toast.error(
              intl.formatMessage({
                id: 'automation.knowledge.library.usedByError',
                defaultMessage: 'Could not change who uses this.',
              })
            )
            return false
          } finally {
            await refresh()
          }
        }}
      />
      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open) setDeleting(null)
        }}
        title={intl.formatMessage({
          id: 'automation.knowledge.websites.deleteTitle',
          defaultMessage: 'Delete website?',
        })}
        description={intl.formatMessage(
          {
            id: 'automation.knowledge.websites.deleteDescription',
            defaultMessage:
              '{count, plural, one {# page} other {# pages}} from {name} will no longer be used.',
          },
          { count: deleting?.pageCount ?? 0, name: deleting?.label ?? '' }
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

function WebsiteUsedByDialog({
  site,
  held,
  onClose,
  onChange,
}: {
  site: WebsiteRow | null
  held: ReturnType<typeof heldAiPermissions>
  onClose: () => void
  onChange: (site: WebsiteRow, availability: AssistantAvailability) => Promise<boolean>
}) {
  const intl = useIntl()
  const [value, setValue] = useState<AssistantAvailability>({ agent: false, copilot: false })
  const [busy, setBusy] = useState(false)
  const siteKey = site?.key
  const siteAgent = site?.availability.agent
  const siteCopilot = site?.availability.copilot

  useEffect(() => {
    if (siteKey !== undefined) {
      setValue({ agent: Boolean(siteAgent), copilot: Boolean(siteCopilot) })
    }
  }, [siteKey, siteAgent, siteCopilot])

  const locked =
    site && !busy ? lockedSides(held, site.availability, value) : { agent: true, copilot: true }

  return (
    <Dialog
      open={site !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="truncate">{site?.label}</DialogTitle>
        </DialogHeader>
        <div className="space-y-1.5">
          <p className="text-sm font-medium">
            {intl.formatMessage({
              id: 'automation.knowledge.library.usedBy',
              defaultMessage: 'Used by',
            })}
          </p>
          <AgentCopilotSwitches
            value={value}
            disabled={locked}
            onChange={async (next) => {
              if (!site) return
              const previous = value
              setValue(next)
              setBusy(true)
              const ok = await onChange(site, next)
              setBusy(false)
              if (!ok) setValue(previous)
            }}
          />
        </div>
      </DialogContent>
    </Dialog>
  )
}

function AddWebsiteDialog({
  open,
  held,
  newAvailability,
  onOpenChange,
  onAdded,
}: {
  open: boolean
  held: ReturnType<typeof heldAiPermissions>
  newAvailability: AssistantAvailability
  onOpenChange: (open: boolean) => void
  onAdded: () => Promise<void>
}) {
  const intl = useIntl()
  const [address, setAddress] = useState('')
  const [scope, setScope] = useState<'site' | 'page'>('site')
  const [only, setOnly] = useState('')
  const [skip, setSkip] = useState('')
  const [availability, setAvailability] = useState<AssistantAvailability>(newAvailability)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<'address' | 'failed' | null>(null)
  /** Why the address could not be read, when the server could say. */
  const [failure, setFailure] = useState<WebsiteFailureReason | null>(null)
  /** The page another website already holds, when the add was refused for that. */
  const [holder, setHolder] = useState<AlreadyAdded | null>(null)

  useEffect(() => {
    if (!open) return
    setAddress('')
    setScope('site')
    setOnly('')
    setSkip('')
    setAvailability({ agent: newAvailability.agent, copilot: newAvailability.copilot })
    setError(null)
    setFailure(null)
    setHolder(null)
  }, [open, newAvailability.agent, newAvailability.copilot])

  const locked = lockedSides(held, null, availability)

  async function submit() {
    const url = normalizeWebsiteAddress(address)
    if (!url) {
      setError('address')
      return
    }
    setSaving(true)
    setError(null)
    setFailure(null)
    setHolder(null)
    try {
      const crawl = scope === 'site'
      const includePaths = crawl ? pathPrefixesToGlobs(only) : []
      const excludePaths = crawl ? pathPrefixesToGlobs(skip) : []
      const result = await addWebSourceFn({
        data: {
          url,
          crawl,
          ...(includePaths.length > 0 ? { includePaths } : {}),
          ...(excludePaths.length > 0 ? { excludePaths } : {}),
          availability,
        },
      })
      if (!result.ok) {
        setError('failed')
        if (result.reason === 'already_added') setHolder(result)
        else setFailure(result.reason)
        return
      }
      await onAdded()
    } catch {
      setError('failed')
    } finally {
      setSaving(false)
    }
  }

  const tile = (value: 'site' | 'page', title: string, description: string) => (
    <label
      className={cn(
        'flex flex-1 cursor-pointer items-start gap-2 rounded-lg border border-border px-3 py-2.5',
        'has-[[data-checked]]:border-foreground has-[[data-checked]]:shadow-[0_0_0_0.5px_var(--foreground)]'
      )}
    >
      <RadioGroupItem value={value} className={cn('mt-0.5', RADIO_TILE_DOT)} />
      <span>
        <span className="block text-[13px] font-semibold">{title}</span>
        <span className="mt-0.5 block text-[12px] text-muted-foreground">{description}</span>
      </span>
    </label>
  )

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {intl.formatMessage({
              id: 'automation.knowledge.websites.add',
              defaultMessage: 'Add website',
            })}
          </DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="website-address">
              {intl.formatMessage({
                id: 'automation.knowledge.websites.address',
                defaultMessage: 'Address',
              })}
            </Label>
            <Input
              id="website-address"
              value={address}
              placeholder="https://help.example.com"
              aria-invalid={error === 'address' || undefined}
              onChange={(e) => setAddress(e.target.value)}
            />
            {error === 'address' && (
              <p role="alert" className="text-xs text-destructive">
                {intl.formatMessage({
                  id: 'automation.knowledge.websites.addressInvalid',
                  defaultMessage: 'Enter a web address.',
                })}
              </p>
            )}
          </div>
          <div className="rounded-lg border border-border p-2.5">
            <RadioGroup
              value={scope}
              onValueChange={(value) => setScope(value as 'site' | 'page')}
              className="flex gap-2.5"
              aria-label={intl.formatMessage({
                id: 'automation.knowledge.websites.scope',
                defaultMessage: 'What to read',
              })}
            >
              {tile(
                'site',
                intl.formatMessage({
                  id: 'automation.knowledge.websites.wholeSite',
                  defaultMessage: 'Whole site',
                }),
                intl.formatMessage({
                  id: 'automation.knowledge.websites.wholeSiteDescription',
                  defaultMessage: 'Follows links on this site',
                })
              )}
              {tile(
                'page',
                intl.formatMessage({
                  id: 'automation.knowledge.websites.justThisPage',
                  defaultMessage: 'Just this page',
                }),
                intl.formatMessage({
                  id: 'automation.knowledge.websites.justThisPageDescription',
                  defaultMessage: 'One page, no links',
                })
              )}
            </RadioGroup>
            {scope === 'site' && (
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="website-only">
                    {intl.formatMessage({
                      id: 'automation.knowledge.websites.onlyPaths',
                      defaultMessage: 'Only paths starting with',
                    })}
                  </Label>
                  <Input
                    id="website-only"
                    value={only}
                    placeholder="/docs/"
                    onChange={(e) => setOnly(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="website-skip">
                    {intl.formatMessage({
                      id: 'automation.knowledge.websites.skipPaths',
                      defaultMessage: 'Skip paths starting with',
                    })}
                  </Label>
                  <Input
                    id="website-skip"
                    value={skip}
                    placeholder="/blog/"
                    onChange={(e) => setSkip(e.target.value)}
                  />
                </div>
              </div>
            )}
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
              onChange={setAvailability}
              disabled={locked}
            />
          </div>
          <p className="text-[11.5px] text-muted-foreground">
            {intl.formatMessage({
              id: 'automation.knowledge.websites.hint',
              defaultMessage: 'Public pages only. Synced every week.',
            })}
          </p>
          {error === 'failed' && (
            <p role="alert" className="text-sm text-destructive">
              {holder
                ? alreadyAddedLabel(intl, holder)
                : failure && failure !== 'error'
                  ? failureLabel(intl, failure)
                  : intl.formatMessage({
                      id: 'automation.knowledge.websites.addError',
                      defaultMessage: "Couldn't read this address.",
                    })}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => onOpenChange(false)}
            >
              {intl.formatMessage({ id: 'automation.common.cancel', defaultMessage: 'Cancel' })}
            </Button>
            <Button type="submit" disabled={saving || !address.trim()}>
              {saving
                ? intl.formatMessage({
                    id: 'automation.knowledge.websites.adding',
                    defaultMessage: 'Reading pages…',
                  })
                : intl.formatMessage({
                    id: 'automation.knowledge.websites.add',
                    defaultMessage: 'Add website',
                  })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
