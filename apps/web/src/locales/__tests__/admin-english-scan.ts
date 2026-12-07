/**
 * Finds English written in admin code rather than in the catalog: text
 * between tags and templates shown there, the props people read (labels,
 * placeholders, titles, descriptions, aria-labels and the like, and any prop
 * named like one, `submitLabel`), the same fields on plain objects, variables
 * named like one, toast messages and the fallback words of an error helper,
 * including each text a choice or a fallback can show
 * (`busy ? 'Saving…' : 'Save'`, `name ?? 'Unnamed'`), the default value of
 * a parameter or prop that holds copy (`cancelLabel = 'Cancel'`), and copy a
 * function returns (`return 'Empty message'`). A message's
 * English beside its id (`defaultMessage`, `<FormattedMessage>`) is the
 * catalog's own and is not counted.
 */
import { parseSource, walk, type Finding, type Node } from './admin-ratchet'
import { SUPPORTED_LOCALES } from '../../lib/shared/i18n'

/** Product languages other than English: a text under one of these keys is in that language. */
const OTHER_LANGUAGE_KEYS: ReadonlySet<string> = new Set(
  SUPPORTED_LOCALES.filter((code) => code !== 'en')
)

/** Props and object fields whose text a person reads. */
export const READ_PROPS = new Set([
  'label',
  'placeholder',
  'title',
  'description',
  'aria-label',
  'alt',
  'tooltip',
  'emptyText',
  'helperText',
  'hint',
  'confirmLabel',
  'cancelLabel',
  'heading',
  'subtitle',
  'emptyMessage',
  'actionLabel',
  'searchPlaceholder',
  'srTitle',
  'hintAction',
])

/**
 * Props that hold either copy or a value: a section a header names
 * (`section="Incidents"`) or a key (`section="overview"`). Only a text that
 * starts with a capital counts.
 */
const CAPITALISED_READ_PROPS = new Set(['section'])

/**
 * A parameter or destructured prop whose default a person reads: a read prop,
 * `children`, or a name ending in one (`warningTitle`, `loadingMessage`,
 * `hintAction`). Other defaults (`variant = 'outline'`, a class list) are values.
 */
const READ_BINDING = /[a-z](Label|Message|Title|Description|Placeholder|Text|Hint|Heading|Action)$/

export function readsBinding(name: string): boolean {
  return READ_PROPS.has(name) || name === 'children' || READ_BINDING.test(name)
}

/** Calls whose first argument a person reads: toasts and the browser's own dialogs. */
const READ_CALLS = /^(toast(\.(success|error|info|warning|message|loading))?|alert|confirm)$/

/** Calls whose second argument is the words shown when an error has none of its own. */
const FALLBACK_CALLS = /^(errorText|unplannedErrorText|toastError)$/

/** A message key or a path: lowercase parts joined by dots, colons or slashes. */
const KEY_OR_PATH = /^[a-z0-9_-]+([.:/#][a-z0-9_-]+)+$/

/**
 * Whether a text reads as words, not a key, a path, a class or a URL. Text
 * between tags and in a read prop is shown as it is, so a single lowercase
 * word there counts (`loose`); in other places a lone lowercase token is
 * usually a value.
 */
export function hasWords(text: string, loose = false): boolean {
  const trimmed = text.trim()
  if (!/[A-Za-z]{2,}/.test(trimmed)) return false
  if (loose ? KEY_OR_PATH.test(trimmed) : /^[a-z0-9_\-./:#@{}$]+$/.test(trimmed)) return false
  return !/^(https?:|\/|#|var\(|[a-z-]+:)/.test(trimmed)
}

/** A returned text that reads as copy: a capital, then a lowercase letter (`Empty message`, `Untitled`), not a constant (`GET`) or a value. */
const READS_AS_COPY = /^[A-Z][a-z]/

/** Where a value goes into a template's text. */
const VALUE = '{…}'

function literal(node: Node | null | undefined): string | null {
  if (!node) return null
  if (node.type === 'StringLiteral') return node.value as string
  if (node.type === 'TemplateLiteral') {
    return (node.quasis as Node[])
      .map((quasi) => (quasi.value as { cooked: string }).cooked)
      .join(VALUE)
  }
  if (node.type === 'JSXExpressionContainer') return literal(node.expression as Node)
  return null
}

/**
 * The texts a choice or a fallback shows (`a ? 'Save' : 'Saving…'`,
 * `name ?? 'Unnamed'`, `label || 'Remove'`): the literal at each branch, never
 * the condition or the left side of an `&&`.
 */
function branchLiterals(node: Node | null | undefined): string[] {
  if (!node) return []
  if (node.type === 'JSXExpressionContainer') return branchLiterals(node.expression as Node)
  if (node.type === 'ConditionalExpression') {
    return [...branchLiterals(node.consequent as Node), ...branchLiterals(node.alternate as Node)]
  }
  if (node.type === 'LogicalExpression') {
    const right = branchLiterals(node.right as Node)
    return node.operator === '&&' ? right : [...branchLiterals(node.left as Node), ...right]
  }
  const text = literal(node)
  return text === null ? [] : [text]
}

/** A choice or a fallback, whose branches `branchLiterals` reads. */
function isBranching(node: Node | null | undefined): boolean {
  const inner = node?.type === 'JSXExpressionContainer' ? (node.expression as Node) : node
  return inner?.type === 'ConditionalExpression' || inner?.type === 'LogicalExpression'
}

function calleeName(node: Node): string {
  if (node.type === 'Identifier') return node.name as string
  // `log().warn(…)`: a logger reached through a call reads as `log().warn`.
  if (node.type === 'CallExpression' && (node.arguments as Node[]).length === 0) {
    const inner = calleeName(node.callee as Node)
    return inner ? `${inner}()` : ''
  }
  if (node.type === 'MemberExpression' && !node.computed) {
    const object = calleeName(node.object as Node)
    return object ? `${object}.${(node.property as Node).name as string}` : ''
  }
  return ''
}

function jsxName(node: Node): string {
  if (node.type === 'JSXIdentifier') return node.name as string
  if (node.type === 'JSXMemberExpression') {
    return `${jsxName(node.object as Node)}.${jsxName(node.property as Node)}`
  }
  return ''
}

function keyName(node: Node): string | null {
  const key = node.key as Node
  if (node.computed) return null
  if (key.type === 'Identifier') return key.name as string
  if (key.type === 'StringLiteral') return key.value as string
  return null
}

/** A message descriptor (`{ id, defaultMessage, description }`): its fields are the catalog's. */
function isMessageDescriptor(object: Node): boolean {
  return (object.properties as Node[]).some(
    (property) => property.type === 'ObjectProperty' && keyName(property) === 'defaultMessage'
  )
}

/**
 * A literal anywhere else that reads as a sentence or a phrase: a word, a
 * space and a lowercase word (`Manual (assign the team only)`,
 * `${used} of ${cap} seats`), unless it is a class list or a value. Catches
 * copy built in a lookup table, a variable or a template before it reaches a
 * read prop under another name.
 */
export function readsAsPhrase(text: string): boolean {
  const words = text.replaceAll(VALUE, ' Xx ').replace(/\s+/g, ' ').trim()
  if (!/[A-Za-z]{2,}[,.:;!?)]? \(?[a-z]{2,}/.test(words)) return false
  // A class list (`flex items-center gap-2`) or a list of keys: every token
  // lowercase, at least one of them shaped like a class or a key.
  const tokens = words.split(' ').filter((token) => token !== 'Xx')
  const lowercase = tokens.every((token) => !/[A-Z]/.test(token))
  if (lowercase && tokens.some((token) => /[-:[\]/=_.#]/.test(token))) return false
  return hasWords(words, true)
}

/**
 * Calls whose arguments are not page copy: logging, class names, DOM and
 * storage keys, and the admin page title (`adminPageHead`), which stays
 * English because analytics and support links read it.
 */
const UNSHOWN_CALLS =
  /^(console|log|logger)(\(\))?\.|^(cn|clsx|cva|twMerge|require|invariant|assert|adminPageHead)$|(^|\.)(matchMedia|querySelector|querySelectorAll|getElementById|setAttribute|getAttribute|addEventListener|removeEventListener|setItem|getItem|removeItem)$/

/** Props whose value is a value, not words: classes, ids, links, keys. */
const VALUE_PROPS =
  /^(className|class|id|key|href|to|src|type|name|value|role|variant|size|side|align|as|method|target|rel|htmlFor|form|autoComplete|inputMode|pattern|style|data-[\w-]+|aria-(describedby|labelledby|controls))$/

export function scanEnglish(source: string, file: string): Finding[] {
  const program = parseSource(source, file)
  if (!program) return []
  const findings: Finding[] = []
  // Texts already counted, so the phrase rule does not count a literal a
  // rule above it has read (or let pass) a second time.
  const seen = new Set<string>()
  const add = (
    node: Node,
    text: string,
    show: (text: string) => string = (t) => `"${t}"`,
    loose = false
  ) => {
    const collapsed = text.replace(/\s+/g, ' ').trim()
    seen.add(collapsed)
    if (!hasWords(collapsed.replaceAll(VALUE, ' ').trim(), loose)) return
    findings.push({ line: node.loc?.start.line ?? 0, text: show(collapsed) })
  }

  walk(program, (node, parent) => {
    switch (node.type) {
      case 'JSXText':
        add(node, node.value as string, undefined, true)
        return
      case 'JSXExpressionContainer': {
        // `{busy ? 'Saving…' : 'Save'}` between tags shows one of its texts,
        // and `{`${n} services`}` shows its template's words.
        const child = parent?.type === 'JSXElement' || parent?.type === 'JSXFragment'
        if (child && isBranching(node)) {
          for (const text of branchLiterals(node)) add(node, text, undefined, true)
        } else if (child && (node.expression as Node).type === 'TemplateLiteral') {
          const text = literal(node)
          if (text !== null) add(node, text, undefined, true)
        }
        return
      }
      case 'JSXOpeningElement': {
        // A <FormattedMessage>'s attributes are its catalog entry.
        if (jsxName(node.name as Node) === 'FormattedMessage') return false
        return
      }
      case 'JSXAttribute': {
        // A read prop, or any prop named like one (`submitLabel`, `emptyTitle`).
        const name = jsxName(node.name as Node)
        if (VALUE_PROPS.test(name)) return false
        const capitalisedOnly = CAPITALISED_READ_PROPS.has(name)
        if (!readsBinding(name) && !capitalisedOnly) return
        const value = node.value as Node
        const texts = isBranching(value) ? branchLiterals(value) : [literal(value)]
        for (const text of texts) {
          if (text === null || (capitalisedOnly && !/^[A-Z]/.test(text))) continue
          add(node, text, (t) => `${name}="${t}"`, true)
        }
        return
      }
      case 'CallExpression': {
        const callee = calleeName(node.callee as Node)
        if (/(^|\.)(formatMessage|defineMessages?)$/.test(callee)) return false
        if (UNSHOWN_CALLS.test(callee)) return false
        const fallback = FALLBACK_CALLS.test(callee)
        if (!READ_CALLS.test(callee) && !fallback) return
        const shown = (node.arguments as Node[])[fallback ? 1 : 0]
        const texts = isBranching(shown) ? branchLiterals(shown) : [literal(shown)]
        for (const text of texts) {
          if (text !== null) add(node, text, (t) => `${callee}(${fallback ? '…, ' : ''}"${t}")`)
        }
        return
      }
      case 'AssignmentPattern': {
        // `{ cancelLabel = 'Cancel' }` or `'aria-label': ariaLabel = '…'`: the
        // name a caller sets is the prop's key when there is one.
        const left = node.left as Node
        const name =
          parent?.type === 'ObjectProperty' && parent.value === node
            ? keyName(parent)
            : left.type === 'Identifier'
              ? (left.name as string)
              : null
        if (!name || !readsBinding(name)) return
        const text = literal(node.right as Node)
        if (text !== null) add(node, text, (t) => `${name} = "${t}"`, true)
        return
      }
      case 'ReturnStatement':
      case 'ArrowFunctionExpression': {
        // `return 'Empty message'` or `() => 'Untitled'`: a function that
        // hands back a sentence or a capitalised word is handing back copy.
        const value = (node.type === 'ReturnStatement' ? node.argument : node.body) as Node | null
        if (!value || value.type === 'BlockStatement') return
        const texts = isBranching(value) ? branchLiterals(value) : [literal(value)]
        for (const text of texts) {
          if (text !== null && READS_AS_COPY.test(text)) add(node, text, (t) => `return "${t}"`)
        }
        return
      }
      case 'VariableDeclarator': {
        // `const description = canPublish ? 'Running incidents needs…' : '…'`:
        // a variable named like a read prop holds what it is handed to.
        const id = node.id as Node
        if (id.type !== 'Identifier' || !readsBinding(id.name as string)) return
        const init = node.init as Node | null
        const texts = isBranching(init) ? branchLiterals(init) : [literal(init)]
        for (const text of texts) {
          if (text !== null && /^[A-Z]/.test(text)) add(node, text, (t) => `${id.name} = "${t}"`)
        }
        return
      }
      case 'ObjectExpression':
        if (isMessageDescriptor(node)) return false
        return
      case 'ObjectProperty': {
        const name = keyName(node)
        if (!name || !readsBinding(name)) return
        const value = node.value as Node
        const texts = isBranching(value) ? branchLiterals(value) : [literal(value)]
        // A field that starts with a capital reads as copy; a lowercase one
        // is usually a value (an icon name, a key).
        for (const text of texts) {
          if (text !== null && /^[A-Z]/.test(text)) add(node, text, (t) => `${name}: "${t}"`)
        }
        return
      }
      case 'ImportDeclaration':
      case 'ExportAllDeclaration':
      case 'TSTypeAnnotation':
      case 'TSTypeAliasDeclaration':
      case 'TSInterfaceDeclaration':
      case 'TSLiteralType':
      case 'NewExpression':
        return false
      case 'StringLiteral':
      case 'TemplateLiteral': {
        if (!parent) return
        // A key, a comparison with a value or a case of a switch is a value.
        if (parent.type === 'ObjectProperty' && parent.key === node) return
        if (parent.type === 'MemberExpression' && parent.property === node) return
        if (parent.type === 'SwitchCase' || parent.type === 'TaggedTemplateExpression') return
        if (parent.type === 'BinaryExpression' && /^[!=]==?$/.test(parent.operator as string))
          return
        if (parent.type === 'JSXAttribute') return
        // A language's own words in a table keyed by language (`fil: 'Mga
        // notification'`) are that language, even when they look English.
        if (parent.type === 'ObjectProperty' && OTHER_LANGUAGE_KEYS.has(keyName(parent) ?? ''))
          return
        const text = literal(node)
        if (text === null || seen.has(text.replace(/\s+/g, ' ').trim())) return
        if (readsAsPhrase(text)) add(node, text)
        return
      }
      default:
        return
    }
  })
  return findings
}
