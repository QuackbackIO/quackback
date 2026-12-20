import { SaxesParser } from 'saxes'

// Accept a single urlset only. Ignore XML extensions such as image:loc.
// A partial sitemap or an index must never look like a complete site.
export function sitemapLocations(xml: string) {
  const parser = new SaxesParser({ xmlns: true })
  const stack: string[] = [],
    urls: string[] = []
  let value = ''
  parser.on('doctype', () => {
    throw Error('doctype')
  })
  parser.on('opentag', (tag) => {
    if (!stack.length && tag.local !== 'urlset') throw Error('root')
    if (stack.length >= 32 || stack.join('/') === 'urlset/url/loc') throw Error('nesting')
    stack.push(tag.local)
    value = ''
  })
  parser.on('text', (s) => {
    value += s
  })
  parser.on('cdata', (s) => {
    value += s
  })
  parser.on('closetag', () => {
    if (stack.join('/') === 'urlset/url/loc') {
      const location = value.trim()
      if (!location || location.length > 2048 || urls.length >= 2000) throw Error('size')
      urls.push(location)
    }
    stack.pop()
    value = ''
  })
  parser.write(xml).close()
  if (!urls.length) throw Error('empty')
  return urls
}
