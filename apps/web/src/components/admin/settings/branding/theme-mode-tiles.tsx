import { useIntl, type MessageDescriptor } from 'react-intl'
import { RADIO_TILE_DOT, RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { cn } from '@/lib/shared/utils'
import type { ThemeMode } from '@/lib/shared/theme'

const OPTIONS: Array<{ value: ThemeMode; label: MessageDescriptor }> = [
  {
    value: 'light',
    label: { id: 'admin.settings.portal.themeModeTiles.light', defaultMessage: 'Light' },
  },
  {
    value: 'dark',
    label: { id: 'admin.settings.portal.themeModeTiles.dark', defaultMessage: 'Dark' },
  },
  {
    value: 'user',
    label: { id: 'admin.settings.portal.themeModeTiles.user', defaultMessage: 'Visitor chooses' },
  },
]

function Swatch({ mode }: { mode: ThemeMode }) {
  return (
    <span
      aria-hidden="true"
      className="flex h-10 w-full overflow-hidden rounded-md border border-border/60"
    >
      {mode !== 'dark' && <span className="flex-1 bg-white" />}
      {/* A dark-mode swatch: fixed near-black in either admin theme. */}
      {mode !== 'light' && <span className="flex-1 bg-[#121212]" />}
    </span>
  )
}

/** Visual tiles for the portal theme mode: Light, Dark, or the visitor's own choice. */
export function ThemeModeTiles({
  value,
  onChange,
}: {
  value: ThemeMode
  onChange: (mode: ThemeMode) => void
}) {
  const intl = useIntl()
  return (
    <RadioGroup
      name="theme-mode"
      value={value}
      onValueChange={(next) => onChange(next as ThemeMode)}
      className="grid grid-cols-3 gap-2"
    >
      {OPTIONS.map((option) => {
        const selected = option.value === value
        return (
          <label
            key={option.value}
            data-slot="theme-mode-tile"
            data-selected={selected}
            className={cn(
              'flex cursor-pointer flex-col gap-2 rounded-lg border p-2 transition-colors',
              selected
                ? 'border-primary bg-primary/10 ring-1 ring-primary'
                : 'border-border hover:bg-muted/40'
            )}
          >
            <Swatch mode={option.value} />
            <span className="flex items-center gap-2 text-[13px] font-medium">
              <RadioGroupItem value={option.value} className={RADIO_TILE_DOT} />
              {intl.formatMessage(option.label)}
            </span>
          </label>
        )
      })}
    </RadioGroup>
  )
}
