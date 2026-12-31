import { WidgetViewLoadError } from './lazy-widget-view'

const preloadFailure = 'Unable to preload CSS for '

// Post detail and Messenger share the editor sheet, including during idle
// warmup. Vite marks a failed CSS preload as seen, so repeating import()
// alone can succeed with a missing stylesheet.
export function createWidgetEditorLoader() {
  let failed: HTMLLinkElement | undefined
  let pending: Promise<void> | undefined

  function retry(previous: HTMLLinkElement) {
    // Reuse the original link's attributes and its place in the cascade.
    const link = previous.cloneNode() as HTMLLinkElement
    failed = link
    return new Promise<void>((resolve, reject) => {
      link.onload = () => {
        failed = undefined
        resolve()
      }
      link.onerror = () => {
        reject(new WidgetViewLoadError(new Error(preloadFailure + link.href)))
      }
      if (previous.isConnected) previous.replaceWith(link)
      else document.head.appendChild(link)
    }).finally(() => {
      link.onload = link.onerror = null
      pending = undefined
    })
  }

  return async function load<T>(importView: () => Promise<T>): Promise<T> {
    if (failed) await (pending ??= retry(failed))
    try {
      return await importView()
    } catch (error) {
      if (
        typeof document !== 'undefined' &&
        error instanceof Error &&
        error.message.startsWith(preloadFailure)
      ) {
        // The preload helper may report a path while link.href is absolute.
        let href: string
        try {
          href = new URL(error.message.slice(preloadFailure.length), document.baseURI).href
        } catch {
          throw error
        }
        const links = document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')
        const link = Array.from(links).find((el) => el.href === href)
        if (link) {
          failed = link
          throw new WidgetViewLoadError(error)
        }
      }
      throw error
    }
  }
}
