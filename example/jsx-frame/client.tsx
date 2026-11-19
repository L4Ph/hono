import type { Handle } from '../../src/jsx'
/** @jsxImportSource ../../src/jsx/dom */
import { render } from '../../src/jsx/dom'
import '../../src/jsx/dom/frame'

// A stateful component keeps its state in the closure, and renders again with handle.update().
const Counter = (props: { initial: number }, handle: Handle) => {
  let count = props.initial
  return () => (
    <button
      onClick={() => {
        count++
        handle.update()
      }}
    >
      count: {count}
    </button>
  )
}

const root = document.getElementById('counter')
if (root) {
  render(<Counter initial={0} />, root)
}
