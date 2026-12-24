/**
 * The preview of one email of the Emails tab, in a sheet, with a way to step
 * to the emails before and after it. Loaded only when a row is first opened;
 * the email is rendered on open.
 */
import { useIntl, type MessageDescriptor } from 'react-intl'
import { ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { EmailPreview } from './email-preview'
import { rowAudience, type EmailRowDef } from './email-rows'

const messages = {
  previous: { id: 'admin.settings.workspace.email.preview.previous', defaultMessage: 'Previous' },
  next: { id: 'admin.settings.workspace.email.preview.next', defaultMessage: 'Next' },
} satisfies Record<string, MessageDescriptor>

export function EmailSheet({
  rows,
  openKey,
  onOpen,
}: {
  /** Every email the sheet steps through, in order. */
  rows: readonly EmailRowDef[]
  /** The open row's key; null when closed. */
  openKey: string | null
  onOpen: (key: string | null) => void
}) {
  const intl = useIntl()
  const index = rows.findIndex((r) => r.key === openKey)
  const row = rows[index]
  // Past either end it carries on from the other, so neither button ever locks.
  const step = (by: number) => onOpen(rows[(index + by + rows.length) % rows.length].key)
  return (
    <Sheet open={!!row} onOpenChange={(open) => !open && onOpen(null)}>
      <SheetContent side="right" className="w-full gap-0 overflow-y-auto sm:max-w-2xl">
        {row && (
          <>
            <SheetHeader className="flex-row items-center gap-1 border-b border-border/60 px-5 py-2 pe-12">
              <SheetTitle aria-live="polite" className="min-w-0 flex-1 truncate text-base">
                {intl.formatMessage(row.name)}
              </SheetTitle>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={intl.formatMessage(messages.previous)}
                onClick={() => step(-1)}
              >
                <ChevronLeftIcon className="size-4 rtl:rotate-180" aria-hidden />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={intl.formatMessage(messages.next)}
                onClick={() => step(1)}
              >
                <ChevronRightIcon className="size-4 rtl:rotate-180" aria-hidden />
              </Button>
            </SheetHeader>
            <EmailPreview
              key={row.key}
              name={intl.formatMessage(row.name)}
              audience={intl.formatMessage(rowAudience(row))}
              purposes={row.purposes}
            />
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}
