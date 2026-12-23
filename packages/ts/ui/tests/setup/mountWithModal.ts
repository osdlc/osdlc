/**
 * Mount dialogs with a `UModal` stand-in that keeps what it was given, so a test can read the class
 * strings and listeners a dialog passes to the modal and send the events the modal would.
 *
 * `mountComponent`'s own stub renders the same slot but takes no `ui` and records nothing.
 */
import { createApp, defineComponent, h, type VNodeChild } from 'vue'

interface ModalContent {
  onEscapeKeyDown?: () => void
  onPointerDownOutside?: (event: CustomEvent<{ originalEvent: Event }>) => void
  style?: Record<string, string>
}

export interface ModalSeen {
  title?: string
  ui: { overlay?: string; content?: string }
  content: ModalContent
  /** The modal's own dismissal. */
  dismiss: () => void
}

export function mountWithModal(render: () => VNodeChild) {
  const modals = new Map<string | undefined, ModalSeen>()
  const UModal = defineComponent({
    inheritAttrs: false,
    props: ['open', 'title', 'ui', 'content'],
    emits: ['update:open', 'after:leave'],
    setup(props, { slots, emit }) {
      return () => {
        modals.set(props.title, {
          title: props.title,
          ui: props.ui ?? {},
          content: props.content ?? {},
          dismiss: () => emit('update:open', false),
        })
        return h('div', { role: 'dialog', 'aria-label': props.title }, slots.content?.())
      }
    },
  })
  const button = {
    render(this: { $slots: { default?: () => VNodeChild } }) {
      return h('button', { type: 'button' }, this.$slots.default?.() as never)
    },
  }
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({ render })
  app.component('UModal', UModal)
  app.component('UIcon', { render: () => h('i') })
  app.component('UButton', button)
  app.mount(host)
  return {
    host,
    /** The modal titled `title`, as last rendered. */
    modal: (title: string) => modals.get(title)!,
    unmount: () => {
      app.unmount()
      host.remove()
    },
  }
}

/** A press outside the dialog, as the modal reports it, on `target`. */
export function pressOutside(target: Element): CustomEvent<{ originalEvent: Event }> {
  const originalEvent = new Event('pointerdown', { bubbles: true })
  target.dispatchEvent(originalEvent)
  return new CustomEvent('pointerDownOutside', { cancelable: true, detail: { originalEvent } })
}
