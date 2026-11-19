/**
 * All types exported from "hono/jsx" are in this file.
 */
import type { Child } from './base'
import type { JSX } from './intrinsic-elements'

export type { Child, JSXNode, FC } from './base'
export type { Context } from './context'

/**
 * The handle of a stateful component. It is passed as the second argument of the component.
 * A component that returns a function keeps its variables in the closure, and calls
 * `handle.update()` to render again.
 *
 * A component gets a handle only when it declares two parameters. A default value or a rest
 * parameter makes `Function.length` smaller, and then the handle is `undefined`.
 *
 * @experimental
 * `Handle` is an experimental feature.
 * The API might be changed.
 *
 * @example
 * ```tsx
 * const Counter = (props: { initial: number }, handle: Handle) => {
 *   let count = props.initial
 *   return () => (
 *     <button onClick={() => { count++; handle.update() }}>{count}</button>
 *   )
 * }
 * ```
 */
export interface Handle {
  /** Render the component again. The calls in the same tick are batched. Resolves after the commit. */
  update(): Promise<void>
  /** Run `task` after the next commit of the component. */
  queueTask(task: () => void): void
  /** Aborted when the component is unmounted. */
  readonly signal: AbortSignal
}

export type PropsWithChildren<P = unknown> = P & { children?: Child | undefined }
export type CSSProperties = JSX.CSSProperties

export type Event = globalThis.Event
export type MouseEvent = globalThis.MouseEvent
export type KeyboardEvent = globalThis.KeyboardEvent
export type FocusEvent = globalThis.FocusEvent
export type ClipboardEvent = globalThis.ClipboardEvent
export type InputEvent = globalThis.InputEvent
export type PointerEvent = globalThis.PointerEvent
export type TouchEvent = globalThis.TouchEvent
export type WheelEvent = globalThis.WheelEvent
export type AnimationEvent = globalThis.AnimationEvent
export type TransitionEvent = globalThis.TransitionEvent
export type DragEvent = globalThis.DragEvent
