/**
 * Admin "merge lead into user" control on a lead's profile.
 *
 * The lead is folded into a chosen identified portal user: every piece of the
 * lead's activity is re-homed on the user (user wins attribute conflicts, the
 * lead fills gaps) and the anonymous identity disappears. The server enforces
 * the direction — this dialog only ever offers identified users as targets.
 */
import { useIntl, FormattedMessage } from 'react-intl'
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowPathIcon, ArrowsRightLeftIcon, MagnifyingGlassIcon } from '@heroicons/react/24/solid'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Avatar } from '@/components/ui/avatar'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { cn } from '@/lib/shared/utils'
import { listPortalUsersFn } from '@/lib/server/functions/admin'
import { useMergeLeadIntoUser } from '@/lib/client/mutations'
import type { PrincipalId } from '@quackback/ids'
import { toastError } from '@/lib/client/error-notice'

interface MergeLeadControlProps {
  /** The lead being viewed (the merge source). */
  principalId: PrincipalId
  leadName: string | null
  /** Called after a successful merge so the parent can leave the deleted lead. */
  onMerged: () => void
  className?: string
  /** `dialog` hides the trigger so a parent menu can own it. */
  mode?: 'button' | 'menu-item' | 'dialog'
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

export function MergeLeadControl({
  principalId,
  leadName,
  onMerged,
  className,
  mode = 'button',
  open: openProp,
  onOpenChange,
}: MergeLeadControlProps) {
  const intl = useIntl()
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const open = openProp ?? uncontrolledOpen
  const setOpen = onOpenChange ?? setUncontrolledOpen
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [targetId, setTargetId] = useState<PrincipalId | null>(null)
  const mergeLead = useMergeLeadIntoUser()

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 250)
    return () => clearTimeout(timer)
  }, [search])

  const candidates = useQuery({
    queryKey: ['admin', 'users', 'merge-candidates', debouncedSearch],
    queryFn: () =>
      listPortalUsersFn({
        data: { search: debouncedSearch || undefined, lifecycle: 'users', limit: 8 },
      }),
    enabled: open,
  })

  const reset = () => {
    setSearch('')
    setDebouncedSearch('')
    setTargetId(null)
  }

  const confirm = () => {
    if (!targetId) return
    mergeLead.mutate(
      { principalId, targetPrincipalId: targetId },
      {
        onSuccess: () => {
          toast.success(
            intl.formatMessage({
              id: 'admin.people.mergeLead.merged',
              defaultMessage: 'Lead merged into user',
            })
          )
          setOpen(false)
          reset()
          onMerged()
        },
        onError: (error) => {
          toastError(
            error,
            intl.formatMessage({
              id: 'admin.people.mergeLead.failed',
              defaultMessage: 'Failed to merge lead',
            })
          )
        },
      }
    )
  }

  const items = candidates.data?.items ?? []

  return (
    <>
      {mode === 'menu-item' ? (
        <DropdownMenuItem onClick={() => setOpen(true)}>
          <ArrowsRightLeftIcon className="h-4 w-4" />
          <FormattedMessage id="admin.people.mergeLead.merge" defaultMessage="Merge" />
        </DropdownMenuItem>
      ) : mode === 'button' ? (
        <Button
          variant="outline"
          size="sm"
          className={className}
          onClick={() => setOpen(true)}
          title={intl.formatMessage({
            id: 'admin.people.mergeLead.buttonHint',
            defaultMessage: "Fold this lead's activity into an identified user",
          })}
        >
          <ArrowsRightLeftIcon className="h-4 w-4 me-2" />
          <FormattedMessage
            id="admin.people.mergeLead.mergeInto"
            defaultMessage="Merge into user…"
          />
        </Button>
      ) : null}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) reset()
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {leadName
                ? intl.formatMessage(
                    {
                      id: 'admin.people.mergeLead.titleNamed',
                      defaultMessage: 'Merge {lead} into a user',
                    },
                    { lead: leadName }
                  )
                : intl.formatMessage({
                    id: 'admin.people.mergeLead.title',
                    defaultMessage: 'Merge this lead into a user',
                  })}
            </DialogTitle>
            <DialogDescription>
              <FormattedMessage
                id="admin.people.mergeLead.description"
                defaultMessage="The lead’s conversations, posts, comments and votes move to the chosen user, and the lead disappears from the directory. This cannot be undone."
              />
            </DialogDescription>
          </DialogHeader>
          <div className="relative">
            <MagnifyingGlassIcon className="absolute start-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground/60" />
            <Input
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={intl.formatMessage({
                id: 'admin.people.mergeLead.search',
                defaultMessage: 'Search users by name or email…',
              })}
              className="ps-8 text-sm"
            />
          </div>
          <div className="max-h-64 overflow-y-auto -mx-1 px-1">
            {candidates.isPending ? (
              <div className="flex justify-center py-6">
                <ArrowPathIcon className="h-4 w-4 animate-spin text-muted-foreground" />
              </div>
            ) : items.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                <FormattedMessage
                  id="admin.people.mergeLead.noUsers"
                  defaultMessage="No users found"
                />
              </p>
            ) : (
              <div className="divide-y divide-border/50 rounded-lg border border-border/50 overflow-hidden">
                {items.map((item) => (
                  <button
                    key={item.principalId}
                    type="button"
                    onClick={() => setTargetId(item.principalId as PrincipalId)}
                    className={cn(
                      'flex w-full items-center gap-2.5 px-3 py-2 text-start transition-colors hover:bg-muted/40',
                      targetId === item.principalId && 'bg-primary/10 hover:bg-primary/10'
                    )}
                  >
                    <Avatar src={item.image} name={item.name} className="h-7 w-7" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-foreground" dir="auto">
                        {item.name ||
                          intl.formatMessage({
                            id: 'admin.people.mergeLead.unnamed',
                            defaultMessage: 'Unnamed user',
                          })}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground" dir="auto">
                        {item.email ??
                          intl.formatMessage({
                            id: 'admin.people.mergeLead.noEmail',
                            defaultMessage: 'No email',
                          })}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
              <FormattedMessage id="admin.people.mergeLead.cancel" defaultMessage="Cancel" />
            </Button>
            <Button size="sm" onClick={confirm} disabled={!targetId || mergeLead.isPending}>
              {mergeLead.isPending ? (
                <ArrowPathIcon className="h-3.5 w-3.5 animate-spin me-1" />
              ) : null}
              <FormattedMessage id="admin.people.mergeLead.merge" defaultMessage="Merge" />
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
