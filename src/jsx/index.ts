/**
 * @module
 * JSX for Hono.
 */

import { Fragment, jsx } from './base'
import type { DOMAttributes } from './base'
import { ErrorBoundary } from './components'
import { Suspense } from './streaming'

export { jsx, Fragment, ErrorBoundary, Suspense, DOMAttributes }

export type * from './types'

export type { JSX } from './intrinsic-elements'
