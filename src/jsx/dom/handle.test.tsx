/** @jsxImportSource ../ */
import { JSDOM } from 'jsdom'
import { render } from '.'
import type { Handle } from '..'

describe('stateful component', () => {
  let root: HTMLElement
  beforeEach(() => {
    const dom = new JSDOM('<html><body><div id="root"></div></body></html>', {
      runScripts: 'dangerously',
    })
    global.document = dom.window.document
    global.HTMLElement = dom.window.HTMLElement
    global.Text = dom.window.Text
    root = document.getElementById('root') as HTMLElement
  })

  it('runs setup once and re-renders on update()', async () => {
    let setups = 0
    let handle!: Handle
    const Counter = (props: { initial: number }, h: Handle) => {
      setups++
      handle = h
      let count = props.initial
      return () => (
        <button
          onClick={() => {
            count++
            h.update()
          }}
        >
          {count}
        </button>
      )
    }

    render(<Counter initial={1} />, root)
    expect(root.innerHTML).toBe('<button>1</button>')

    root.querySelector('button')?.click()
    await handle.update()
    expect(root.innerHTML).toBe('<button>2</button>')
    expect(setups).toBe(1)
  })

  it('renders with the latest props when the parent renders again', async () => {
    let setups = 0
    let setLabel!: (label: string) => Promise<void>
    const Child = (_props: { label: string }, _handle: Handle) => {
      setups++
      return (props: { label: string }) => <p>{props.label}</p>
    }
    const Parent = (_props: {}, handle: Handle) => {
      let label = 'a'
      setLabel = (next) => {
        label = next
        return handle.update()
      }
      return () => <Child label={label} />
    }

    render(<Parent />, root)
    expect(root.innerHTML).toBe('<p>a</p>')

    await setLabel('b')
    expect(root.innerHTML).toBe('<p>b</p>')
    expect(setups).toBe(1)
  })

  it('batches update() calls in the same tick and resolves after the commit', async () => {
    let renders = 0
    let count = 0
    let handle!: Handle
    const Counter = (_props: {}, h: Handle) => {
      handle = h
      return () => {
        renders++
        return <p>{count}</p>
      }
    }

    render(<Counter />, root)
    expect(renders).toBe(1)

    count = 1
    handle.update()
    count = 2
    await handle.update()
    expect(renders).toBe(2)
    expect(root.innerHTML).toBe('<p>2</p>')
  })

  it('runs the tasks queued by queueTask() after the commit', async () => {
    const log: string[] = []
    const Task = (_props: {}, handle: Handle) => {
      log.push('setup')
      return () => {
        log.push('render')
        handle.queueTask(() => log.push(`task ${root.innerHTML}`))
        return <p>x</p>
      }
    }

    render(<Task />, root)
    await Promise.resolve()
    expect(log).toEqual(['setup', 'render', 'task <p>x</p>'])
  })

  it('aborts the signal on unmount, and update() after that renders nothing', async () => {
    let renders = 0
    let handle!: Handle
    let toggle!: () => Promise<void>
    const Child = (_props: {}, h: Handle) => {
      handle = h
      return () => {
        renders++
        return <p>child</p>
      }
    }
    const Parent = (_props: {}, h: Handle) => {
      let show = true
      toggle = () => {
        show = !show
        return h.update()
      }
      return () => <div>{show && <Child />}</div>
    }

    render(<Parent />, root)
    expect(handle.signal.aborted).toBe(false)

    await toggle()
    expect(root.innerHTML).toBe('<div></div>')
    expect(handle.signal.aborted).toBe(true)

    await handle.update()
    expect(renders).toBe(1)
  })

  it('gives a handle only to a component that declares two parameters', () => {
    // a default value makes Function.length 0, and the server does the same
    const Defaulted = (_props: {} = {}, handle?: Handle) => <p>{typeof handle}</p>
    render(<Defaulted />, root)
    expect(root.innerHTML).toBe('<p>undefined</p>')
  })
})
