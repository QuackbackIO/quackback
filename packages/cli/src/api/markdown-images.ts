import type { Definition, Image, Nodes } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { sanitize, usage } from '../result'

export function checkMarkdownImages(content: string, kind: 'article' | 'changelog' | 'publish') {
  if (!content.includes('![')) return
  const stack: Nodes[] = [fromMarkdown(content)]
  const definitions = new Map<string, Definition>()
  const references = new Set<string>()
  function check(node: Definition | Image) {
    if (node.url.startsWith('/api/storage/') || /^data:image\//i.test(node.url)) return
    if (/^https?:\/\//i.test(node.url) && URL.canParse(node.url)) return
    const path = sanitize(node.url.split(/[?#]/, 1)[0]).slice(0, 250)
    usage(
      `Local image ${path} on line ${node.position?.start.line}. Run quackback assets ${kind}-image --file <path> and use the returned URL.`
    )
  }
  while (stack.length) {
    const node = stack.pop()!
    if (kind === 'publish' && (node.type === 'image' || node.type === 'imageReference'))
      usage(
        `Image on line ${node.position?.start.line}. Remove it or use quackback changelog create.`
      )
    if (node.type === 'image') check(node)
    if (node.type === 'imageReference') references.add(node.identifier)
    if (node.type === 'definition' && !definitions.has(node.identifier))
      definitions.set(node.identifier, node)
    if ('children' in node)
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!)
  }
  for (const id of references) {
    const definition = definitions.get(id)
    if (definition) check(definition)
  }
}
