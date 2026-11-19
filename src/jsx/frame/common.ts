/**
 * What the server and the browser share about a frame.
 */

/** The request header of a frame. Its value is the name of the frame. */
export const FRAME_HEADER = 'X-Hono-Frame'

/**
 * Throw if `res` is not what a frame shows: a 2xx response, or a 4xx response, that is HTML.
 * A redirect is an error: the browser follows it in `fetch()` before this, and the server does not.
 */
export const assertFrameResponse = (res: Response, url: URL, tag: string): void => {
  if (!res.ok && !(res.status >= 400 && res.status < 500)) {
    throw new Error(`<${tag}> got ${res.status} from ${url}`)
  }
  if (!res.headers.get('content-type')?.toLowerCase().startsWith('text/html')) {
    throw new Error(`<${tag}> got a response that is not HTML from ${url}`)
  }
}
