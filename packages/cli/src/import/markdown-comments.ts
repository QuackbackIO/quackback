import type { Html, Nodes, Root } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'

// Collect comments only on the original parse. Removing an inline comment
// can join adjacent text nodes, but must preserve all other nesting.
function structure(node: Nodes, comments?: Html[]): string {
  if (comments && node.type === 'html' && node.value.includes('<!--')) {
    comments.push(node)
    return ''
  }
  if (!('children' in node)) return node.type
  const types: string[] = []
  for (const child of node.children) {
    const type = structure(child, comments)
    if (type && !(type === 'text' && types.at(-1) === 'text')) types.push(type)
  }
  return node.type + '(' + types.join() + ')'
}

export function removeComments(text: string, root: Root) {
  const before: string[] = []
  const lines = new Map<number, number>()
  const parts: string[] = []
  let cursor = 0
  for (const [i, block] of root.children.entries()) {
    const comments: Html[] = []
    const type = structure(block, comments)
    for (const comment of comments) {
      const { start, end } = comment.position!
      const standalone = block === comment && root.children[i - 1]?.type !== 'list'
      if (
        (block.type !== 'paragraph' && !standalone) ||
        comment.value.trim().replace(/<!--[\s\S]*?-->\s*/gy, '')
      ) {
        const prefix = comment.value.slice(0, comment.value.indexOf('<!--'))
        return { line: start.line + prefix.split(/\r\n|\r|\n/).length - 1 }
      }
      lines.set(before.length, start.line)
      parts.push(text.slice(cursor, start.offset), comment.value.replace(/[^\r\n]/g, ''))
      cursor = end.offset!
    }
    if (type) before.push(type)
  }
  if (!parts.length) return { text, root }
  const cleaned = parts.join('') + text.slice(cursor)
  const parsed = fromMarkdown(cleaned)
  const changed = before.findIndex(
    (type, i) => !parsed.children[i] || type !== structure(parsed.children[i])
  )
  if (changed !== -1 || before.length !== parsed.children.length)
    return { line: lines.get(changed) ?? lines.values().next().value! }
  return { text: cleaned, root: parsed }
}
