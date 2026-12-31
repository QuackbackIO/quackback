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

type Accents = { light?: string; dark?: string }
function Swatch({ mode, accents }: { mode: ThemeMode; accents?: Accents }) {
  return (
    <span
      aria-hidden="true"
      className="flex h-14 w-full overflow-hidden rounded-md border border-border/60"
    >
      {(['light', 'dark'] as const)
        .filter((t) => mode === 'user' || mode === t)
        .map((t) => (
          <span
            key={t}
            className={cn(
              'flex-1 px-1.5 pt-2',
              t === 'light' ? 'bg-white text-black' : 'bg-[#121212] text-white'
            )}
          >
            <span
              className="block w-1/3 h-1 rounded"
              style={{ background: accents?.[t] ?? 'var(--primary)' }}
            />
            <span className="mt-3 flex gap-1">
              <span
                className="h-5 w-1/4 rounded-sm"
                style={{ background: accents?.[t] ?? 'var(--primary)' }}
              />
              <span className="flex-1 pt-1">
                <span className="block h-1 bg-current rounded opacity-70" />
                <span className="block h-1 mt-1 w-2/3 rounded bg-current opacity-30" />
              </span>
            </span>
          </span>
        ))}
    </span>
  )
}

/** Visual tiles for the portal theme mode: Light, Dark, or the visitor's own choice. */
export function ThemeModeTiles({
  accents,
  value,
  onChange,
}: {
  accents?: Accents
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
            <Swatch accents={accents} mode={option.value} />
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
