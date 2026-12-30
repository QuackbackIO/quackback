// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const trackers: Array<{
  deviceId: string | null
  start: ReturnType<typeof vi.fn>
  stop: ReturnType<typeof vi.fn>
}> = []

vi.mock('../src/core/tracker', () => ({
  createTracker: (_instanceUrl: string, deviceId: string | null) => {
    const tracker = { deviceId, start: vi.fn(), stop: vi.fn() }
    trackers.push(tracker)
    return tracker
  },
}))

const { createSDK } = await import('../src/core/sdk')

const ORIGIN = 'https://feedback.acme.com'

// Messages from the panel come from its iframe's window; the bridge drops any
// other source.
function panelWindow() {
  const iframe = document.querySelector(
    'iframe.quackback-widget-iframe'
  ) as HTMLIFrameElement | null
  return iframe?.contentWindow ?? null
}
const DEVICE_KEY = 'quackback:device-id'

function bakeConfig(visitorDeviceTracking = true) {
  ;(window as { __QUACKBACK_CONFIG__?: unknown }).__QUACKBACK_CONFIG__ = {
    visitorAnalytics: true,
    visitorDeviceTracking,
  }
}

describe('sdk host-page tracking', () => {
  beforeEach(() => {
    trackers.length = 0
    document.body.innerHTML = ''
    document.head.innerHTML = ''
    window.localStorage.clear()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => ({}) }))
    )
    vi.stubGlobal(
      'requestIdleCallback',
      vi.fn((cb: () => void) => {
        cb()
        return 1
      })
    )
    vi.stubGlobal('cancelIdleCallback', vi.fn())
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    delete (window as { __QUACKBACK_CONFIG__?: unknown }).__QUACKBACK_CONFIG__
  })

  it('starts the tracker and mints a device id when the instance enables it', () => {
    bakeConfig()
    const sdk = createSDK()
    sdk.dispatch('init', { instanceUrl: ORIGIN })
    expect(trackers).toHaveLength(1)
    expect(trackers[0].start).toHaveBeenCalled()
    expect(trackers[0].deviceId).toBeTruthy()
    expect(window.localStorage.getItem(DEVICE_KEY)).toBe(trackers[0].deviceId)
  })

  it('keeps an id stored before when the browser has not opted out', () => {
    window.localStorage.setItem(DEVICE_KEY, 'from-an-earlier-visit')
    bakeConfig()
    createSDK().dispatch('init', { instanceUrl: ORIGIN })
    expect(trackers[0].deviceId).toBe('from-an-earlier-visit')
    expect(window.localStorage.getItem(DEVICE_KEY)).toBe('from-an-earlier-visit')
  })

  it('init with { tracking: false } sends no pageviews and stores no device id', () => {
    bakeConfig()
    const sdk = createSDK()
    sdk.dispatch('init', { instanceUrl: ORIGIN, tracking: false })
    expect(trackers).toHaveLength(0)
    expect(window.localStorage.getItem(DEVICE_KEY)).toBeNull()
    expect(document.querySelector('button[aria-label="Open help"]')).not.toBeNull()
  })

  it('tracking(true) after init starts the tracker the instance allows', () => {
    bakeConfig()
    const sdk = createSDK()
    sdk.dispatch('init', { instanceUrl: ORIGIN, tracking: false })
    sdk.dispatch('tracking', true)
    expect(trackers).toHaveLength(1)
    expect(trackers[0].start).toHaveBeenCalled()
    expect(window.localStorage.getItem(DEVICE_KEY)).toBe(trackers[0].deviceId)
  })

  it('tracking(true) applied before the server config arrives takes effect on arrival', async () => {
    let respond: (value: unknown) => void = () => {}
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise((resolve) => {
            respond = resolve
          })
      )
    )
    const sdk = createSDK()
    sdk.dispatch('init', { instanceUrl: ORIGIN, tracking: false })
    sdk.dispatch('tracking', true)
    expect(trackers).toHaveLength(0)
    respond({
      ok: true,
      json: async () => ({ visitorAnalytics: true, visitorDeviceTracking: false }),
    })
    await vi.waitFor(() => expect(trackers).toHaveLength(1))
    expect(trackers[0].deviceId).toBeNull()
  })

  it('tracking(true) never starts a tracker the instance has turned off', () => {
    ;(window as { __QUACKBACK_CONFIG__?: unknown }).__QUACKBACK_CONFIG__ = {
      visitorAnalytics: false,
    }
    const sdk = createSDK()
    sdk.dispatch('init', { instanceUrl: ORIGIN, tracking: false })
    sdk.dispatch('tracking', true)
    expect(trackers).toHaveLength(0)
  })

  it('tracking(false) stops the tracker and removes the device id', () => {
    bakeConfig()
    const sdk = createSDK()
    sdk.dispatch('init', { instanceUrl: ORIGIN })
    expect(window.localStorage.getItem(DEVICE_KEY)).not.toBeNull()
    sdk.dispatch('tracking', false)
    expect(trackers[0].stop).toHaveBeenCalled()
    expect(window.localStorage.getItem(DEVICE_KEY)).toBeNull()
  })

  describe.each([
    ['Do Not Track', { doNotTrack: '1' }],
    ['Global Privacy Control', { globalPrivacyControl: true }],
  ])('with %s on', (_name, signal) => {
    beforeEach(() => {
      vi.stubGlobal(
        'navigator',
        Object.create(
          navigator,
          Object.fromEntries(Object.entries(signal).map(([key, value]) => [key, { value }]))
        )
      )
    })

    it('counts nothing, stores no device id and gives the panel none', () => {
      bakeConfig()
      const postMessage = vi.fn()
      const frame = { postMessage } as unknown as Window
      // Only the frame on the page: earlier tests leave SDKs behind that would
      // answer the same message with an id of their own.
      vi.spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get').mockImplementation(function (
        this: HTMLIFrameElement
      ) {
        return this.isConnected ? frame : null
      })
      const sdk = createSDK()
      sdk.dispatch('init', { instanceUrl: ORIGIN })
      window.dispatchEvent(
        new MessageEvent('message', {
          source: panelWindow(),
          origin: ORIGIN,
          data: { type: 'quackback:ready' },
        })
      )
      // The panel is listening, so an id would have reached it by now.
      expect(postMessage).toHaveBeenCalled()
      expect(postMessage.mock.calls.filter(([m]) => m.type === 'quackback:device')).toEqual([])
      expect(trackers).toHaveLength(0)
      expect(window.localStorage.getItem(DEVICE_KEY)).toBeNull()
    })

    it.each([
      ['the page holds tracking', () => bakeConfig(), { tracking: false }],
      [
        'the instance has visitor analytics off',
        () => {
          ;(window as { __QUACKBACK_CONFIG__?: unknown }).__QUACKBACK_CONFIG__ = {
            visitorAnalytics: false,
          }
        },
        {},
      ],
      [
        'the server config never arrives',
        () => vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline'))),
        {},
      ],
    ])('removes an id stored before when %s', (_case, arrange, options) => {
      window.localStorage.setItem(DEVICE_KEY, 'from-an-earlier-visit')
      arrange()
      createSDK().dispatch('init', { instanceUrl: ORIGIN, ...options })
      expect(window.localStorage.getItem(DEVICE_KEY)).toBeNull()
    })

    it("removes an id stored before, and tracking(true) doesn't bring it back", () => {
      window.localStorage.setItem(DEVICE_KEY, 'from-an-earlier-visit')
      bakeConfig()
      const sdk = createSDK()
      sdk.dispatch('init', { instanceUrl: ORIGIN })
      expect(window.localStorage.getItem(DEVICE_KEY)).toBeNull()
      sdk.dispatch('tracking', true)
      expect(trackers).toHaveLength(0)
      expect(window.localStorage.getItem(DEVICE_KEY)).toBeNull()
    })
  })

  it('tracking(true) twice keeps a single tracker running', () => {
    bakeConfig()
    const sdk = createSDK()
    sdk.dispatch('init', { instanceUrl: ORIGIN })
    sdk.dispatch('tracking', true)
    sdk.dispatch('tracking', true)
    // A restarted tracker would beacon the current page again.
    expect(trackers).toHaveLength(1)
    expect(trackers[0].stop).not.toHaveBeenCalled()
  })

  it('tracking(false) before init holds through an init without the option', () => {
    bakeConfig()
    const sdk = createSDK()
    sdk.dispatch('tracking', false)
    sdk.dispatch('init', { instanceUrl: ORIGIN })
    expect(trackers).toHaveLength(0)
  })

  it('a withdrawal holds through destroy and a later init without the option', () => {
    bakeConfig()
    const sdk = createSDK()
    sdk.dispatch('init', { instanceUrl: ORIGIN })
    sdk.dispatch('tracking', false)
    sdk.dispatch('destroy')
    sdk.dispatch('init', { instanceUrl: ORIGIN })
    expect(trackers).toHaveLength(1)
    expect(window.localStorage.getItem(DEVICE_KEY)).toBeNull()
  })

  it('tracking(false) tells a ready panel to forget the device id', () => {
    bakeConfig()
    const postMessage = vi.fn()
    vi.spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get').mockReturnValue({
      postMessage,
    } as unknown as Window)
    const sdk = createSDK()
    sdk.dispatch('init', { instanceUrl: ORIGIN })
    window.dispatchEvent(
      new MessageEvent('message', {
        source: panelWindow(),
        origin: ORIGIN,
        data: { type: 'quackback:ready' },
      })
    )
    postMessage.mockClear()
    sdk.dispatch('tracking', false)
    expect(postMessage).toHaveBeenCalledWith({ type: 'quackback:device', data: null }, ORIGIN)
  })
})
