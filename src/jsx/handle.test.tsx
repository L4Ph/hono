/** @jsxImportSource ./ */
import type { Handle } from '.'

describe('stateful component on the server', () => {
  it('runs setup once and render once, and ignores the handle', async () => {
    const log: string[] = []
    const Counter = (props: { initial: number }, handle: Handle) => {
      log.push('setup')
      let count = props.initial
      handle.queueTask(() => log.push('task'))
      return (props: { initial: number }) => {
        log.push('render')
        return (
          <button
            onClick={() => {
              count++
              handle.update()
            }}
          >
            {count + props.initial}
          </button>
        )
      }
    }

    expect((<Counter initial={1} />).toString()).toBe('<button>2</button>')
    expect(log).toEqual(['setup', 'render'])
    // update() has nothing to render, and the signal is never aborted
    const handle = await new Promise<Handle>((resolve) => {
      const Probe = (_props: {}, h: Handle) => {
        resolve(h)
        return null
      }
      ;(<Probe />).toString()
    })
    await handle.update()
    expect(handle.signal.aborted).toBe(false)
  })

  it('gives a handle only to a component that declares two parameters', () => {
    const Defaulted = (_props: {} = {}, handle?: Handle) => <p>{typeof handle}</p>
    expect((<Defaulted />).toString()).toBe('<p>undefined</p>')
  })
})
