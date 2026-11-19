/**
 * @module
 * This module provides APIs for `hono/jsx/dom`.
 */

import type { Child, DOMAttributes, JSXNode, Props } from '../base'
import { ErrorBoundary } from './components'
import { Fragment, jsx as jsxRuntime } from './jsx-runtime'
import { createPortal, flushSync } from './render'

export { render } from './render'

const createElement = (
  tag: string | ((props: Props) => JSXNode),
  props: Props | null,
  ...children: Child[]
): JSXNode => {
  const jsxProps: Props = props ? { ...props } : {}
  if (children.length) {
    jsxProps.children = children.length === 1 ? children[0] : children
  }

  let key = undefined
  if ('key' in jsxProps) {
    key = jsxProps.key
    delete jsxProps.key
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return jsxRuntime(tag, jsxProps, key) as any
}

export { createElement as jsx, Fragment, ErrorBoundary, createPortal, flushSync, DOMAttributes }

export type * from '../types'
