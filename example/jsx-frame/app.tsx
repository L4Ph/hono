import { readFile } from 'node:fs/promises'
/** @jsxImportSource ../../src/jsx */
import { Hono } from '../../src/hono'
import { Frame, frame } from '../../src/jsx/frame'
import { jsxRenderer } from '../../src/middleware/jsx-renderer'

const PER_PAGE = 3
const items = ['apple', 'banana', 'cherry', 'durian', 'elderberry', 'fig', 'grape']

const app = new Hono()
app.use(frame(app))
app.use(
  jsxRenderer(({ children }) => (
    <html>
      <head>
        <title>hono/jsx Frame</title>
        <script type='module' src='/client.js'></script>
      </head>
      <body>
        <h1>hono/jsx Frame</h1>
        <p>
          <a href='/'>home</a> | <a href='/about'>about (a normal link)</a>
        </p>
        {children}
      </body>
    </html>
  ))
)

// both files are bundled in dist/
app.get('/client.js', async (c) =>
  c.body(await readFile(new URL('./client.js', import.meta.url), 'utf8'), {
    headers: { 'content-type': 'text/javascript' },
  })
)

// The page. The frame is rendered by `/items`, and the links change only the frame.
app.get('/', (c) => {
  const page = Number(c.req.query('page') ?? 1)
  return c.render(
    <>
      <h2>Counter</h2>
      <div id='counter'></div>
      <h2>Items</h2>
      <Frame name='items' src={`/items?page=${page}`} />
    </>
  )
})
app.get('/about', (c) => c.render(<p>about</p>))

// The frame. It is the same route for the page that is opened directly, and without the layout for a frame.
const pageLink = (page: number, label: string) => (
  <a href={`/?page=${page}`} data-hono-src={`/items?page=${page}`} data-hono-target='items'>
    {label}
  </a>
)
app.get('/items', (c) => {
  const pages = Math.ceil(items.length / PER_PAGE)
  const page = Math.min(Math.max(Number(c.req.query('page') ?? 1), 1), pages)
  return c.render(
    <section>
      <ul>
        {items.slice((page - 1) * PER_PAGE, page * PER_PAGE).map((item) => (
          <li>{item}</li>
        ))}
      </ul>
      <p>
        {page > 1 ? pageLink(page - 1, 'prev') : 'prev'} {page} / {pages}{' '}
        {page < pages ? pageLink(page + 1, 'next') : 'next'}
      </p>
      <form method='post' action='/' data-hono-src='/items' data-hono-target='items'>
        <input name='item' placeholder='add an item' required />
        <button>add</button>
      </form>
    </section>
  )
})
app.post('/items', async (c) => {
  const body = await c.req.parseBody()
  items.push(String(body.item))
  return c.redirect(`/items?page=${Math.ceil(items.length / PER_PAGE)}`, 303)
})

export default app
