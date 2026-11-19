/**
 * @module
 * `<hono-frame>`, the element of `<Frame>` of `hono/jsx/frame`. Import this module in the browser.
 * No route is known here. A link gets the page of its URL, and the frame takes the `<hono-frame>` of
 * the same name out of the page, so the server routes every URL.
 */

import { FRAME_HEADER, assertFrameResponse } from '../frame/common'

// the load in progress of each frame. A newer load cancels it
const controllers: WeakMap<Element, AbortController> = new WeakMap()
const startLoad = (frame: Element, signal?: AbortSignal): AbortController => {
  controllers.get(frame)?.abort()
  const controller = new AbortController()
  controllers.set(frame, controller)
  if (signal?.aborted) {
    controller.abort()
  } else {
    signal?.addEventListener('abort', () => controller.abort(), { once: true })
  }
  return controller
}

// Get `url` as HTML. A script that is parsed in a template does not run.
const getHtml = async (
  url: string,
  { name, formData, signal }: { name?: string; formData?: FormData | null; signal: AbortSignal }
): Promise<DocumentFragment> => {
  const target = new URL(url, location.href)
  if (target.origin !== location.origin) {
    throw new Error(`<hono-frame> src must be the same origin as the page: ${target}`)
  }
  const res = await fetch(target, {
    method: formData ? 'POST' : 'GET',
    body: formData ?? undefined,
    headers: name === undefined ? {} : { [FRAME_HEADER]: name },
    signal,
  })
  assertFrameResponse(res, target, 'hono-frame')
  const template = document.createElement('template')
  template.innerHTML = await res.text()
  return template.content
}

const findFrame = (name: string, root: ParentNode = document): Element | undefined =>
  [...root.querySelectorAll('hono-frame')].find((frame) => frame.getAttribute('name') === name)

let settingSrc = false
// `src` is the route of the frame that the server rendered, which `reload()` gets
const show = (frame: Element, nodes: Node[], src: string | null): void => {
  frame.replaceChildren(...nodes)
  if (src !== null) {
    settingSrc = true
    frame.setAttribute('src', src)
    settingSrc = false
  }
  frame.setAttribute('data-loaded', '')
  frame.dispatchEvent(new Event('load'))
}

/**
 * @experimental
 * `<hono-frame>` is an experimental feature.
 * The API might be changed.
 */
export class HonoFrame extends HTMLElement {
  static observedAttributes = ['src']

  connectedCallback(): void {
    // the server renders `display:contents`. A frame that is made in the browser has it from here.
    if (!this.style.display) {
      this.style.display = 'contents'
    }
    // The server renders a frame with `data-loaded`. The parser calls this before the children
    // of the element are parsed, so an empty element is not the sign of a frame that has no content.
    if (!this.hasAttribute('data-loaded') && this.getAttribute('src')) {
      this.reload().catch(() => {})
    }
  }

  attributeChangedCallback(_name: string, oldValue: string | null, newValue: string | null): void {
    // `oldValue` is null for the attribute that the element has when it is created
    if (!settingSrc && this.isConnected && oldValue !== null && oldValue !== newValue) {
      this.reload().catch(() => {})
    }
  }

  /** Fetch `src` again. The `error` event is also dispatched when it fails. */
  reload(): Promise<void> {
    return this.load(this.getAttribute('src') as string)
  }

  /**
   * Fetch `url` and put the response in the frame. A newer load cancels the older one.
   * With `page`, `url` is a page, and the frame takes the `<hono-frame>` of its name out of it.
   * It fires `load`, or `error` and rejects, and the content and `src` stay when it fails.
   */
  async load(
    url: string,
    {
      formData,
      signal,
      page,
    }: { formData?: FormData | null; signal?: AbortSignal; page?: boolean } = {}
  ): Promise<void> {
    const controller = startLoad(this, signal)
    const name = this.getAttribute('name') ?? ''
    try {
      const html = await getHtml(url, { name, formData, signal: controller.signal })
      if (controller.signal.aborted) {
        return
      }
      if (!page) {
        show(this, [html], url)
        return
      }
      const found = findFrame(name, html)
      if (!found) {
        throw new Error(`<hono-frame> found no frame named "${name}" in ${url}`)
      }
      show(this, [...found.childNodes], found.getAttribute('src'))
    } catch (error) {
      if (!controller.signal.aborted) {
        this.dispatchEvent(new ErrorEvent('error', { error }))
        throw error
      }
    }
  }
}

// the state of an entry that frames show. Back and forward get the frames from the URL of it
const ENTRY = { hono: true }
const isEntry = (state: unknown): boolean =>
  (state as { hono?: unknown } | undefined)?.hono === true

/**
 * Take the navigation of a link or a form that has `data-hono-target="<name of a frame>"`. The
 * frame gets the page of the URL, and takes its part out of it. The URL of the page and the history
 * are updated by the browser, and the server routes every URL. Others are navigated as usual.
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
    if (isEntry(event.destination.getState())) {
      event.intercept({
        async handler() {
          // Which frames differ is not known yet, so the page is got as it is, without the header.
          const html = await getHtml(event.destination.url, { signal: event.signal })
          for (const frame of document.querySelectorAll('hono-frame[name]')) {
            const found = findFrame(frame.getAttribute('name') as string, html)
            // the same src keeps what the frame shows, an input for example
            if (found && found.getAttribute('src') !== frame.getAttribute('src')) {
              startLoad(frame)
              show(frame, [...found.childNodes], found.getAttribute('src'))
            }
          }
        },
      })
    }
    return
  }

  const source = event.sourceElement?.closest('a, area, form')
  const name = source?.getAttribute('data-hono-target')
  const frame = name ? (findFrame(name) as HonoFrame | undefined) : undefined
  if (!frame) {
    return
  }
  // back to the entry that is left gets the frames from its URL
  if (!isEntry(navigation.currentEntry?.getState())) {
    navigation.updateCurrentEntry({ state: ENTRY })
  }
  event.intercept({
    async handler() {
      // the entry is the new one here
      navigation.updateCurrentEntry({ state: ENTRY })
      await frame.load(event.destination.url, {
        formData: event.formData,
        signal: event.signal,
        page: true,
      })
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
