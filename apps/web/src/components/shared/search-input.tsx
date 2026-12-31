import { forwardRef, useCallback, useEffect, useRef, useState } from 'react'
import { MagnifyingGlassIcon, XMarkIcon } from '@heroicons/react/24/solid'
import { Input } from '@/components/ui/input'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'

interface SearchInputProps {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  /** Accessible name; defaults to the placeholder */
  'aria-label'?: string
  /** HTML data attribute for keyboard focus targeting */
  'data-search-input'?: boolean
}

export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  { value, onChange, placeholder: placeholderProp, 'aria-label': ariaLabel, ...props },
  ref
) {
  const intl = useOptionalIntl()
  const placeholder =
    placeholderProp ??
    intl.formatMessage({ id: 'admin.shell.searchInput.placeholder', defaultMessage: 'Search...' })
  return (
    <div className="relative flex-1">
      <MagnifyingGlassIcon className="absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input
        ref={ref}
        type="text"
        placeholder={placeholder}
        aria-label={ariaLabel ?? placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="ps-8 pe-8 h-8 text-sm border-border/50"
        {...props}
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          className="absolute end-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
        >
          <XMarkIcon className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  )
})

// The debounced value behind a SearchInput lives beside it: every list that
// debounces a search also renders this input, so the two load as one chunk
// (a separate module split into a chunk of its own on the admin list pages).
interface UseDebouncedSearchOptions {
  /** The externally-controlled search value (e.g., from URL or parent state) */
  externalValue: string | undefined
  /** Called when the debounced local value differs from the external value */
  onChange: (value: string | undefined) => void
  /** Debounce delay in ms (default 300) */
  delay?: number
}

/**
 * Manages a local search input value with debounced syncing to an external value.
 * Handles: local state, sync-from-external effect, and debounce-to-external effect.
 */
export function useDebouncedSearch({
  externalValue,
  onChange,
  delay = 300,
}: UseDebouncedSearchOptions) {
  const [value, setLocalValue] = useState(externalValue || '')
  const onChangeRef = useRef(onChange)
  const externalRef = useRef(externalValue)
  // The newest input value, typed or synced. A debounce timer writes only the
  // value it was scheduled for, and only while that is still the newest: a
  // timer can fire after an external reset has committed but before the
  // re-render that would cancel it, and must not undo the reset.
  const latestRef = useRef(value)
  useEffect(() => {
    onChangeRef.current = onChange
    externalRef.current = externalValue
  })

  const setValue = useCallback((next: string) => {
    latestRef.current = next
    setLocalValue(next)
  }, [])

  // Sync input when external value changes (e.g., clear filters)
  useEffect(() => {
    latestRef.current = externalValue || ''
    setLocalValue(externalValue || '')
  }, [externalValue])

  // Debounce local value before updating external
  useEffect(() => {
    const timeoutId = setTimeout(() => {
      if (value === latestRef.current && value !== (externalRef.current || '')) {
        onChangeRef.current(value || undefined)
      }
    }, delay)
    return () => clearTimeout(timeoutId)
  }, [value, delay])

  return { value, setValue }
}
