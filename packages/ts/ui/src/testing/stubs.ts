/**
 * Stand-ins for the Nuxt and Nuxt UI components the `DsSchema*` components render, for a suite that
 * mounts them in happy-dom. Inside a Nuxt app the real components are auto-imported; here each is a
 * plain element that keeps the props and events a test drives: a text box takes what is typed and
 * a choice takes what is picked.
 *
 * @experimental
 */
import { defineComponent, h, renderSlot, type Component } from 'vue'

/** An item of `USelect`'s `items`: a primitive, or an object with a `label` and a `value`. */
type SelectItem = string | number | boolean | { label?: string; value?: unknown }

const itemValue = (item: SelectItem): unknown =>
  typeof item === 'object' && item !== null ? item.value : item

const itemLabel = (item: SelectItem): string =>
  typeof item === 'object' && item !== null ? String(item.label ?? item.value) : String(item)

export const FORM_STUBS: Record<string, Component> = {
  UIcon: { render: () => h('i') },
  // A real `<input>` that shows `modelValue` and emits what is typed, as the real one does. `size`
  // is declared so it does not land as the input's own `size` attribute; `type`, `disabled` and
  // `placeholder` ride attribute inheritance onto the element.
  UInput: {
    props: { modelValue: { type: [String, Number], default: undefined }, size: String },
    emits: ['update:modelValue'],
    render: (ctx: {
      modelValue: string | number | undefined
      $emit: (event: 'update:modelValue', value: string) => void
    }) =>
      h('input', {
        value: ctx.modelValue ?? '',
        onInput: (event: Event) =>
          ctx.$emit('update:modelValue', (event.target as HTMLInputElement).value),
      }),
  },
  // A real `<textarea>` that shows `modelValue` and emits what is typed. `rows` lands as the
  // attribute; `ui` and `size` are declared so they do not.
  UTextarea: {
    props: {
      modelValue: { type: String, default: undefined },
      rows: Number,
      ui: Object,
      size: String,
    },
    emits: ['update:modelValue'],
    render: (ctx: {
      modelValue: string | undefined
      rows: number | undefined
      $emit: (event: 'update:modelValue', value: string) => void
    }) =>
      h('textarea', {
        value: ctx.modelValue ?? '',
        rows: ctx.rows,
        onInput: (event: Event) =>
          ctx.$emit('update:modelValue', (event.target as HTMLTextAreaElement).value),
      }),
  },
  // A real `<select>` over `items`. An `<option>`'s value is its item's own value as text, so a
  // test reads and sets the select's value as the item's, and a change emits the item whose value
  // that is. With no item selected the first option is an empty one.
  USelect: {
    props: {
      modelValue: { type: null, default: undefined },
      items: { type: Array, default: () => [] },
      size: String,
    },
    emits: ['update:modelValue'],
    render: (ctx: {
      modelValue: unknown
      items: SelectItem[]
      $emit: (event: 'update:modelValue', value: unknown) => void
    }) => {
      const selected = ctx.items.findIndex((item) => itemValue(item) === ctx.modelValue)
      return h(
        'select',
        {
          value: selected < 0 ? '' : String(ctx.modelValue),
          onChange: (event: Event) => {
            const picked = (event.target as HTMLSelectElement).value
            const item = ctx.items.find((i) => String(itemValue(i)) === picked)
            if (item !== undefined) ctx.$emit('update:modelValue', itemValue(item))
          },
        },
        [
          selected < 0 ? h('option', { value: '' }) : null,
          ...ctx.items.map((item, index) =>
            h(
              'option',
              { value: String(itemValue(item)), selected: index === selected },
              itemLabel(item),
            ),
          ),
        ],
      )
    },
  },
  // A real `<button>`, because the components that reach Nuxt UI through `DsIconButton` (a
  // stepper's ± keys, a date field's "now", a form's "Remove") are driven in a test by clicking
  // it. It draws its default slot, or `label` when the slot draws nothing, as the real one does:
  // `DsButton` passes `label` through and always gives a slot, often an empty one. `disabled` is
  // declared so it lands as the attribute; `aria-label` and the click listener ride normal
  // attribute inheritance onto the root element.
  UButton: defineComponent({
    props: { icon: { type: String, default: undefined }, label: String, disabled: Boolean },
    setup:
      (props, { slots }) =>
      () =>
        h('button', { type: 'button', disabled: props.disabled }, [
          renderSlot(slots, 'default', {}, () => [props.label]),
        ]),
  }),
  // A `role="switch"` button that flips `modelValue` on click, as the real one does.
  USwitch: {
    props: { modelValue: Boolean, disabled: Boolean },
    emits: ['update:modelValue'],
    render: (ctx: {
      modelValue: boolean
      disabled: boolean
      $emit: (event: 'update:modelValue', value: boolean) => void
    }) =>
      h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': String(ctx.modelValue),
        disabled: ctx.disabled,
        onClick: () => ctx.$emit('update:modelValue', !ctx.modelValue),
      }),
  },
  // A click on the default slot, the trigger, emits `update:open` as the real one does; the `content`
  // slot is drawn while `open`.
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
  // Nuxt's own link, auto-registered inside an app. The `href` is what a test reads, so it is a real
  // `<a>`.
  NuxtLink: {
    props: { to: { type: [String, Object], default: '' } },
    render: (ctx: { to: string | Record<string, unknown>; $slots: { default?: () => unknown } }) =>
      h('a', { href: typeof ctx.to === 'string' ? ctx.to : '#' }, ctx.$slots.default?.() as never),
  },
}
