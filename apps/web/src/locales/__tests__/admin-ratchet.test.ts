import { describe, expect, it } from 'vitest'
import { compareWithBaseline, lowerBaseline, type Finding } from './admin-ratchet'
import { scanEnglish } from './admin-english-scan'
import { logicalClass, scanDirection } from './admin-direction-scan'

const texts = (source: string, file = 'x.tsx') => scanEnglish(source, file).map(({ text }) => text)

describe('the English scan', () => {
  it("reads a table keyed by language as each language's own words", () => {
    expect(
      texts(
        `const LABEL = { en: 'Open the help panel', fil: 'Mga notification', 'pt-br': 'Abrir ajuda' }`
      )
    ).toEqual(['"Open the help panel"'])
  })

  it('finds text between tags', () => {
    expect(texts('const a = <p>Assigned to me</p>')).toEqual(['"Assigned to me"'])
  })

  it('finds each prop a person reads', () => {
    expect(
      texts(
        `const a = <>
          <Input placeholder="Search conversations..." />
          <Button title={'Close panel'} aria-label="Close" />
          <Field label={\`Your name\`} description="Shown to everyone" />
        </>`
      )
    ).toEqual([
      'placeholder="Search conversations..."',
      'title="Close panel"',
      'aria-label="Close"',
      'label="Your name"',
      'description="Shown to everyone"',
    ])
  })

  it("finds a footer's keyboard hint", () => {
    expect(texts('const a = <ModalFooter hintAction="to post" />')).toEqual([
      'hintAction="to post"',
    ])
  })

  it("finds a list's search placeholder, a dialog's screen-reader title and a section named in capitals", () => {
    expect(
      texts(
        `const a = <>
          <AdminListHeader searchPlaceholder="Search services…" />
          <UrlModalShell srTitle="Status incident" />
          <ModalHeader section="Incidents" />
          <AnalyticsSection section="overview" />
        </>`
      )
    ).toEqual([
      'searchPlaceholder="Search services…"',
      'srTitle="Status incident"',
      'section="Incidents"',
    ])
  })

  it('finds any prop, field or variable named like a read prop, a count in a template and an error fallback', () => {
    expect(
      texts(
        `const description = ok ? 'Needs the publish permission.' : \`Needs \${p}.\`
         const a = <ModalFooter submitLabel={busy ? 'Saving…' : 'Publish'} emptyTitle="Nothing here" />
         const b = <Badge>{\`\${n} service\${n === 1 ? '' : 's'}\`}</Badge>
         const c = { submitLabel: 'Save', variant: 'outline' }
         setError(errorText(error, "Couldn't save article")); toastError(error, 'Failed to save')
         const ariaLabelledBy = 'heading-id'; const d = <p>{\`\${a} · \${b}\`}</p>`
      )
    ).toEqual([
      'description = "Needs the publish permission."',
      'description = "Needs {…}."',
      'submitLabel="Saving…"',
      'submitLabel="Publish"',
      'emptyTitle="Nothing here"',
      '"{…} service{…}"',
      'submitLabel: "Save"',
      'errorText(…, "Couldn\'t save article")',
      'toastError(…, "Failed to save")',
    ])
  })

  it('finds toast messages and the same fields on objects', () => {
    expect(
      texts(`toast.error('Could not save the view'); const tabs = [{ label: 'General' }]`, 'x.ts')
    ).toEqual(['toast.error("Could not save the view")', 'label: "General"'])
  })

  it('finds a single lowercase word shown as it is, and messages built with values', () => {
    expect(
      texts(
        `const a = <>
          <p>{n} members</p>
          <Button>save</Button>
          <input placeholder="search..." />
          <span aria-label={\`\${name} avatar\`} />
        </>
        toast.error(\`Failed to save \${x}\`)`
      )
    ).toEqual([
      '"members"',
      '"save"',
      'placeholder="search..."',
      'aria-label="{…} avatar"',
      'toast.error("Failed to save {…}")',
    ])
  })

  it('finds each text a choice or a fallback can show', () => {
    expect(
      texts(
        `const a = <>
          <p>{busy ? 'Saving…' : editing ? 'Save changes' : 'Create view'}</p>
          <span>{name ?? 'Unnamed user'}</span>
          <button aria-label={label || 'Remove'} title={open && 'Close panel'} />
        </>
        toast.success(editing ? 'View updated' : 'View created')
        const tab = { label: ok ? 'Ready' : 'Pending' }`
      )
    ).toEqual([
      '"Saving…"',
      '"Save changes"',
      '"Create view"',
      '"Unnamed user"',
      'aria-label="Remove"',
      'title="Close panel"',
      'toast.success("View updated")',
      'toast.success("View created")',
      'label: "Ready"',
      'label: "Pending"',
    ])
  })

  it('leaves the condition and values in a choice alone', () => {
    expect(
      texts(
        `const a = <p className={on ? 'text-sm' : 'text-xs'}>{count > 0 ? count : null}{kind === 'Open' && <b />}</p>`
      )
    ).toEqual([])
  })

  it('still skips a key or a path in a prop, and a template made only of values', () => {
    expect(
      texts(
        `const a = <Field label="inbox.unassigned" title={\`\${a}/\${b}\`} />
         toast(\`\${message}\`)`
      )
    ).toEqual([])
  })

  it('finds the copy a parameter or prop shows by default, and leaves value defaults alone', () => {
    expect(
      texts(
        `function Dialog({
          confirmLabel = 'Confirm',
          'aria-label': ariaLabel = 'Copy to clipboard',
          loadingMessage = \`Loading…\`,
          children = 'Test sign-in',
          label = '(edited)',
          variant = 'outline',
          className = 'flex items-center gap-2',
          prefix = 'uploads',
        }) {}
        function save(successMessage = 'Saved.') {}`
      )
    ).toEqual([
      'confirmLabel = "Confirm"',
      'aria-label = "Copy to clipboard"',
      'loadingMessage = "Loading…"',
      'children = "Test sign-in"',
      'label = "(edited)"',
      'successMessage = "Saved."',
    ])
  })

  it('finds the copy a function returns, and leaves returned values alone', () => {
    expect(
      texts(
        `function preview(text) {
          if (!text) return 'Empty message'
          return text
        }
        const fallback = () => 'Untitled'
        function status(ok) { return ok ? 'Saved' : \`Failed \${n} times\` }
        function method() { return 'GET' }
        function key() { return 'admin.inbox' }
        const kind = () => 'message'
        function none() { return }`
      )
    ).toEqual([
      'return "Empty message"',
      'return "Untitled"',
      'return "Saved"',
      'return "Failed {…} times"',
    ])
  })

  it('gives the line of each finding', () => {
    expect(scanEnglish('const a = 1\nconst b = <p>Hello there</p>', 'x.tsx')).toEqual<Finding[]>([
      { line: 2, text: '"Hello there"' },
    ])
  })

  it("leaves the catalog's English alone", () => {
    expect(
      texts(
        `const a = <FormattedMessage id="a.b" defaultMessage="Assigned to me" description="Filter" />
         const b = intl.formatMessage({ id: 'a.c', defaultMessage: 'Unassigned' })
         const c = defineMessages({ d: { id: 'a.d', defaultMessage: 'Open', description: 'Status' } })
         const e = { id: 'a.e', defaultMessage: 'Closed', description: 'Status label' }`
      )
    ).toEqual([])
  })

  it('skips what is not words: keys, paths, classes, values and comments', () => {
    expect(
      texts(
        `// A comment with words
         const a = <div className="flex gap-2" title="/admin/inbox" aria-label={label}>{count} · 3</div>
         const b = { label: 'inbox.unassigned', title: 'https://example.com', icon: 'chevron' }
         toast(message)`
      )
    ).toEqual([])
  })

  it('reads a file that does not parse as having nothing', () => {
    expect(texts('const a = <p>Hello</', 'x.tsx')).toEqual([])
  })
})

describe('the baseline', () => {
  const findings = (count: number): Finding[] =>
    Array.from({ length: count }, (_, i) => ({ line: i + 1, text: 'x' }))

  it('lets a count stay or go down, never up, and gives a new file none', () => {
    const found = new Map([
      ['same.tsx', findings(2)],
      ['up.tsx', findings(3)],
      ['new.tsx', findings(1)],
    ])
    const { regressions, stale } = compareWithBaseline(found, {
      'same.tsx': 2,
      'up.tsx': 2,
      'down.tsx': 4,
    })
    expect(regressions.map(({ file, count, baseline }) => [file, count, baseline])).toEqual([
      ['up.tsx', 3, 2],
      ['new.tsx', 1, 0],
    ])
    expect(stale).toEqual(['down.tsx'])
  })

  it('lowers counts and drops cleared or deleted files, but never raises or adds', () => {
    expect(
      lowerBaseline(
        { 'down.tsx': 4, 'up.tsx': 2, 'cleared.tsx': 1, 'deleted.tsx': 3 },
        { 'down.tsx': 1, 'up.tsx': 5, 'new.tsx': 2 }
      )
    ).toEqual({ 'down.tsx': 1, 'up.tsx': 2 })
  })
})

describe('the direction scan', () => {
  const found = (source: string) => scanDirection(source, 'x.tsx').map(({ text }) => text)

  it('gives the logical form of each left/right class, with its variants', () => {
    expect(logicalClass('ml-2')).toBe('ms-2')
    expect(logicalClass('-mr-1.5')).toBe('-me-1.5')
    expect(logicalClass('sm:pl-[18px]')).toBe('sm:ps-[18px]')
    expect(logicalClass('group-hover:right-0')).toBe('group-hover:end-0')
    expect(logicalClass('[&>svg]:left-1/2')).toBe('[&>svg]:start-1/2')
    expect(logicalClass('text-right')).toBe('text-end')
    expect(logicalClass('border-l')).toBe('border-s')
    expect(logicalClass('border-r-2')).toBe('border-e-2')
    expect(logicalClass('!border-l-transparent')).toBe('!border-s-transparent')
    expect(logicalClass('rounded-tl-md')).toBe('rounded-ss-md')
    expect(logicalClass('rounded-r')).toBe('rounded-e')
    expect(logicalClass('ml-auto!')).toBe('ms-auto!')
  })

  it('leaves words and other classes alone', () => {
    for (const token of [
      'left',
      'right',
      'left-click',
      'mx-2',
      'ms-2',
      'text-left-ish',
      'ml',
      'text-left-2',
    ]) {
      expect(logicalClass(token)).toBeNull()
    }
  })

  it('finds classes in strings and templates, not in prose or comments', () => {
    expect(
      found(
        `// ml-2 in a comment
         const a = <div className={cn('flex ml-2', open && \`pr-3 \${x}\`)}>3 days left</div>`
      )
    ).toEqual(['ml-2 use ms-2', 'pr-3 use pe-3'])
  })

  it('finds direction icons that do not turn round in a right-to-left page', () => {
    expect(
      found(
        `const a = <>
          <ChevronRightIcon className="size-4" />
          <ArrowLeftIcon />
          <ChevronLeftIcon className="rtl:-scale-x-100 size-4" />
          <ChevronRightIcon className={cn('size-3', 'rtl:rotate-180')} />
          <ChevronDownIcon className="size-4" />
        </>`
      )
    ).toEqual(['<ChevronRightIcon> add rtl:-scale-x-100', '<ArrowLeftIcon> add rtl:-scale-x-100'])
  })

  it('finds direction icons passed by reference, not imports, keys or key names', () => {
    expect(
      found(
        `import { ArrowLeft, ChevronRightIcon } from 'lucide-react'
         const keys = { ArrowLeft: -1, ArrowRight: 1 }
         const a = <ToolbarButton icon={ArrowLeft} />
         const b = { icon: ChevronRightIcon }`
      )
    ).toEqual([
      'ArrowLeft passed by reference: pass a component that renders it with rtl:-scale-x-100',
      'ChevronRightIcon passed by reference: pass a component that renders it with rtl:-scale-x-100',
    ])
  })

  it('finds a chevron turned a quarter with no rtl: turn beside it', () => {
    expect(
      found(
        `const a = <>
          <ChevronDownIcon className={\`size-3 \${open ? '' : '-rotate-90'}\`} />
          <ChevronDownIcon className={open ? '' : '-rotate-90 rtl:rotate-90'} />
          <ChevronRightIcon className={cn('rtl:-scale-x-100', open && 'rotate-90 rtl:-rotate-90')} />
          <ChevronDownIcon className={cn(open && 'rotate-180')} />
        </>`
      )
    ).toEqual(['<ChevronDownIcon> add an rtl: turn the other way'])
  })

  it('finds a sideways move with no rtl: move in the same classes', () => {
    expect(
      found(
        `const a = 'data-checked:translate-x-4 data-unchecked:translate-x-0'
         const b = 'data-checked:translate-x-4 rtl:data-checked:-translate-x-4'
         const c = 'left-1/2 -translate-x-1/2 translate-x-0 -translate-x-[50%]'`
      )
    ).toEqual([
      'data-checked:translate-x-4 add an rtl: move the other way',
      'left-1/2 use start-1/2',
    ])
  })

  it('finds arrows typed as text, as characters or entities, not in strings or comments', () => {
    expect(
      found(
        `// Stage 1 → Stage 2
         const label = 'from → to'
         const a = <>
           <span>&larr; Previous</span>
           <span>Next →</span>
           <span>Next</span>
         </>`
      )
    ).toEqual([
      'arrow in text: use a direction icon with rtl:-scale-x-100',
      'arrow in text: use a direction icon with rtl:-scale-x-100',
    ])
  })

  it('finds arrows a JSX expression renders as a string, a template or either side of a condition', () => {
    const arrow = 'arrow in text: use a direction icon with rtl:-scale-x-100'
    expect(
      found(
        `const a = <>
           <span>{'→'}</span>
           <span>{\`Next →\`}</span>
           <span>{open ? '←' : 'Close'}</span>
           <span>{done && '&rarr;'}</span>
           <span title={label('from → to')}>{'Next'}</span>
         </>`
      )
    ).toEqual([arrow, arrow, arrow, arrow])
  })
})
