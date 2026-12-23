/**
 * `DsDataState`'s error branch: Retry is on by default and `retryable: false`
 * removes it, for a failure that repeating the read cannot fix.
 */
import { afterEach, describe, expect, test } from 'vitest'
import { createApp, defineComponent, h, type App } from 'vue'

const DsDataState = (await import('../app/components/DsDataState.vue')).default

const UButtonStub = defineComponent({
  inheritAttrs: false,
  props: { label: { type: String, default: '' } },
  setup(props, { attrs }) {
    return () =>
      h(
        'button',
        { type: 'button', 'data-retry': '', onClick: attrs.onClick as never },
        props.label,
      )
  },
})

let mounted: { app: App; host: HTMLElement } | null = null
afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted = null
})

function mountError(props: Record<string, unknown>) {
  const retries: number[] = []
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({
    render: () =>
      h(DsDataState, {
        status: 'error',
        error: new Error('no such file'),
        onRetry: () => retries.push(1),
        ...props,
      }),
  })
  app.component('UButton', UButtonStub)
  app.config.warnHandler = () => {}
  app.mount(host)
  mounted = { app, host }
  return { host, retries }
}

describe('DsDataState error text', () => {
  test.each([
    ['an Error with no message', new Error('')],
    ['a blank message', { message: '  ' }],
    ['an undefined message', { message: undefined }],
    ['an empty string', ''],
    ['nothing', undefined],
  ])('%s still says something', (_, error) => {
    const { host } = mountError({ error, retryable: false })
    expect(host.textContent!.trim()).toBe('Something went wrong.')
  })

  test.each([['disk full'], [{ message: 'disk full' }], [new Error('disk full')]])(
    'the message is shown as it is',
    (error) => {
      const { host } = mountError({ error, retryable: false })
      expect(host.textContent!.trim()).toBe('disk full')
    },
  )
})

describe('DsDataState retryable', () => {
  test('shows Retry by default and emits retry', () => {
    const { host, retries } = mountError({})
    host.querySelector<HTMLButtonElement>('[data-retry]')!.click()
    expect(retries).toHaveLength(1)
  })

  test('retryable false shows the message without Retry', () => {
    const { host } = mountError({ retryable: false })
    expect(host.textContent).toContain('no such file')
    expect(host.querySelector('[data-retry]')).toBeNull()
  })
})
