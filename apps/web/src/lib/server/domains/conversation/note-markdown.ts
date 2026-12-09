/**
 * Turn an internal note written as markdown (REST API, MCP) into the rich doc
 * the inbox composer would have produced, @mentions included.
 *
 * A mention is the composer's own directive, `[@ id="principal_..." label="Name"]`.
 * Only a current teammate's id becomes a mention node, so it gets the same
 * mention rows and notices as a mention typed in the inbox. Any other id
 * (unknown, a customer, an API key, a removed teammate) is read as the plain
 * text `@Name`, so a note never holds a mention that points nowhere and never
 * shows an id.
 */
import { db, principal, inArray } from '@/lib/server/db'
import { noteMarkdownToTiptapJson } from '@/lib/server/markdown-tiptap'
import { sanitizeTiptapContent } from '@/lib/server/sanitize-tiptap'
import { extractMentions } from '@/lib/server/domains/posts/extract-mentions'
import { isTeamMember } from '@/lib/shared/roles'
import type { TiptapContent } from '@/lib/shared/schemas/posts'
import type { PrincipalId } from '@quackback/ids'

export async function noteMarkdownToContentJson(markdown: string): Promise<TiptapContent> {
  const doc = sanitizeTiptapContent(noteMarkdownToTiptapJson(markdown)) as TiptapContent
  const ids = extractMentions(doc)
  if (ids.size === 0) return doc
  const rows = await db
    .select({ id: principal.id, type: principal.type, role: principal.role })
    .from(principal)
    .where(inArray(principal.id, Array.from(ids)))
  const teammates = new Set<string>(
    rows.filter((r) => r.type === 'user' && isTeamMember(r.role)).map((r) => r.id)
  )
  return keepTeammateMentions(doc, teammates)
}

function keepTeammateMentions(node: TiptapContent, teammates: ReadonlySet<string>): TiptapContent {
  if (node.type === 'mention') {
    const id = node.attrs?.id as PrincipalId | undefined
    if (id && teammates.has(id)) return node
    const label = typeof node.attrs?.label === 'string' ? node.attrs.label : ''
    const text = `@${label || 'someone'}`
    return node.marks ? { type: 'text', text, marks: node.marks } : { type: 'text', text }
  }
  if (!Array.isArray(node.content)) return node
  const content = node.content.map((child) => keepTeammateMentions(child, teammates))
  return { ...node, content: mergeAdjacentText(content) }
}

/** Join neighbouring text runs with the same marks, as the editor stores them. */
function mergeAdjacentText(nodes: TiptapContent[]): TiptapContent[] {
  const out: TiptapContent[] = []
  for (const node of nodes) {
    const prev = out[out.length - 1]
    if (
      prev?.type === 'text' &&
      node.type === 'text' &&
      JSON.stringify(prev.marks ?? []) === JSON.stringify(node.marks ?? [])
    ) {
      out[out.length - 1] = { ...prev, text: `${prev.text ?? ''}${node.text ?? ''}` }
    } else {
      out.push(node)
    }
  }
  return out
}
