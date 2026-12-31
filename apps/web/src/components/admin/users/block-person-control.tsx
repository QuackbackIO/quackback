import { useIntl } from 'react-intl'
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { NoSymbolIcon } from '@heroicons/react/24/outline'
import { toast } from 'sonner'
import type { PrincipalId } from '@quackback/ids'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { blockPersonFn, unblockPersonFn } from '@/lib/server/functions/blocking'
import { toastError } from '@/lib/client/error-notice'
import { blockStatusKey, usePersonBlockStatus } from './block-person-status'

/** Block / unblock mutations shared by the profile overflow menu and the button. */
export function usePersonBlockActions(principalId: PrincipalId | undefined) {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const { blocked, isLoading } = usePersonBlockStatus(principalId)

  const invalidate = () => {
    if (!principalId) return Promise.resolve()
    return queryClient.invalidateQueries({ queryKey: blockStatusKey(principalId) })
  }

  const blockMut = useMutation({
    mutationFn: () => blockPersonFn({ data: { principalId: principalId as PrincipalId } }),
    onSuccess: async () => {
      await invalidate()
      toast.success(
        intl.formatMessage({
          id: 'admin.people.blockPerson.blocked',
          defaultMessage: 'User blocked',
        })
      )
    },
    onError: (e) =>
      toastError(
        e,
        intl.formatMessage({
          id: 'admin.people.blockPerson.blockFailed',
          defaultMessage: 'Failed to block',
        })
      ),
  })
  const unblockMut = useMutation({
    mutationFn: () => unblockPersonFn({ data: { principalId: principalId as PrincipalId } }),
    onSuccess: async () => {
      await invalidate()
      toast.success(
        intl.formatMessage({
          id: 'admin.people.blockPerson.unblocked',
          defaultMessage: 'User unblocked',
        })
      )
    },
    onError: (e) =>
      toastError(
        e,
        intl.formatMessage({
          id: 'admin.people.blockPerson.unblockFailed',
          defaultMessage: 'Failed to unblock',
        })
      ),
  })

  return {
    blocked,
    isLoading,
    busy: blockMut.isPending || unblockMut.isPending,
    block: () => blockMut.mutate(),
    unblock: () => unblockMut.mutate(),
    blockPending: blockMut.isPending,
  }
}

/**
 * Block / Unblock action for a person (support platform §4.6). Blocking rejects
 * their future messages and re-registration and stops automated email to them
 * (a teammate's own reply still goes); unblocking restores them. Confirmed
 * before blocking, immediate on unblock. Reused by the People profile and the
 * conversation detail panel.
 */
export function BlockPersonControl({
  principalId,
  personName,
  className,
  size = 'sm',
  mode = 'button',
  open,
  onOpenChange,
}: {
  principalId: PrincipalId
  personName?: string | null
  className?: string
  size?: 'sm' | 'default'
  /** `dialog` hides the trigger so a parent menu can own it. */
  mode?: 'button' | 'menu-item' | 'dialog'
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const intl = useIntl()
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const confirmOpen = open ?? uncontrolledOpen
  const setConfirmOpen = onOpenChange ?? setUncontrolledOpen
  const { blocked, isLoading, busy, block, unblock, blockPending } =
    usePersonBlockActions(principalId)

  if (isLoading && mode !== 'dialog') return null

  function trigger() {
    if (blocked) unblock()
    else setConfirmOpen(true)
  }

  return (
    <>
      {mode === 'menu-item' ? (
        <DropdownMenuItem
          variant={blocked ? 'default' : 'destructive'}
          disabled={busy}
          onClick={() => trigger()}
        >
          <NoSymbolIcon className="h-4 w-4" />
          {blocked
            ? intl.formatMessage({
                id: 'admin.people.blockPerson.unblock',
                defaultMessage: 'Unblock',
              })
            : intl.formatMessage({ id: 'admin.people.blockPerson.block', defaultMessage: 'Block' })}
        </DropdownMenuItem>
      ) : mode === 'button' ? (
        <Button
          type="button"
          variant={blocked ? 'outline' : 'destructive'}
          size={size}
          className={className}
          disabled={busy}
          onClick={trigger}
        >
          <NoSymbolIcon className="h-4 w-4" />
          {blocked
            ? intl.formatMessage({
                id: 'admin.people.blockPerson.unblock',
                defaultMessage: 'Unblock',
              })
            : intl.formatMessage({ id: 'admin.people.blockPerson.block', defaultMessage: 'Block' })}
        </Button>
      ) : null}
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={
          personName
            ? intl.formatMessage(
                { id: 'admin.people.blockPerson.confirmNamed', defaultMessage: 'Block {name}?' },
                { name: personName }
              )
            : intl.formatMessage({
                id: 'admin.people.blockPerson.confirmThisUser',
                defaultMessage: 'Block this user?',
              })
        }
        description={intl.formatMessage({
          id: 'admin.people.blockPerson.description',
          defaultMessage:
            'They will not be able to send new messages or sign in again, and automatic emails to them stop. Your replies still reach them. You can unblock them at any time.',
        })}
        confirmLabel={intl.formatMessage({
          id: 'admin.people.blockPerson.block',
          defaultMessage: 'Block',
        })}
        variant="destructive"
        isPending={blockPending}
        onConfirm={block}
      />
    </>
  )
}
