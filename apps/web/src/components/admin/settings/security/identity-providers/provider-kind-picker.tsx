/**
 * Tiles for the IdP family. Visually distinct choices, so tiles rather than a
 * dropdown — and picking a fixed-discovery kind (Google) seeds the canonical
 * discovery URL immediately, since it has no shortcut input of its own.
 */
import { useIntl } from 'react-intl'
import { Radio } from '@base-ui/react/radio'
import { RadioGroup } from '@/components/ui/radio-group'
import { IdpLogo } from '@/components/icons/idp-provider-icons'
import { cn } from '@/lib/shared/utils'
import { getIdpShortcut, idpKindName, type IdpKind } from '../idp-shortcuts'
import { IDP_KIND_OPTIONS } from './provider-shared'

export function ProviderKindPicker({
  kind,
  disabled,
  onKindChange,
}: {
  kind: IdpKind
  disabled: boolean
  /** `discoveryUrl` is set when the chosen kind has a fixed discovery URL
   *  and no input of its own (Google). Delivered with the kind in one call
   *  so the caller applies both in a single state update. */
  onKindChange: (next: IdpKind, discoveryUrl?: string) => void
}) {
  const intl = useIntl()
  return (
    <RadioGroup
      value={kind}
      onValueChange={(v) => {
        const next = v as IdpKind
        const def = getIdpShortcut(next)
        const fixedUrl = next !== 'other' && def.fields.length === 0 ? def.build({}) : ''
        onKindChange(next, fixedUrl || undefined)
      }}
      className="grid grid-cols-2 gap-2.5 sm:grid-cols-3"
    >
      {IDP_KIND_OPTIONS.map((k) => (
        <Radio.Root
          key={k}
          value={k}
          id={`idp-kind-${k}`}
          disabled={disabled}
          className={cn(
            'flex items-center gap-2.5 rounded-lg border border-border/50 bg-card p-3 text-start shadow-sm outline-none transition-all',
            'hover:border-border hover:bg-accent/40',
            'focus-visible:ring-2 focus-visible:ring-ring/50',
            'data-checked:border-primary data-checked:ring-2 data-checked:ring-primary/30',
            'disabled:cursor-not-allowed disabled:opacity-60'
          )}
        >
          <IdpLogo kind={k} className="h-8 w-8 shrink-0" iconClassName="h-[18px] w-[18px]" />
          <span className="truncate text-sm font-medium">{idpKindName(k, intl)}</span>
        </Radio.Root>
      ))}
    </RadioGroup>
  )
}
