// @vitest-environment jsdom
/**
 * `walkPage` over jsdom, with a stand-in for Playwright's page: `evaluate` runs
 * in this document and Tab moves focus as a browser does. It covers what the
 * walk reads from the DOM (shadow trees, dialogs, names). Layout and computed
 * focus styles need Chromium: tests/walk.spec.ts.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseAriaLine, walkPage } from '../src/runner/walk.ts'

/** Every element of a tree in tab order: shadow content at its host, slotted content at its slot. */
function* flat(node: Element): Generator<Element> {
  yield node
  const slotted = node instanceof HTMLSlotElement ? node.assignedElements() : []
  const children = slotted.length > 0 ? slotted : (node.shadowRoot ?? node).children
  for (const child of children) yield* flat(child)
}

const active = (): Element | null => {
  let el = document.activeElement
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement
  return el
}

const isRendered = (el: Element): boolean => {
  for (let n: Node | null = el; n; n = n.parentNode ?? (n as ShadowRoot).host ?? null) {
    if (n === document) return true
    if (n instanceof HTMLElement && (n.hidden || (n.matches('dialog') && !n.hasAttribute('open'))))
      return false
  }
  return false
}

function press(key: string): void {
  const from = active() ?? document.body
  const go = from.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true }),
  )
  if (!go || !key.endsWith('Tab')) return
  const all = [...flat(document.body)]
  const stops = all.filter(
    (el) => el instanceof HTMLElement && isRendered(el) && (el.tabIndex >= 0 || el === from),
  )
  const next = stops[stops.indexOf(from) + (key === 'Tab' ? 1 : -1)] as HTMLElement | undefined
  if (next) next.focus()
  else (from as HTMLElement).blur()
}

/** What `ariaSnapshot` prints for the focused element, and the role the element itself has. */
type Aria = (el: Element) => { snapshot: string; role: string | null }

function fakePage(aria: Aria): Page {
  const focused = {
    ariaSnapshot: async () => aria(active()!).snapshot,
    and: (role: string) => ({ count: async () => (aria(active()!).role === role ? 1 : 0) }),
  }
  // `:focus` also matches a host that delegates focus, which comes first.
  const matches = (selector: string) => {
    if (selector !== ':focus') throw new Error(`unexpected selector ${selector}`)
    return { last: () => focused }
  }
  return {
    viewportSize: () => ({ width: 1440, height: 900 }),
    addStyleTag: async () => {},
    evaluate: async (fn: (arg: unknown) => unknown, arg: unknown) => fn(arg),
    screenshot: async () => {},
    waitForTimeout: async () => {},
    keyboard: { press: async (key: string) => press(key) },
    locator: matches,
    // Left to itself, getByRole finds no element hidden from the accessibility tree.
    getByRole: (role: string, options?: { includeHidden?: boolean }) =>
      options?.includeHidden ? role : 'none',
  } as unknown as Page
}

const button: Aria = (el) => ({
  snapshot: `- button ${JSON.stringify(el.textContent!.trim())}`,
  role: 'button',
})

/** Defines `<tag>` with this shadow content; a tag is registered once per run. */
let tags = 0
function shadowTag(html: string): string {
  const tag = `x-host-${++tags}`
  customElements.define(
    tag,
    class extends HTMLElement {
      constructor() {
        super()
        this.attachShadow({ mode: 'open' }).innerHTML = html
      }
    },
  )
  return tag
}

/** Runs `fn` on Escape, until the test ends. */
let listeners = new AbortController()
const onEscape = (fn: () => void) =>
  document.addEventListener('keydown', (e) => e.key === 'Escape' && fn(), {
    signal: listeners.signal,
  })

let outDir: string
const walk = (aria: Aria = button) => walkPage(fakePage(aria), { id: 'a', outDir, max: 10 })

beforeEach(() => {
  outDir = mkdtempSync(join(tmpdir(), 'walk-page-'))
  // jsdom has no layout, no pseudo-element styles and no hit testing.
  const rect = new DOMRect(10, 10, 100, 20)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(rect)
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    return (isRendered(this) ? [rect] : []) as unknown as DOMRectList
  })
  const computed = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => computed(el))
  vi.stubGlobal('scrollTo', () => {})
  document.elementFromPoint = () => null
})
afterEach(() => {
  listeners.abort()
  listeners = new AbortController()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  rmSync(outDir, { recursive: true, force: true })
})

describe('parseAriaLine', () => {
  it.each([
    [`- 'button "Filter: all"'`, 'button', 'Filter: all'],
    [`- 'link "It''s {here}"':\n  - /url: /`, 'link', "It's {here}"],
    ['- button "a\\nb"', 'button', 'a\nb'],
    ['- link /docs/:\n  - /url: /docs/', 'link', '/docs/'],
    ['- link /:\n  - /url: /', 'link', '/'],
    ['- textbox /date/: 1/2/', 'textbox', '/date/'],
    ['- link /: a/', 'link', '/'],
    ['- checkbox "Tick" [checked]', 'checkbox', 'Tick'],
    ['- textbox: "typed"', 'textbox', ''],
  ])('reads %s', (line, role, name) => {
    expect(parseAriaLine(line)).toEqual({ role, name })
  })
})

describe('a stop’s role and name', () => {
  it('are its own, not those of the first child of a focusable container', async () => {
    document.body.innerHTML = '<div tabindex="0" aria-label="Log"><h2>Today</h2></div>'
    // Playwright prints no line for a generic element, so the heading's comes first.
    const { stops } = await walk(() => ({ snapshot: '- heading "Today" [level=2]', role: null }))
    expect(stops.map((s) => [s.role, s.name])).toEqual([['div', 'Log']])
  })

  it('are the ones Playwright computes, where the element has a role', async () => {
    document.body.innerHTML = '<button>x</button>'
    const { stops } = await walk(() => ({ snapshot: '- switch "Dark mode"', role: 'switch' }))
    expect(stops.map((s) => [s.role, s.name])).toEqual([['switch', 'Dark mode']])
  })

  it('come from the page for an explicit generic role', async () => {
    document.body.innerHTML = '<div role="generic" tabindex="0" aria-label="Log"></div>'
    const { stops } = await walk(() => ({ snapshot: '- generic', role: 'generic' }))
    expect(stops.map((s) => s.name)).toEqual(['Log'])
  })

  it('come from every aria-labelledby id, or the title, when the snapshot gives none', async () => {
    document.body.innerHTML = `<span id="a">Delete</span><span id="b">report.pdf</span>
      <div tabindex="0" aria-labelledby="a b"></div><div tabindex="0" title="Resize"></div>`
    const { stops } = await walk(() => ({ snapshot: '', role: null }))
    expect(stops.map((s) => s.name)).toEqual(['Delete report.pdf', 'Resize'])
  })

  it('name an iframe by its title', async () => {
    document.body.innerHTML = '<iframe title="Preview" tabindex="0"></iframe>'
    const { stops, end } = await walk(() => ({ snapshot: '- iframe', role: null }))
    expect(end).toBe('iframe')
    expect(stops.map((s) => [s.role, s.name])).toEqual([['iframe', 'Preview']])
  })
})

describe('shadow trees', () => {
  it('checks the reverse order when the last stop is inside one', async () => {
    const tag = shadowTag('<button>Two</button>')
    document.body.innerHTML = `<button>One</button><${tag}></${tag}>`
    const { stops, reverse } = await walk()
    expect(stops.map((s) => s.name)).toEqual(['One', 'Two'])
    expect(reverse).toEqual({ checked: true, ok: true, mismatch: null })
  })

  it('counts a control inside one as in the dialog around it, also outside the story root', async () => {
    const tag = shadowTag('<button>In</button>')
    document.body.innerHTML = `<div id="storybook-root"></div>
      <div id="d" role="dialog"><${tag}></${tag}></div>`
    onEscape(() => document.getElementById('d')!.remove())
    const { stops, dialog } = await walk()
    expect(stops.map((s) => [s.name, s.inDialog])).toEqual([['In', true]])
    expect(dialog).toMatchObject({ present: true, modal: false, escapeCloses: true })
  })

  it('sees a modal dialog that holds slotted controls, and focus leaving it', async () => {
    const tag = shadowTag('<div role="dialog" aria-modal="true"><slot></slot></div>')
    document.body.innerHTML = `<${tag}><button>In</button></${tag}><button>Outside</button>`
    const { stops, end, dialog } = await walk()
    expect(stops.map((s) => s.inDialog)).toEqual([true, false])
    expect(end).toBe('escaped')
    expect(dialog).toMatchObject({
      present: true,
      modal: true,
      escaped: true,
      escapeCloses: false,
      focusStaysInside: true,
    })
  })

  it('knows an opener inside one that gets focus back', async () => {
    const tag = shadowTag('<button>Open</button>')
    document.body.innerHTML = `<div id="d" role="dialog" aria-modal="true"><button>In</button></div>
      <${tag}></${tag}>`
    const opener = document.querySelector(tag)!.shadowRoot!.querySelector('button')!
    onEscape(() => {
      document.getElementById('d')!.remove()
      opener.focus()
    })
    opener.focus()
    const { dialog } = await walk()
    expect(dialog).toMatchObject({ escapeCloses: true, focusRestored: true })
  })
})

describe('which dialog is open', () => {
  it('leaves out a closed one that is only hidden, in a shadow root or not', async () => {
    const hidden = '<div role="dialog" aria-modal="true" style="visibility:hidden">Closed</div>'
    const tag = shadowTag(hidden)
    document.body.innerHTML = `<button>One</button><button>Two</button><${tag}></${tag}>${hidden}`
    const { stops, end, dialog } = await walk()
    expect(stops).toHaveLength(2)
    expect(end).toBe('left-document')
    expect(dialog.present).toBe(false)
  })

  it('takes a native one that lost its open attribute as closed, though still rendered', async () => {
    document.body.innerHTML = `<button id="o">Open</button>
      <dialog open aria-modal="true"><button>In</button></dialog>`
    // Styled to stay in the page and fade, as `dialog { display: grid; opacity: 0 }` does.
    vi.mocked(Element.prototype.getClientRects).mockReturnValue([
      new DOMRect(10, 10, 100, 20),
    ] as unknown as DOMRectList)
    const opener = document.getElementById('o')!
    onEscape(() => {
      document.querySelector('dialog')!.removeAttribute('open')
      opener.focus()
    })
    document.addEventListener(
      'keydown',
      (e) => {
        // The dialog keeps Tab inside, so the walk starts and stays there.
        if (e.key !== 'Tab') return
        e.preventDefault()
        document.querySelector<HTMLElement>('dialog button')!.focus()
      },
      { signal: listeners.signal },
    )
    opener.focus()
    const { dialog } = await walk()
    expect(dialog).toEqual({
      present: true,
      modal: true,
      escaped: false,
      escapeCloses: true,
      focusStaysInside: null,
      focusRestored: true,
    })
  })

  it('takes focus in a modal opened over another as inside', async () => {
    document.body.innerHTML = `<div role="dialog" aria-modal="true">Below</div>
      <div role="dialog" aria-modal="true"><button>Confirm</button></div>`
    const { stops, dialog } = await walk()
    expect(stops.map((s) => s.name)).toEqual(['Confirm'])
    expect(dialog).toMatchObject({ present: true, modal: true, escaped: false })
  })
})

it('describes, counts and places a control in a shadow root by what is around its host', async () => {
  const tag = shadowTag('<button>In</button>')
  document.body.innerHTML = `<div id="bar" style="position:fixed"><${tag}></${tag}></div>`
  vi.stubGlobal('scrollY', 500)
  const { interactive, stops } = await walk()
  expect(interactive).toBe(1)
  expect(stops[0]!.selector).toBe(`div#bar > ${tag} > button`)
  expect(stops[0]!.pageBox).toEqual(stops[0]!.box)
})

it('sees a focus ring drawn on the host of a shadow root', async () => {
  const tag = shadowTag('<button style="outline:none">In</button>')
  document.body.innerHTML = `<${tag}></${tag}><button>Next</button>`
  const host = document.querySelector<HTMLElement>(tag)!
  host.addEventListener('focusin', () => (host.style.outlineStyle = 'solid'))
  host.addEventListener('focusout', () => (host.style.outlineStyle = ''))
  const { stops } = await walk()
  expect(stops[0]).toMatchObject({ indicator: true, indicatorProps: ['parent outline-style'] })
})

it('walks on when a stop is gone before it is described', async () => {
  document.body.innerHTML = `<span id="label">Gone</span>
    <button id="gone" aria-labelledby="label">x</button><button>After</button>`
  const page = fakePage(() => ({ snapshot: '', role: null }))
  const evaluate = page.evaluate.bind(page) as (fn: unknown, arg: unknown) => Promise<unknown>
  page.evaluate = (async (fn: unknown, arg: unknown) => {
    const result = await evaluate(fn, arg)
    // Re-rendered away right after it was found to hold focus.
    if ((result as { kind?: string })?.kind === 'stop') document.getElementById('gone')?.remove()
    return result
  }) as typeof page.evaluate
  const { stops } = await walkPage(page, { id: 'a', outDir, max: 10 })
  expect(stops[0]!.name).toBe('Gone')
})

describe('a dialog that closes when focus leaves it', () => {
  it.each(['native', 'removed'])('is not checked for Escape (%s)', async (kind) => {
    document.body.innerHTML = `<button>Open</button>
      ${kind === 'native' ? '<dialog open>' : '<dialog open role="dialog">'}<button id="in">In</button></dialog>
      <button>After</button>`
    const dialog = document.querySelector('dialog')!
    document.getElementById('in')!.addEventListener('blur', () => {
      if (kind === 'native') dialog.removeAttribute('open')
      else dialog.remove()
    })
    const record = await walk()
    expect(record.stops.map((s) => s.name)).toEqual(['Open', 'In', 'After'])
    expect(record.dialog).toEqual({
      present: true,
      modal: false,
      escaped: false,
      escapeCloses: null,
      focusStaysInside: null,
      focusRestored: null,
    })
  })
})
