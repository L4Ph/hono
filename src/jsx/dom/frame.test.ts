// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

type HonoFrame = HTMLElement & {
  reload(): Promise<string | undefined>
  load(
    src: string,
    init?: { formData?: FormData | null; signal?: AbortSignal }
  ): Promise<string | undefined>
}

const htmlResponse = (body: string, init: ResponseInit = {}) =>
  new Response(body, { ...init, headers: { 'content-type': 'text/html; charset=UTF-8' } })
// a response that `fetch()` got after it followed a redirect to `url`
const redirectedResponse = (url: string, body: string) =>
  Object.defineProperties(htmlResponse(body), {
    redirected: { value: true },
    url: { value: url },
  })

const loaded = (frame: HTMLElement) =>
  new Promise<Event>((resolve) => frame.addEventListener('load', resolve, { once: true }))
const failed = (frame: HTMLElement) =>
  new Promise<ErrorEvent>((resolve) =>
    frame.addEventListener('error', (e) => resolve(e as ErrorEvent), { once: true })
  )
const abs = (path: string) => new URL(path, location.href).href

// jsdom has no Navigation API. This keeps only what the module reads and calls.
class FakeNavigation extends EventTarget {
  state: unknown
  currentEntry = { getState: () => this.state }
  transition: { finished: Promise<void> } | null = null
  updateCurrentEntry = vi.fn(({ state }: { state: unknown }) => {
    this.state = state
  })
  navigate = vi.fn(() => ({ committed: Promise.resolve(), finished: Promise.resolve() }))
}
const navigation = new FakeNavigation()

const navigate = (init: Record<string, unknown>) => {
  const event = Object.assign(new Event('navigate'), {
    canIntercept: true,
    hashChange: false,
    downloadRequest: null,
    navigationType: 'push',
    formData: null,
    sourceElement: null,
    signal: new AbortController().signal,
    destination: { url: abs('/'), getState: () => undefined },
    intercept: vi.fn(),
    ...init,
  })
  navigation.dispatchEvent(event)
  return event as typeof event & { intercept: ReturnType<typeof vi.fn> }
}
// run the handler that was given to intercept()
const intercepted = async (event: ReturnType<typeof navigate>) => {
  expect(event.intercept).toHaveBeenCalledTimes(1)
  await event.intercept.mock.calls[0][0].handler()
}

describe('<hono-frame>', () => {
  let fetchMock: ReturnType<typeof vi.fn>
  const mount = (html: string) => {
    document.body.innerHTML = html
    return document.querySelector('hono-frame') as HonoFrame
  }

  beforeAll(async () => {
    Object.defineProperty(window, 'navigation', { value: navigation, configurable: true })
    // the module checks that the browser has `sourceElement` before it takes the navigation
    const NavigateEventStub = class {}
    Object.defineProperty(NavigateEventStub.prototype, 'sourceElement', { value: null })
    Object.defineProperty(globalThis, 'NavigateEvent', {
      value: NavigateEventStub,
      configurable: true,
    })
    await import('./frame')
  })
  beforeEach(() => {
    navigation.state = undefined
    navigation.updateCurrentEntry.mockClear()
    navigation.navigate.mockClear()
    navigation.transition = null
    navigation.currentEntry = { getState: () => navigation.state }
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('fetches the src when it is empty, and renders the response', async () => {
    fetchMock.mockResolvedValue(htmlResponse('<p>cart</p>'))
    const frame = mount('<hono-frame name="cart" src="/cart"></hono-frame>')
    await loaded(frame)

    expect(frame.innerHTML).toBe('<p>cart</p>')
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe(abs('/cart'))
    expect(new Headers(init.headers).get('X-Hono-Frame')).toBe('cart')
  })

  it('does not fetch when the server rendered the content', async () => {
    mount('<hono-frame name="cart" src="/cart" data-loaded><p>cart</p></hono-frame>')
    await Promise.resolve()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('fetches again when src changes', async () => {
    const frame = mount('<hono-frame name="cart" src="/cart" data-loaded><p>cart</p></hono-frame>')
    fetchMock.mockResolvedValue(htmlResponse('<p>other</p>'))
    frame.setAttribute('src', '/other')
    await loaded(frame)

    expect(String(fetchMock.mock.calls[0][0])).toBe(abs('/other'))
    expect(frame.innerHTML).toBe('<p>other</p>')
  })

  it('renders the newest reload, and cancels the older one', async () => {
    const frame = mount('<hono-frame name="cart" src="/cart" data-loaded><p>old</p></hono-frame>')
    let resolveFirst!: (response: Response) => void
    fetchMock
      .mockReturnValueOnce(new Promise<Response>((resolve) => (resolveFirst = resolve)))
      .mockResolvedValueOnce(htmlResponse('<p>second</p>'))

    const first = frame.reload()
    const second = frame.reload()
    await second
    resolveFirst(htmlResponse('<p>first</p>'))
    await first

    expect(frame.innerHTML).toBe('<p>second</p>')
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true)
  })

  it('renders a 4xx response that is HTML', async () => {
    fetchMock.mockResolvedValue(htmlResponse('<p>none</p>', { status: 404 }))
    const frame = mount('<hono-frame name="cart" src="/cart"></hono-frame>')
    await loaded(frame)
    expect(frame.innerHTML).toBe('<p>none</p>')
  })

  it.each([
    ['a 5xx response', () => htmlResponse('x', { status: 500 })],
    [
      'a response that is not HTML',
      () => new Response('{}', { headers: { 'content-type': 'application/json' } }),
    ],
  ])('keeps the content and fires error for %s', async (_, response) => {
    const frame = mount('<hono-frame name="cart" src="/cart" data-loaded><p>old</p></hono-frame>')
    fetchMock.mockResolvedValue(response())
    const error = failed(frame)

    await expect(frame.reload()).rejects.toThrow()
    expect((await error).error).toBeInstanceOf(Error)
    expect(frame.innerHTML).toBe('<p>old</p>')
  })

  it('keeps src when the load fails', async () => {
    const frame = mount('<hono-frame name="cart" src="/cart" data-loaded><p>old</p></hono-frame>')
    fetchMock.mockResolvedValue(htmlResponse('x', { status: 500 }))

    await expect(frame.load('/other')).rejects.toThrow()
    expect(frame.getAttribute('src')).toBe('/cart')
    expect(frame.innerHTML).toBe('<p>old</p>')
  })

  it('does not render a response when the signal is already aborted', async () => {
    const frame = mount('<hono-frame name="cart" src="/cart" data-loaded><p>old</p></hono-frame>')
    fetchMock.mockResolvedValue(htmlResponse('<p>new</p>'))

    await frame.load('/other', { signal: AbortSignal.abort() })
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true)
    expect(frame.innerHTML).toBe('<p>old</p>')
  })

  it('does not lay out a frame that is made in the browser', () => {
    const frame = mount('<hono-frame name="cart" data-loaded></hono-frame>')
    expect(frame.style.display).toBe('contents')
  })

  it('does not fetch another origin', async () => {
    const frame = mount(
      '<hono-frame name="cart" src="https://example.com/x" data-loaded><p>old</p></hono-frame>'
    )
    await expect(frame.reload()).rejects.toThrow('same origin')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  describe('navigation', () => {
    const page = `
      <a id="next" href="/cart?p=2" data-hono-target="cart"><span>next</span></a>
      <hono-frame name="cart" src="/cart" data-loaded><p>page 1</p></hono-frame>
    `

    it('gets the page of the link, and takes the frame of the same name out of it', async () => {
      mount(page)
      // the server renders the page without the layout. The other parts of the page are not used
      fetchMock.mockResolvedValue(
        htmlResponse(
          '<h1>other</h1><hono-frame name="cart" src="/cart/items?p=2" data-loaded=""><p>page 2</p></hono-frame>'
        )
      )

      const event = navigate({
        destination: { url: abs('/cart?p=2'), getState: () => undefined },
        sourceElement: document.querySelector('#next span'),
      })
      await intercepted(event)

      const frame = document.querySelector('hono-frame')
      expect(frame?.innerHTML).toBe('<p>page 2</p>')
      // `reload()` gets the route of the frame that the server rendered
      expect(frame?.getAttribute('src')).toBe('/cart/items?p=2')
      expect(String(fetchMock.mock.calls[0][0])).toBe(abs('/cart?p=2'))
      expect(new Headers(fetchMock.mock.calls[0][1].headers).get('X-Hono-Frame')).toBe('cart')
      // a redirect to another origin fails, so the URL of the page never changes to it
      expect(fetchMock.mock.calls[0][1].mode).toBe('same-origin')
      // the entry that is left, and the entry that is made
      expect(navigation.updateCurrentEntry.mock.calls.map(([arg]) => arg.state)).toEqual([
        { hono: true },
        { hono: true },
      ])
      // no redirect, so the URL is the one of the link
      expect(navigation.navigate).not.toHaveBeenCalled()
    })

    it.each([
      ['the response fails', () => htmlResponse('x', { status: 500 }), '500'],
      [
        'the page has no frame of the name',
        () => htmlResponse('<h1>no frame</h1>'),
        'no frame named "cart"',
      ],
    ])('keeps the content and src when %s', async (_, response, message) => {
      mount(page)
      fetchMock.mockResolvedValue(response())

      const event = navigate({
        destination: { url: abs('/cart?p=2'), getState: () => undefined },
        sourceElement: document.querySelector('#next'),
      })
      await expect(intercepted(event)).rejects.toThrow(message)

      const frame = document.querySelector('hono-frame')
      expect(frame?.innerHTML).toBe('<p>page 1</p>')
      expect(frame?.getAttribute('src')).toBe('/cart')
    })

    it('posts the form data of a form that has data-hono-target', async () => {
      mount(`
        <form id="f" method="post" action="/cart" data-hono-target="cart"><button>add</button></form>
        <hono-frame name="cart" src="/cart" data-loaded><p>page 1</p></hono-frame>
      `)
      fetchMock.mockResolvedValue(
        htmlResponse('<hono-frame name="cart" src="/cart"><p>added</p></hono-frame>')
      )
      const formData = new FormData()
      formData.set('item', 'apple')

      const event = navigate({
        destination: { url: abs('/cart'), getState: () => undefined },
        sourceElement: document.querySelector('#f button'),
        formData,
      })
      await intercepted(event)

      expect(String(fetchMock.mock.calls[0][0])).toBe(abs('/cart'))
      expect(fetchMock.mock.calls[0][1].method).toBe('POST')
      expect(fetchMock.mock.calls[0][1].body).toBe(formData)
      expect(document.querySelector('hono-frame')?.innerHTML).toBe('<p>added</p>')
    })

    describe('a redirect', () => {
      const formPage = `
        <form id="f" method="post" action="/cart" data-hono-target="cart"><button>add</button></form>
        <hono-frame name="cart" src="/cart/items" data-loaded><p>page 1</p></hono-frame>
      `
      // the browser sets the transition while the handler runs, and ends it after the handler
      const submit = async () => {
        mount(formPage)
        fetchMock.mockResolvedValue(
          redirectedResponse(
            abs('/cart?p=3'),
            '<hono-frame name="cart" src="/cart/items?p=3"><p>page 3</p></hono-frame>'
          )
        )
        let end!: () => void
        navigation.transition = { finished: new Promise<void>((resolve) => (end = resolve)) }
        const event = navigate({
          destination: { url: abs('/cart'), getState: () => undefined },
          sourceElement: document.querySelector('#f button'),
          formData: new FormData(),
        })
        await intercepted(event)
        return () => {
          navigation.transition = null
          end()
          return new Promise((resolve) => setTimeout(resolve))
        }
      }

      it('shows the URL that the response is redirected to after the navigation, so a reload shows the same', async () => {
        const endNavigation = await submit()
        expect(document.querySelector('hono-frame')?.innerHTML).toBe('<p>page 3</p>')
        // the navigation of the form is not over, and a new one would cancel it
        expect(navigation.navigate).not.toHaveBeenCalled()

        await endNavigation()
        expect(navigation.navigate).toHaveBeenCalledTimes(1)
        const [url, options] = navigation.navigate.mock.calls[0] as unknown as [
          string,
          { history: string; state: unknown; info: unknown },
        ]
        expect(url).toBe(abs('/cart?p=3'))
        expect(options).toMatchObject({ history: 'replace', state: { hono: true } })

        // The browser fires the navigation of the new URL. The frame shows it already, so nothing
        // is got, and the scroll and the focus stay.
        const replace = navigate({
          navigationType: 'replace',
          info: options.info,
          destination: { url, getState: () => ({ hono: true }) },
        })
        expect(replace.intercept).toHaveBeenCalledTimes(1)
        expect(replace.intercept.mock.calls[0][0]).toEqual({
          scroll: 'manual',
          focusReset: 'manual',
        })
        expect(fetchMock).toHaveBeenCalledTimes(1)
      })

      it('does not replace the entry when another entry is shown by then', async () => {
        const endNavigation = await submit()
        // a link to another page, for example
        navigation.currentEntry = { getState: () => undefined }
        await endNavigation()
        expect(navigation.navigate).not.toHaveBeenCalled()
      })
    })

    it('does not show the redirected URL when a newer navigation cancels it', async () => {
      mount(page)
      fetchMock.mockResolvedValue(
        redirectedResponse(
          abs('/cart?p=3'),
          '<hono-frame name="cart" src="/cart"><p>page 3</p></hono-frame>'
        )
      )
      const controller = new AbortController()

      const event = navigate({
        destination: { url: abs('/cart?p=2'), getState: () => undefined },
        sourceElement: document.querySelector('#next'),
        signal: controller.signal,
      })
      controller.abort()
      await intercepted(event)

      expect(navigation.navigate).not.toHaveBeenCalled()
      expect(document.querySelector('hono-frame')?.innerHTML).toBe('<p>page 1</p>')
    })

    it.each<[string, Record<string, unknown>, string?, string?]>([
      ['a link that has no data-hono-target', {}, 'data-hono-target="cart"'],
      ['a target that has no frame', {}, 'data-hono-target="cart"', 'data-hono-target="none"'],
      ['a hash change', { hashChange: true }],
      ['a download', { downloadRequest: 'a.txt' }],
      ['a navigation that cannot be intercepted', { canIntercept: false }],
      [
        'another origin',
        { destination: { url: 'https://example.com/', getState: () => undefined } },
      ],
      ['a navigation that has no source element', { sourceElement: null }],
    ])('does not intercept %s', (_, init, remove, replace = '') => {
      mount(remove ? page.replace(remove, replace) : page)
      const event = navigate({ sourceElement: document.querySelector('#next'), ...init })
      expect(event.intercept).not.toHaveBeenCalled()
    })

    it('gets the page of the entry on back and forward, and replaces the frames that differ', async () => {
      mount(`
        <hono-frame name="cart" src="/cart?p=2" data-loaded><p>page 2</p></hono-frame>
        <hono-frame name="profile" src="/profile" data-loaded><p>me</p></hono-frame>
      `)
      fetchMock.mockResolvedValue(
        htmlResponse(
          '<hono-frame name="cart" src="/cart"><p>page 1</p></hono-frame>' +
            '<hono-frame name="profile" src="/profile"><p>not used</p></hono-frame>'
        )
      )

      const event = navigate({
        navigationType: 'traverse',
        destination: { url: abs('/'), getState: () => ({ hono: true }) },
      })
      await intercepted(event)

      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(String(fetchMock.mock.calls[0][0])).toBe(abs('/'))
      const cart = document.querySelector('hono-frame[name=cart]')
      expect(cart?.innerHTML).toBe('<p>page 1</p>')
      expect(cart?.getAttribute('src')).toBe('/cart')
      // the src is the same, so the frame keeps what it shows (an input, for example)
      expect(document.querySelector('hono-frame[name=profile]')?.innerHTML).toBe('<p>me</p>')
    })

    it('does not intercept back and forward to an entry that has no frames', () => {
      mount(page)
      const event = navigate({ navigationType: 'traverse' })
      expect(event.intercept).not.toHaveBeenCalled()
    })
  })
})
