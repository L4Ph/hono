/**
 * @module
 * `<hono-frame>`, the element of `<Frame>` of `hono/jsx/frame`. Import this module in the browser.
 * No route is known here: the server renders `src`, and the element puts the response in itself.
 */

const FRAME_HEADER = 'X-Hono-Frame'

/**
 * @experimental
 * `<hono-frame>` is an experimental feature.
 */
export class HonoFrame extends HTMLElement {
  static observedAttributes = ['src']
  #controller: AbortController | undefined
  #syncing = false

  connectedCallback(): void {
    // The server renders a frame with `data-loaded`. The parser calls this before the children
    // of the element are parsed, so an empty element is not the sign of a frame that has no content.
    if (!this.hasAttribute('data-loaded') && this.getAttribute('src')) {
      this.reload().catch(() => {})
    }
  }

  attributeChangedCallback(_name: string, oldValue: string | null, newValue: string | null): void {
    // `oldValue` is null for the attribute that the element has when it is created
    if (!this.#syncing && this.isConnected && oldValue !== null && oldValue !== newValue) {
      this.reload().catch(() => {})
    }
  }

  /** Fetch `src` again. The `error` event is also dispatched when it fails. */
  reload(): Promise<void> {
    return this.load(this.getAttribute('src') as string)
  }

  /**
   * Fetch `src` and put the response in the frame. A newer load cancels the older one.
   * It fires `load`, or `error` and rejects, and the content stays when it fails.
   */
  async load(
    src: string,
    { formData, signal }: { formData?: FormData | null; signal?: AbortSignal } = {}
  ): Promise<void> {
    this.#controller?.abort()
    const controller = (this.#controller = new AbortController())
    signal?.addEventListener('abort', () => controller.abort(), { once: true })

    // `src` is what the frame shows now
    this.#syncing = true
    this.setAttribute('src', src)
    this.#syncing = false

    try {
      const url = new URL(src, location.href)
      if (url.origin !== location.origin) {
        throw new Error(`<hono-frame> src must be the same origin as the page: ${url}`)
      }
      const res = await fetch(url, {
        method: formData ? 'POST' : 'GET',
        body: formData ?? undefined,
        headers: { [FRAME_HEADER]: this.getAttribute('name') ?? '' },
        signal: controller.signal,
      })
      if (!res.ok && !(res.status >= 400 && res.status < 500)) {
        throw new Error(`<hono-frame> got ${res.status} from ${url}`)
      }
      if (!res.headers.get('content-type')?.toLowerCase().startsWith('text/html')) {
        throw new Error(`<hono-frame> got a response that is not HTML from ${url}`)
      }
      const html = await res.text()
      if (controller.signal.aborted) {
        return
      }
      // a script that is parsed in a template does not run
      const template = document.createElement('template')
      template.innerHTML = html
      this.replaceChildren(template.content)
      this.setAttribute('data-loaded', '')
      this.dispatchEvent(new Event('load'))
    } catch (error) {
      if (!controller.signal.aborted) {
        this.dispatchEvent(new ErrorEvent('error', { error }))
        throw error
      }
    }
  }
}

const findFrame = (name: string): HonoFrame | undefined =>
  [...document.querySelectorAll<HonoFrame>('hono-frame')].find(
    (frame) => frame.getAttribute('name') === name
  )

// the `src` of every frame. An entry of the history has it, to show the same page on back and forward
const snapshot = () => ({
  hono: Object.fromEntries(
    [...document.querySelectorAll('hono-frame[name]')].map((frame) => [
      frame.getAttribute('name'),
      frame.getAttribute('src'),
    ])
  ),
})
const entryFrames = (state: unknown): Record<string, string> | undefined =>
  (state as { hono?: Record<string, string> } | undefined)?.hono

/**
 * Take the navigation of a link or a form that has `data-hono-target="<name of a frame>"`, and
 * render the response in the frame instead of the page. The URL of the page and the history are
 * updated by the browser, and the server routes every URL. Others are navigated as usual.
 * `data-hono-src` is the URL that the frame fetches, if it is not the URL of the page.
 */
const onNavigate = (event: NavigateEvent) => {
  if (
    !event.canIntercept ||
    event.hashChange ||
    event.downloadRequest !== null ||
    new URL(event.destination.url).origin !== location.origin
  ) {
    return
  }

  if (event.navigationType === 'traverse') {
    const frames = entryFrames(event.destination.getState())
    if (frames) {
      event.intercept({
        async handler() {
          await Promise.all(
            Object.entries(frames).map(([name, src]) => {
              const frame = findFrame(name)
              return frame && frame.getAttribute('src') !== src
                ? frame.load(src, { signal: event.signal })
                : undefined
            })
          )
        },
      })
    }
    return
  }

  const source = event.sourceElement?.closest('a, area, form')
  const name = source?.getAttribute('data-hono-target')
  const frame = name ? findFrame(name) : undefined
  if (!source || !frame) {
    return
  }
  const src = source.getAttribute('data-hono-src') ?? event.destination.url
  // the entry that is left shows the frames as they are now
  if (!entryFrames(navigation.currentEntry?.getState())) {
    navigation.updateCurrentEntry({ state: snapshot() })
  }
  event.intercept({
    async handler() {
      const loading = frame.load(src, { formData: event.formData, signal: event.signal })
      // `load()` has set `src` of the frame, and the entry is already the new one
      navigation.updateCurrentEntry({ state: snapshot() })
      await loading
    },
  })
}

if (!customElements.get('hono-frame')) {
  customElements.define('hono-frame', HonoFrame)
}
// a browser without `sourceElement` does not intercept, so a link is navigated as usual
if ('navigation' in window && 'sourceElement' in (globalThis.NavigateEvent?.prototype ?? {})) {
  navigation.addEventListener('navigate', onNavigate)
}
