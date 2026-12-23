import type { JSONContent } from '@tiptap/core'

/** The most nodes a stored document keeps. */
export const MAX_STORED_NODES = 5000

/** The deepest a stored node may sit, counting the document as depth 0. */
export const MAX_STORED_DEPTH = 20

/** Containers whose children are blocks, so an inline node needs a paragraph. */
const BLOCK_CONTAINERS = new Set([
  'doc',
  'blockquote',
  'listItem',
  'taskItem',
  'tableCell',
  'tableHeader',
])

/**
 * `doc` with each image that sits directly in a block container moved into a
 * paragraph of its own. The Markdown parser writes a standalone image as a
 * block, while the editor's image is inline: a document that holds one opens,
 * but the editor refuses later edits to it.
 *
 * The paragraphs count toward the limits past which storing a document drops
 * nodes. An image they would push past the depth limit, and every image when
 * they would pass the node limit, stays where it is, so none is lost.
 *
 * Returns `doc` itself when nothing moves, and never changes its input. The
 * walk is iterative because a parsed document can nest deeper than the stack.
 */
export function wrapBlockImages<T extends JSONContent>(doc: T): T {
  // Parents come before their children, so the reverse order rebuilds from the leaves up.
  const visited: { node: JSONContent; parent: number; index: number; depth: number }[] = [
    { node: doc, parent: -1, index: 0, depth: 0 },
  ]
  const wrapped = new Set<number>()
  for (let at = 0; at < visited.length; at++) {
    const { node, depth, parent } = visited[at]!
    if (
      node?.type === 'image' &&
      parent >= 0 &&
      BLOCK_CONTAINERS.has(visited[parent]!.node.type ?? '') &&
      depth < MAX_STORED_DEPTH
    ) {
      wrapped.add(at)
    }
    if (!Array.isArray(node?.content)) continue
    node.content.forEach((child, index) =>
      visited.push({ node: child, parent: at, index, depth: depth + 1 })
    )
  }
  if (wrapped.size === 0 || visited.length + wrapped.size > MAX_STORED_NODES) return doc

  const contents = new Map<number, JSONContent[]>()
  for (let at = visited.length - 1; at > 0; at--) {
    const { node, parent, index } = visited[at]!
    const content = contents.get(at)
    if (!content && !wrapped.has(at)) continue
    const next = content ? { ...node, content } : node
    const siblings = contents.get(parent) ?? [...visited[parent]!.node.content!]
    siblings[index] = wrapped.has(at) ? { type: 'paragraph', content: [next] } : next
    contents.set(parent, siblings)
  }
  return { ...doc, content: contents.get(0)! }
}
