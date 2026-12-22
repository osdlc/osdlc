/**
 * Mount one of this layer's components into happy-dom for a vitest suite.
 *
 * Plain `createApp` rather than a test-utils dependency: the suites here assert
 * on rendered structure, dispatched DOM events and emitted props, all of which
 * the runtime already gives.
 *
 * The Nuxt UI primitives the components render are auto-imported inside an app
 * and absent here, so `STUBS` holds a minimal stand-in for each, registered
 * globally on every mount. The form controls' stand-ins are `FORM_STUBS`,
 * shared with any suite that mounts the `DsSchema*` components.
 * Stubs that wrap content render their slot (`UModal` renders `#content`, which
 * is where its consumers put their markup) so the component's own tree
 * survives.
 */
import { createApp, h, type App, type Component } from 'vue'

import { FORM_STUBS } from '../../src/testing/stubs'

export interface MountedComponent {
  /** The element the app was mounted into. */
  host: HTMLElement
  app: App<Element>
  unmount: () => void
}

const STUBS: Record<string, Component> = {
  ...FORM_STUBS,
  // Nuxt's own router-aware anchor, auto-registered inside an app and
  // absent here — same reasoning as the `U*` stubs. The href IS
  // what a test reads, so the stub renders a real `<a>`.
  NuxtLink: {
    props: { to: { type: [String, Object], default: '' } },
    render: (ctx: { to: string | Record<string, unknown>; $slots: { default?: () => unknown } }) =>
      h('a', { href: typeof ctx.to === 'string' ? ctx.to : '#' }, ctx.$slots.default?.() as never),
  },
  UKbd: {
    render: (ctx: { $slots: { default?: () => unknown } }) =>
      h('kbd', ctx.$slots.default?.() as never),
  },
  // `content` spreads onto the dialog element, as the real modal does.
  // `title` becomes the dialog's `aria-label`: the real modal renders it as the
  // (visually hidden, under `#content`) DialogTitle that names the dialog, and
  // with no `title` that name is empty.
  UModal: {
    props: {
      content: { type: Object, default: undefined },
      title: { type: String, default: undefined },
    },
    render: (ctx: {
      content?: Record<string, unknown>
      title?: string
      $slots: { content?: () => unknown; default?: () => unknown }
    }) =>
      h(
        'div',
        { 'aria-label': ctx.title, ...ctx.content },
        (ctx.$slots.content?.() ?? ctx.$slots.default?.()) as never,
      ),
  },
  // `open` is a real prop (v-model:open), so clicking the default slot (the
  // trigger) has to emit `update:open` the way the real component does —
  // a test drives the popover by clicking the trigger, same as a user would.
  UPopover: {
    props: { open: { type: Boolean, default: false } },
    emits: ['update:open'],
    render: (ctx: {
      open: boolean
      $slots: { default?: () => unknown; content?: () => unknown }
      $emit: (event: 'update:open', value: boolean) => void
    }) =>
      h('span', [
        h(
          'span',
          { onClick: () => ctx.$emit('update:open', !ctx.open) },
          ctx.$slots.default?.() as never,
        ),
        ctx.open ? h('span', ctx.$slots.content?.() as never) : null,
      ]),
  },
}

export function mountComponent(
  component: Component,
  props: Record<string, unknown> = {},
  slots: Record<string, () => unknown> = {},
): MountedComponent {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({ render: () => h(component, props, slots as never) })
  for (const [name, stub] of Object.entries(STUBS)) app.component(name, stub)
  app.mount(host)
  return {
    host,
    app,
    unmount: () => {
      app.unmount()
      host.remove()
    },
  }
}
