/**
 * Turning a row of the Emails tab on or off: the switch moves at once, each
 * of the row's purposes is changed in turn (Ticket resolved has two), and a
 * failure puts the list back and says so. After either, the list and the
 * module pages whose own switch the change wrote are read again, since one
 * call of a combined row may have landed before the other failed.
 */
import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { emailSwitchQueries, setEmailPurposeOn } from '@/lib/client/queries/email-switches'
import { toastError } from '@/lib/client/error-notice'
import type { EmailRowDef } from './email-rows'

/** The module pages that keep their own copy of a switch (the four adapted ones). */
const MODULE_KEYS: readonly (readonly unknown[])[] = [
  ['changelogs', 'settings'],
  ['status', 'settings'],
  ['settings', 'portalConfig'],
  ['email-auto-ack'],
]

export function useEmailSwitch() {
  const queryClient = useQueryClient()
  return useCallback(
    async (row: EmailRowDef, on: boolean): Promise<boolean> => {
      const { queryKey } = emailSwitchQueries.list()
      const before = queryClient.getQueryData(queryKey)
      const changing = row.purposes.filter(
        (id) => (before?.find((s) => s.id === id)?.on ?? true) !== on
      )
      if (changing.length === 0) return true
      await queryClient.cancelQueries({ queryKey })
      queryClient.setQueryData(queryKey, (list) =>
        list?.map((s) => (changing.includes(s.id) ? { ...s, on } : s))
      )
      let ok = true
      try {
        for (const id of changing) await setEmailPurposeOn(id, on)
      } catch (error) {
        ok = false
        queryClient.setQueryData(queryKey, before)
        toastError(error, `Could not turn ${on ? 'on' : 'off'} ${row.name}`)
      }
      void queryClient.invalidateQueries({ queryKey })
      for (const key of MODULE_KEYS) void queryClient.invalidateQueries({ queryKey: key })
      return ok
    },
    [queryClient]
  )
}
