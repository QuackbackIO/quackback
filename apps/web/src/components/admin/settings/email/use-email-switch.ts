/**
 * Turning a row of the Emails tab on or off. The switch moves at once and
 * stays locked while its row saves, so a second click cannot race the first.
 * Each of the row's purposes is changed in turn (Ticket resolved has two):
 * one that lands takes the server's answer, one that fails goes back alone,
 * and a failure says so. The list is read again only once no row is saving,
 * so a read cannot put an in-flight row back; the module pages that keep
 * their own copy of a switch are read again after every change.
 */
import { useCallback, useRef, useState } from 'react'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { useQueryClient } from '@tanstack/react-query'
import { emailSwitchQueries, setEmailPurposeOn } from '@/lib/client/queries/email-switches'
import { toastError } from '@/lib/client/error-notice'
import type { EmailRowDef } from './email-rows'

const messages = {
  turnOnFailed: {
    id: 'admin.settings.workspace.email.switch.turnOnFailed',
    defaultMessage: 'Could not turn on {name}',
  },
  turnOffFailed: {
    id: 'admin.settings.workspace.email.switch.turnOffFailed',
    defaultMessage: 'Could not turn off {name}',
  },
} satisfies Record<string, MessageDescriptor>

/** The module pages that keep their own copy of a switch (the four adapted ones). */
const MODULE_KEYS: readonly (readonly unknown[])[] = [
  ['changelogs', 'settings'],
  ['status', 'settings'],
  ['settings', 'portalConfig'],
  ['email-auto-ack'],
]

export interface EmailSwitchControl {
  toggle: (row: EmailRowDef, on: boolean) => Promise<boolean>
  /** The keys of the rows saving now; their switches are locked. */
  pending: ReadonlySet<string>
}

export function useEmailSwitch(): EmailSwitchControl {
  const queryClient = useQueryClient()
  const intl = useIntl()
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set())
  const saving = useRef(new Set<string>())

  const toggle = useCallback(
    async (row: EmailRowDef, on: boolean): Promise<boolean> => {
      if (saving.current.has(row.key)) return false
      const { queryKey } = emailSwitchQueries.list()
      const setOne = (id: string, state: { on: boolean; canChange?: boolean }) =>
        queryClient.setQueryData(queryKey, (list) =>
          list?.map((s) => (s.id === id ? { ...s, ...state } : s))
        )
      const before = queryClient.getQueryData(queryKey)
      const changing = row.purposes.filter(
        (id) => (before?.find((s) => s.id === id)?.on ?? true) !== on
      )
      if (changing.length === 0) return true

      saving.current.add(row.key)
      setPending(new Set(saving.current))
      // A read already on its way would answer with the state before this change.
      await queryClient.cancelQueries({ queryKey })
      for (const id of changing) setOne(id, { on })

      let error: unknown = null
      for (const id of changing) {
        try {
          const saved = await setEmailPurposeOn(id, on)
          setOne(id, { on: saved.on, canChange: saved.canChange })
        } catch (err) {
          error ??= err
          setOne(id, { on: !on })
        }
      }
      if (error) {
        toastError(
          error,
          intl.formatMessage(on ? messages.turnOnFailed : messages.turnOffFailed, {
            name: intl.formatMessage(row.name),
          })
        )
      }

      saving.current.delete(row.key)
      setPending(new Set(saving.current))
      if (saving.current.size === 0) void queryClient.invalidateQueries({ queryKey })
      for (const key of MODULE_KEYS) void queryClient.invalidateQueries({ queryKey: key })
      return error === null
    },
    [queryClient, intl]
  )

  return { toggle, pending }
}
