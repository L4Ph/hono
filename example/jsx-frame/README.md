# hono/jsx: handle and Frame

A page that has a stateful component and a frame. Run it with Node.js:

```sh
pnpm install
node example/jsx-frame/dev.mjs   # http://localhost:3000, PORT=... to change it
```

- `client.tsx`: `Counter` keeps `count` in a variable and renders again with `handle.update()`. It is mounted by `render()` of `hono/jsx/dom`.
- `app.tsx`: `/` renders the frame that `/items` renders. `/items` is a normal route, and `jsxRenderer()` drops the layout for the request of a frame. The links and the form have `data-hono-target="items"`. They get the page of their URL (`/?page=2`), and the frame takes its part out of the page, so a reload shows the same. The browser updates the URL and the history. The link to `/about` is a normal navigation.

Back and forward use the Navigation API (Chrome 135+, Firefox 147+, Safari 26.2+). A browser without it navigates as usual.

Known limits:

- The URL after a redirect of a form is not shown. Adding an item shows the last page in the frame, but the URL stays `/`, so a reload shows the first page.
- A link renders the whole page on the server, every frame in it included, to take one frame out.
- The frame is replaced as a whole, so an input in it is lost. Back and forward keep a frame whose `src` is the same.
- Nothing mounts a stateful component that is in the HTML of a frame. The counter is outside the frame on purpose. A component in a frame has to be mounted again with `render()` on the `load` event of the frame.
- `render()` has no way to unmount, and replacing the content of a frame does not unmount what was mounted in it, so `handle.signal` is not aborted for it.
