import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Route as OpenHandoffRoute } from '../auth.open-handoff'
import { Route as OriginTransferRoute } from '../auth.origin-transfer'

const INLINE_SCRIPT = new RegExp('<script[^>]*>([\\s\\S]*?)</script', 'gi')

type HandoffRoute = typeof OpenHandoffRoute | typeof OriginTransferRoute

function renderRedirect(route: HandoffRoute, to: string): string {
  vi.spyOn(route, 'useLoaderData').mockReturnValue({ kind: 'redirect', to, cookies: [] })
  return renderToStaticMarkup(createElement(route.options.component as ComponentType))
}

/** The inline scripts an HTML parser finds: each runs from its tag to the first closing tag. */
function inlineScripts(html: string): string[] {
  return [...html.matchAll(INLINE_SCRIPT)].map((match) => match[1])
}

function count(html: string, text: string): number {
  return html.toLowerCase().split(text).length - 1
}

/** Runs the page's one script against a stand-in window and returns where it navigated. */
function navigatedTo(html: string): string[] {
  const scripts = inlineScripts(html)
  expect(scripts).toHaveLength(1)
  const targets: string[] = []
  const windowDouble = { location: { replace: (target: string) => targets.push(target) } }
  new Function('window', scripts[0])(windowDouble)
  return targets
}

const routes: Array<[string, HandoffRoute]> = [
  ['/auth/open-handoff', OpenHandoffRoute],
  ['/auth/origin-transfer', OriginTransferRoute],
]

afterEach(() => {
  vi.restoreAllMocks()
})

describe.each(routes)('%s redirect script', (_path, route) => {
  it('redirects to an ordinary target', () => {
    const to = '/admin/settings/general?tab=team&view=all#members'
    expect(navigatedTo(renderRedirect(route, to))).toEqual([to])
  })

  it('keeps a target holding markup inside the script as one string', () => {
    const to = '/board</script><script>window.location.replace("/elsewhere")</script><!--'
    const html = renderRedirect(route, to)

    expect(navigatedTo(html)).toEqual([to])
    expect(count(html, '<script')).toBe(1)
    expect(count(html, '</script')).toBe(1)
  })

  it('escapes the line separators a script cannot hold raw', () => {
    const to = '/board?q=a\u2028b\u2029c&x=1'
    const html = renderRedirect(route, to)

    expect(inlineScripts(html)[0]).not.toMatch(/[\u2028\u2029&]/)
    expect(navigatedTo(html)).toEqual([to])
  })
})
