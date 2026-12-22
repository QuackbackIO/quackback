// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { WidgetViewLoadError } from '../lazy-widget-view'
import { createWidgetEditorLoader } from '../widget-editor-view'

const sheet = 'link[data-editor-style]'
const current = () => document.head.querySelector<HTMLLinkElement>(sheet)!

afterEach(() => {
  document.head.querySelectorAll(sheet).forEach((link) => link.remove())
  vi.restoreAllMocks()
})

function failPreload() {
  const link = document.createElement('link')
  // A real href makes happy-dom fire an error immediately. Keep the URL
  // on the link and let each test control when load or error is dispatched.
  link.dataset.editorStyle = new URL('/assets/rich-text-editor-example.css', document.baseURI).href
  vi.spyOn(HTMLLinkElement.prototype, 'href', 'get').mockImplementation(function (
    this: HTMLLinkElement
  ) {
    return this.dataset.editorStyle ?? ''
  })
  link.rel = 'stylesheet'
  link.crossOrigin = 'anonymous'
  document.head.appendChild(link)
  const failure = new Error('Unable to preload CSS for ' + link.href)
  return { link, reject: () => Promise.reject(failure) }
}

it('allows a normal import without touching an existing editor sheet', async () => {
  const load = createWidgetEditorLoader()
  const { link } = failPreload()
  await expect(load(async () => 'post')).resolves.toBe('post')
  expect(current()).toBe(link)
})

it('waits for the same replacement sheet when two editor views open after a failed warmup', async () => {
  const load = createWidgetEditorLoader()
  const { link, reject } = failPreload()
  await expect(load(reject)).rejects.toBeInstanceOf(WidgetViewLoadError)
  const post = vi.fn(async () => 'post')
  const messenger = vi.fn(async () => 'messenger')
  const first = load(post)
  const replacement = current()
  const second = load(messenger)
  expect(replacement).not.toBe(link)
  expect(replacement.href).toBe(link.href)
  expect(replacement.crossOrigin).toBe(link.crossOrigin)
  expect(current()).toBe(replacement)
  expect(post).not.toHaveBeenCalled()
  expect(messenger).not.toHaveBeenCalled()
  replacement.dispatchEvent(new Event('load'))
  await expect(Promise.all([first, second])).resolves.toEqual(['post', 'messenger'])
  await load(post)
  expect(current()).toBe(replacement)
  expect(document.head.querySelectorAll(sheet)).toHaveLength(1)
})

it('keeps a failed retry recoverable without importing the view too soon', async () => {
  const load = createWidgetEditorLoader()
  const { reject } = failPreload()
  await expect(load(reject)).rejects.toBeInstanceOf(WidgetViewLoadError)
  const view = vi.fn(async () => 'post')
  const retry = load(view)
  const again = current()
  again.dispatchEvent(new Event('error'))
  await expect(retry).rejects.toBeInstanceOf(WidgetViewLoadError)
  expect(view).not.toHaveBeenCalled()
  const restored = load(view)
  expect(current()).not.toBe(again)
  current().dispatchEvent(new Event('load'))
  await expect(restored).resolves.toBe('post')
})

it('matches a failed root-relative preload to the corresponding sheet', async () => {
  const load = createWidgetEditorLoader()
  const { link } = failPreload()
  const failure = new Error('Unable to preload CSS for ' + new URL(link.href).pathname)
  await expect(load(() => Promise.reject(failure))).rejects.toBeInstanceOf(WidgetViewLoadError)
  const retry = load(async () => 'post')
  expect(current()).not.toBe(link)
  current().dispatchEvent(new Event('load'))
  await expect(retry).resolves.toBe('post')
})

it('leaves unrelated failures and missing links to the usual boundaries', async () => {
  const load = createWidgetEditorLoader()
  const { link } = failPreload()
  for (const error of [
    new Error('import failed'),
    new Error('Unable to preload CSS for /gone.css'),
    new Error('Unable to preload CSS for http://['),
  ]) {
    await expect(load(() => Promise.reject(error))).rejects.toBe(error)
  }
  await load(async () => 'post')
  expect(current()).toBe(link)
})
