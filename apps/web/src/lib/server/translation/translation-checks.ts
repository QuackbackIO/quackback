/**
 * The checks an AI translation passes before it is offered: the same code
 * blocks and inline code, every link, image and embed target kept, the same
 * headings, nothing empty, and every never-translate word still there.
 *
 * They compare rich bodies, not Markdown, so content lost in the Markdown
 * round trip counts as lost.
 */
import type { JSONContent } from '@tiptap/core'
import type {
  TiptapContent,
  TranslationCheckProblem,
  TranslationCheckResult,
} from '@/lib/server/db'

const IMAGE_TYPES = new Set(['image', 'resizableImage', 'chatImage'])
const EMBED_TYPES = new Set(['youtube', 'video', 'quackbackEmbed'])

interface BodyParts {
  codeBlocks: string[]
  inlineCode: string[]
  links: string[]
  images: string[]
  embeds: string[]
  headings: number[]
  text: string
}

function textOf(node: JSONContent): string {
  if (node.type === 'text') return node.text ?? ''
  return (node.content ?? []).map(textOf).join('')
}

function embedKey(node: JSONContent): string {
  const attrs = (node.attrs ?? {}) as Record<string, unknown>
  const target = attrs.src ?? attrs.url ?? attrs.href ?? attrs.id
  return `${node.type}:${typeof target === 'string' ? target : JSON.stringify(attrs)}`
}

function partsOf(body: TiptapContent | JSONContent | null | undefined): BodyParts {
  const parts: BodyParts = {
    codeBlocks: [],
    inlineCode: [],
    links: [],
    images: [],
    embeds: [],
    headings: [],
    text: '',
  }
  const texts: string[] = []
  const visit = (node: JSONContent) => {
    const type = node.type ?? ''
    if (type === 'codeBlock') {
      parts.codeBlocks.push(textOf(node))
      return
    }
    if (type === 'heading') parts.headings.push(Number(node.attrs?.level ?? 1))
    if (IMAGE_TYPES.has(type) && typeof node.attrs?.src === 'string')
      parts.images.push(node.attrs.src)
    if (EMBED_TYPES.has(type)) parts.embeds.push(embedKey(node))
    if (type === 'text') {
      texts.push(node.text ?? '')
      for (const mark of node.marks ?? []) {
        if (mark.type === 'code') parts.inlineCode.push(node.text ?? '')
        if (mark.type === 'link' && typeof mark.attrs?.href === 'string') {
          parts.links.push(mark.attrs.href)
        }
      }
    }
    for (const child of node.content ?? []) visit(child)
  }
  if (body) visit(body as JSONContent)
  parts.text = texts.join(' ')
  return parts
}

const sameList = (a: string[], b: string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i])

const clip = (s: string) => (s.length > 80 ? `${s.slice(0, 77)}...` : s)

function sortedCopy(list: string[]): string[] {
  return [...list].sort()
}

export interface TranslationCheckInput {
  source: { title: string; body: TiptapContent | null }
  result: { title: string; body: TiptapContent | null }
  /** Words never to translate; each one in the source must be in the result. */
  protectedTerms?: readonly string[]
}

export function checkTranslation(input: TranslationCheckInput): TranslationCheckResult {
  const source = partsOf(input.source.body)
  const result = partsOf(input.result.body)
  const problems: TranslationCheckProblem[] = []

  if (!input.result.title.trim() || (source.text.trim() && !result.text.trim())) {
    problems.push({ code: 'empty' })
  }

  if (!sameList(source.codeBlocks, result.codeBlocks)) {
    const changed =
      source.codeBlocks.find((c, i) => result.codeBlocks[i] !== c) ?? source.codeBlocks[0] ?? ''
    problems.push({ code: 'code_block_changed', detail: clip(changed) })
  } else if (!sameList(sortedCopy(source.inlineCode), sortedCopy(result.inlineCode))) {
    const kept = new Set(result.inlineCode)
    const changed = source.inlineCode.find((c) => !kept.has(c)) ?? result.inlineCode[0] ?? ''
    problems.push({ code: 'code_block_changed', detail: clip(changed) })
  }

  const resultLinks = new Set(result.links)
  for (const href of new Set(source.links)) {
    if (!resultLinks.has(href)) problems.push({ code: 'link_missing', detail: clip(href) })
  }
  const resultImages = new Set(result.images)
  for (const src of new Set(source.images)) {
    if (!resultImages.has(src)) problems.push({ code: 'image_missing', detail: clip(src) })
  }
  const resultEmbeds = new Set(result.embeds)
  for (const key of new Set(source.embeds)) {
    if (!resultEmbeds.has(key)) {
      problems.push({ code: 'embed_missing', detail: clip(key.slice(key.indexOf(':') + 1)) })
    }
  }

  if (!sameList(source.headings.map(String), result.headings.map(String))) {
    const outline = (h: number[]) => h.map((l) => `H${l}`).join(' ') || 'none'
    problems.push({
      code: 'headings_changed',
      detail: `${outline(source.headings)} -> ${outline(result.headings)}`,
    })
  }

  const sourceText = `${input.source.title} ${source.text}`
  const resultText = `${input.result.title} ${result.text}`
  for (const term of input.protectedTerms ?? []) {
    if (term && sourceText.includes(term) && !resultText.includes(term)) {
      problems.push({ code: 'term_changed', detail: term })
    }
  }

  return { ok: problems.length === 0, problems }
}

/** An address at the start of a target, up to the last character a web
 *  address may carry (RFC 3986). */
const ADDRESS_START = /^(?:https?:\/\/|www\.)[\w\-.~:/?#[\]@!$&'*+,;=%]+/i
/** An address whose host is closed by a path, query or fragment. */
const HOST_CLOSED = /^(?:https?:\/\/|www\.)[^/?#]+[/?#]/i
const TRAILING_PUNCTUATION = /[.,;:!?']+$/u

/**
 * A link target or written address as compared. Languages written without
 * spaces (Chinese, Japanese, Thai) put the next word right after an address,
 * and the Markdown round trip links the two together; such an address is cut
 * where its characters end, but only once a path, query or fragment has
 * closed its host, so the cut can never change where the link goes.
 */
function addressOf(target: string): string {
  const start = target.match(ADDRESS_START)?.[0]
  if (!start) return target
  if (start !== target && !HOST_CLOSED.test(start)) return target
  return start.replace(TRAILING_PUNCTUATION, '')
}

function targetsOf(body: TiptapContent | null): Set<string> {
  const parts = partsOf(body)
  // Web addresses written as text.
  const written = parts.text.match(/\b(?:https?:\/\/|www\.)[\w\-.~:/?#[\]@!$&'*+,;=%]+/gi)
  const addresses = [...parts.links, ...(written ?? [])].map(addressOf)
  return new Set([...addresses, ...parts.images, ...parts.embeds])
}

/**
 * The link, image and embed targets, and web addresses written as text, that
 * the result has and the source does not. A translation sent without a
 * person's review must add none.
 */
export function addedTargets(source: TiptapContent | null, result: TiptapContent | null): string[] {
  const kept = targetsOf(source)
  return [...targetsOf(result)].filter((target) => !kept.has(target))
}

/** Every target the source has, both as written and as compared. */
function sourceTargetsOf(source: TiptapContent | null): Set<string> {
  return new Set([...partsOf(source).links, ...targetsOf(source)])
}

/**
 * The result with each link that the Markdown round trip ran on into the next
 * word ("https://example.com/help获取帮助", in a language written without
 * spaces) cut back to the address the source has: the link goes where the
 * source's does, and the words after it leave the link.
 */
export function cutRunOnLinks(source: TiptapContent | null, result: TiptapContent): TiptapContent {
  const kept = sourceTargetsOf(source)
  const visit = (node: JSONContent): JSONContent[] => {
    if (node.type === 'text') {
      const link = node.marks?.find((m) => m.type === 'link')
      const href = link?.attrs?.href
      if (!link || typeof href !== 'string' || kept.has(href)) return [node]
      const address = addressOf(href)
      if (address === href || !kept.has(address)) return [node]
      const marks = (node.marks ?? []).map((m) =>
        m === link ? { ...m, attrs: { ...m.attrs, href: address } } : m
      )
      const text = node.text ?? ''
      const tail = href.slice(address.length)
      if (!text.endsWith(tail) || text.length === tail.length) return [{ ...node, marks }]
      const words: JSONContent = { type: 'text', text: tail }
      const rest = (node.marks ?? []).filter((m) => m !== link)
      if (rest.length > 0) words.marks = rest
      return [{ ...node, text: text.slice(0, text.length - tail.length), marks }, words]
    }
    if (!node.content) return [node]
    return [{ ...node, content: node.content.flatMap(visit) }]
  }
  return visit(result as JSONContent)[0] as TiptapContent
}

/**
 * The link targets of the result that the source does not have character for
 * character. A translation sent without a person's review must have none:
 * a link goes only where the source's links and written addresses go.
 */
export function inexactLinkTargets(
  source: TiptapContent | null,
  result: TiptapContent | null
): string[] {
  const kept = sourceTargetsOf(source)
  return [...new Set(partsOf(result).links)].filter((href) => !kept.has(href))
}
