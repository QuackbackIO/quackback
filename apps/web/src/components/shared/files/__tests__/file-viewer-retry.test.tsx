// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FileViewerProvider } from '../file-viewer-context'
import { useFileViewer } from '../use-file-viewer'
import type { ViewerFile } from '../types'

// A failed read stands in for a rejected import. Vitest caches the module itself.
const loads = vi.hoisted(() => ({ viewer: 0, media: 0, fail: '' }))

vi.mock('../file-viewer', async (importOriginal) => {
  const viewer = await importOriginal<typeof import('../file-viewer')>()
  return {
    get default() {
      loads.viewer++
      if (loads.fail === 'viewer') {
        throw new TypeError('Failed to fetch dynamically imported module: /assets/file-viewer-x.js')
      }
      return viewer.default
    },
  }
})

function provideMedia(fail: boolean) {
  vi.doMock('../viewers/media-engine', () => {
    loads.media++
    if (fail) {
      throw new TypeError('Failed to fetch dynamically imported module: /assets/media-engine-x.js')
    }
    return { default: () => <p>Image displayed</p> }
  })
}

const image: ViewerFile = {
  key: 'photo',
  url: '/api/storage/files/photo.png',
  name: 'photo.png',
  contentType: 'image/png',
  size: 4096,
  family: 'image',
}

function Composer() {
  const { open } = useFileViewer()
  return (
    <>
      <textarea aria-label="Reply" />
      <button type="button" onClick={() => open([{ ...image, name: 'first.png' }, image], 1)}>
        Open attachment
      </button>
    </>
  )
}

beforeEach(() => {
  loads.viewer = loads.media = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(null, { status: 204 }))
  )
})

afterEach(() => {
  vi.doUnmock('../viewers/media-engine')
  vi.unstubAllGlobals()
})

async function start(failure: 'media' | 'viewer', compact = false) {
  loads.fail = failure
  provideMedia(failure === 'media')
  render(
    <IntlProvider locale="en" messages={compact ? {} : { 'files.viewer.close': 'Close' }}>
      <FileViewerProvider compact={compact}>
        <Composer />
      </FileViewerProvider>
    </IntlProvider>
  )
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Unsent reply' } })
  const opener = screen.getByRole('button', { name: 'Open attachment' })
  opener.focus()
  await act(async () => {
    fireEvent.click(opener)
    // Load the real viewer behind the stub before querying the dialog.
    await vi.dynamicImportSettled()
  })
  return opener
}

it.each([true, false])(
  'retries only the preview, keeping the selected file and draft (compact=%s)',
  async (compact) => {
    const opener = await start('viewer', compact)
    const retry = await screen.findByRole('button', { name: 'Retry' })
    expect(screen.getByRole('dialog')).toHaveTextContent('photo.png')
    expect(screen.getByRole('dialog')).not.toHaveTextContent('/assets/')
    const failed = loads.viewer
    loads.fail = ''
    await act(async () => {
      fireEvent.click(retry)
    })
    expect(await screen.findByText('Image displayed')).toBeVisible()
    expect(loads.viewer).toBeGreaterThan(failed)
    expect(screen.getByRole('dialog')).toHaveTextContent('photo.png')
    fireEvent.click(screen.getByRole('button', { name: compact ? 'Back' : 'Close' }))
    await waitFor(() => expect(opener).toHaveFocus())
    expect(screen.getByRole('textbox')).toHaveValue('Unsent reply')
  }
)

it('can close the failed preview, then open it normally', async () => {
  const opener = await start('viewer')
  fireEvent.click(await screen.findByRole('button', { name: 'Close' }))
  await waitFor(() => expect(opener).toHaveFocus())
  loads.fail = ''
  await act(async () => {
    fireEvent.click(opener)
  })
  expect(await screen.findByText('Image displayed')).toBeVisible()
})

it('requests a failed format engine again on the next open', async () => {
  const opener = await start('media')
  expect(await screen.findByText("This file can't be previewed")).toBeVisible()
  const failed = loads.media
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(opener).toHaveFocus())
  provideMedia(false)
  await act(async () => {
    fireEvent.click(opener)
  })
  expect(await screen.findByText('Image displayed')).toBeVisible()
  expect(loads.media).toBeGreaterThan(failed)
})
