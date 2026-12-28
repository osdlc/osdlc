/**
 * The Web access section against a fake `WebAccessClient`.: toggling
 * calls `set` and renders the returned share URLs, the form is absent
 * without `manageSharing`, and the
 * plain-HTTP warning tracks `enabled` and `listen`.: the
 * view-only link leads, the full link is collapsed and each link rotates by
 * grant. Access comes from `provideAccess` over a non-desktop jsdom.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createApp, defineComponent, h, type App } from 'vue'
import WebAccessSettings from '../app/components/WebAccessSettings.vue'
import { provideAccess, resetAccess } from '../app/composables/useAccess'
import type { AccessState, Permission } from '../app/utils/access'
import type { WebAccessClient, WebAccessConfig, WebAccessStatus } from '../app/utils/web-access'

// The Nuxt UI / design-system components reach the SFC by auto-import; mount
// native stand-ins that keep the props the section sets. The real components'
// event wiring is not exercised here.
const Slotted = defineComponent({
  setup:
    (_p, { slots }) =>
    () =>
      h('div', slots.default?.()),
})
const Switch = defineComponent({
  props: { modelValue: Boolean, disabled: Boolean },
  emits: ['update:modelValue'],
  setup:
    (p, { emit }) =>
    () =>
      h('input', {
        type: 'checkbox',
        checked: p.modelValue,
        disabled: p.disabled,
        onChange: (e: Event) => emit('update:modelValue', (e.target as HTMLInputElement).checked),
      }),
})
const Select = defineComponent({
  props: { modelValue: String, items: Array, disabled: Boolean },
  emits: ['update:modelValue'],
  setup:
    (p, { emit }) =>
    () =>
      h(
        'select',
        {
          value: p.modelValue,
          disabled: p.disabled,
          onChange: (e: Event) => emit('update:modelValue', (e.target as HTMLSelectElement).value),
        },
        (p.items as { label: string; value: string }[]).map((i) =>
          h('option', { value: i.value }, i.label),
        ),
      ),
})
const Input = defineComponent({
  props: { modelValue: [String, Number], disabled: Boolean },
  emits: ['update:modelValue'],
  setup:
    (p, { emit }) =>
    () =>
      h('input', {
        value: p.modelValue,
        disabled: p.disabled,
        onInput: (e: Event) => emit('update:modelValue', (e.target as HTMLInputElement).value),
      }),
})
const Button = defineComponent({
  props: { disabled: Boolean },
  setup:
    (p, { slots }) =>
    () =>
      h('button', { disabled: p.disabled }, slots.default?.()),
})

const URL1 = 'http://192.168.1.5:7421/?t=abc'
const FULL1 = 'http://192.168.1.5:7421/?t=full'
const ADMIN1 = 'http://192.168.1.5:7421/?t=admin'
const urls = (read: string[] = [], full: string[] = [], admin: string[] = []) => ({
  read,
  full,
  admin,
})

const MANAGER: AccessState = {
  context: 'webLocal',
  grant: 'full',
  permissions: ['write', 'manageSharing'],
}

/** Grant `permissions` to the viewer, as a web provider would after loading. */
function allow(...permissions: Permission[]): void {
  provideAccess({ load: async () => ({ context: 'webRemote', grant: 'full', permissions }) })
}

beforeEach(() => provideAccess({ load: async () => MANAGER }))
afterEach(resetAccess)

function status(over: Partial<WebAccessStatus> = {}): WebAccessStatus {
  return {
    enabled: false,
    listen: 'loopback',
    port: 7421,
    admin: false,
    running: false,
    shareUrls: urls(),
    ...over,
  }
}

function fakeClient(initial: WebAccessStatus) {
  const calls: WebAccessConfig[] = []
  let current = initial
  const client: WebAccessClient = {
    status: async () => current,
    interfaces: async () => [
      { name: 'lo0', ip: '127.0.0.1', isLoopback: true },
      { name: 'en0', ip: '192.168.1.5', isLoopback: false },
    ],
    set: async (cfg) => {
      calls.push(cfg)
      current = status({
        ...cfg,
        running: cfg.enabled,
        shareUrls: cfg.enabled ? urls([URL1]) : urls(),
      })
      return current
    },
    rotateToken: vi.fn(async () => current),
  }
  return { client, calls }
}

let app: App | null = null
let host: HTMLElement | null = null

async function mount(client: WebAccessClient): Promise<HTMLElement> {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(WebAccessSettings, { client })
  for (const [name, c] of Object.entries({
    DsSurfaceSection: Slotted,
    DsSettingRow: Slotted,
    USwitch: Switch,
    UCheckbox: Switch,
    DsSelect: Select,
    DsInput: Input,
    DsButton: Button,
  })) {
    app.component(name, c)
  }
  app.mount(host)
  await settle()
  return host
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0))
}

/** Poll until `ready()` holds, or throw naming `what` never arrived. */
async function until(ready: () => boolean, what: string): Promise<void> {
  for (let i = 0; !ready(); i++) {
    if (i > 200) throw new Error(`never arrived: ${what}`)
    await new Promise((r) => setTimeout(r, 0))
  }
}

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = host = null
})

const q = (h: HTMLElement, id: string) => h.querySelector(`[data-testid="${id}"]`) as HTMLElement
/** Tick or untick a switch, as a click does. */
function set(h: HTMLElement, id: string, on: boolean): void {
  const box = q(h, id) as HTMLInputElement
  box.checked = on
  box.dispatchEvent(new Event('change'))
}

describe('WebAccessSettings', () => {
  test('toggling on calls set with enabled: true and renders the share URLs with a QR', async () => {
    const { client, calls } = fakeClient(status())
    const el = await mount(client)
    expect(el.querySelector('[data-wa-url]')).toBeNull()

    const toggle = q(el, 'wa-toggle') as HTMLInputElement
    toggle.checked = true
    toggle.dispatchEvent(new Event('change'))
    await settle()

    expect(calls).toEqual([{ enabled: true, listen: 'loopback', port: 7421, admin: false }])
    expect(el.querySelector('[data-wa-url]')?.textContent).toBe(URL1)
    expect(el.querySelector('[data-wa-qr] svg')).not.toBeNull()
    expect(q(el, 'wa-status').textContent).toContain('Running on port 7421')
  })

  test('picking specific interfaces sends the chosen IPs', async () => {
    const { client, calls } = fakeClient(status({ enabled: true, running: true }))
    const el = await mount(client)
    const select = q(el, 'wa-listen') as HTMLSelectElement
    select.value = 'specific'
    select.dispatchEvent(new Event('change'))
    await settle()
    expect(calls).toEqual([]) // nothing chosen yet, so nothing sent
    expect(el.querySelector('[data-wa-needs-iface]')).not.toBeNull()

    const box = q(el, 'wa-iface-192.168.1.5') as HTMLInputElement
    box.checked = true
    box.dispatchEvent(new Event('change'))
    await settle()
    expect(calls).toEqual([
      { enabled: true, listen: { interfaces: ['192.168.1.5'] }, port: 7421, admin: false },
    ])
  })

  test('without manageSharing the form and regenerate are absent, links stay', async () => {
    allow('write')
    const { client, calls } = fakeClient(
      status({ enabled: true, running: true, shareUrls: urls([URL1]) }),
    )
    const el = await mount(client)
    for (const id of ['wa-toggle', 'wa-listen', 'wa-port', 'wa-rotate-read']) {
      expect(q(el, id), id).toBeNull()
    }
    expect(el.querySelector('[data-wa-readonly]')).not.toBeNull()
    expect(el.querySelector('[data-wa-url]')?.textContent).toBe(URL1) // still visible
    expect(calls).toEqual([])
  })

  test.each<[Partial<WebAccessStatus>, boolean]>([
    [{ enabled: false, listen: 'loopback' }, false],
    [{ enabled: true, listen: 'loopback' }, false],
    [{ enabled: false, listen: 'allInterfaces' }, false],
    [{ enabled: true, listen: 'allInterfaces' }, true],
    [{ enabled: true, listen: { interfaces: ['192.168.1.5'] } }, true],
  ])('plain-HTTP warning for %j is %s', async (over, warns) => {
    const el = await mount(fakeClient(status(over)).client)
    expect(!!q(el, 'wa-http-warning')).toBe(warns)
  })

  test('shows the backend error in the status line', async () => {
    const el = await mount(fakeClient(status({ enabled: true, error: 'port in use' })).client)
    expect(q(el, 'wa-status').textContent).toContain('Error: port in use')
  })

  test('view-only link first, full link collapsed behind a warning', async () => {
    const { client } = fakeClient(
      status({ enabled: true, running: true, shareUrls: urls([URL1], [FULL1]) }),
    )
    const el = await mount(client)
    expect([...el.querySelectorAll('[data-wa-url]')].map((n) => n.textContent)).toEqual([URL1])
    expect(q(el, 'wa-show-full').textContent).toContain('Show full-access link')

    q(el, 'wa-show-full').click()
    await settle()
    expect([...el.querySelectorAll('[data-wa-url]')].map((n) => n.textContent)).toEqual([
      URL1,
      FULL1,
    ])
    expect(q(el, 'wa-full-warning').textContent).toContain('edit')
    expect(el.querySelector('[data-wa-links="full"] [data-wa-qr] svg')).not.toBeNull()
  })

  test('a viewer without manageSharing never sees the full link, even if sent', async () => {
    allow('write')
    const { client } = fakeClient(
      status({ enabled: true, running: true, shareUrls: urls([URL1], [FULL1]) }),
    )
    const el = await mount(client)
    expect(el.textContent).not.toContain(FULL1)
    expect(q(el, 'wa-show-full')).toBeNull()
  })

  test.each<['read' | 'full' | 'admin', string]>([
    ['read', 'wa-rotate-read'],
    ['full', 'wa-rotate-full'],
    ['admin', 'wa-rotate-admin'],
  ])('regenerating the %s link calls rotateToken with that grant', async (grant, id) => {
    const { client } = fakeClient(
      status({
        enabled: true,
        running: true,
        admin: true,
        shareUrls: urls([URL1], [FULL1], [ADMIN1]),
      }),
    )
    const fresh = 'http://192.168.1.5:7421/?t=new'
    vi.mocked(client.rotateToken).mockResolvedValueOnce(
      status({ enabled: true, running: true, shareUrls: urls([fresh], [FULL1]) }),
    )
    const el = await mount(client)
    q(el, 'wa-show-full').click()
    q(el, 'wa-show-admin').click()
    await settle()
    q(el, id).click()
    await settle()
    expect(client.rotateToken).toHaveBeenCalledExactlyOnceWith(grant)
    if (grant === 'read') expect(el.querySelector('[data-wa-url]')?.textContent).toBe(fresh)
  })

  test('saving another setting passes the admin link setting on', async () => {
    const { client, calls } = fakeClient(status({ admin: true, adminLink: true }))
    const el = await mount(client)
    const toggle = q(el, 'wa-toggle') as HTMLInputElement
    toggle.checked = true
    toggle.dispatchEvent(new Event('change'))
    await settle()
    expect(calls).toEqual([
      { enabled: true, listen: 'loopback', port: 7421, admin: true, adminLink: true },
    ])
  })

  test('admin off: no admin block, and the switch sends admin: true', async () => {
    const { client, calls } = fakeClient(status({ enabled: true, running: true }))
    const el = await mount(client)
    expect(el.querySelector('[data-wa-links="admin"]')).toBeNull()
    expect((q(el, 'wa-admin-toggle') as HTMLInputElement).checked).toBe(false)

    const toggle = q(el, 'wa-admin-toggle') as HTMLInputElement
    toggle.checked = true
    toggle.dispatchEvent(new Event('change'))
    await settle()
    expect(calls).toEqual([{ enabled: true, listen: 'loopback', port: 7421, admin: true }])
  })

  test('admin on: the warning shows, the link and QR stay hidden until revealed', async () => {
    const { client } = fakeClient(
      status({
        enabled: true,
        running: true,
        admin: true,
        shareUrls: urls([URL1], [FULL1], [ADMIN1]),
      }),
    )
    const el = await mount(client)
    expect((q(el, 'wa-admin-toggle') as HTMLInputElement).checked).toBe(true)
    const warning = q(el, 'wa-admin-warning').textContent ?? ''
    expect(warning).toContain('run any command on this computer')
    expect(warning).toContain('not encrypted')
    expect(el.querySelector('[data-wa-links="admin"] [data-wa-url]')).toBeNull()
    expect(el.querySelector('[data-wa-links="admin"] [data-wa-qr]')).toBeNull()
    expect(el.innerHTML).not.toContain('t=admin')
    q(el, 'wa-show-admin').click()
    await settle()
    expect(q(el, 'wa-show-admin').textContent).toContain('Hide admin link')
    expect(q(el, 'wa-admin-warning')).not.toBeNull()
    expect(el.querySelector('[data-wa-links="admin"] [data-wa-url]')?.textContent).toBe(ADMIN1)
    expect(el.querySelector('[data-wa-links="admin"] [data-wa-qr] svg')).not.toBeNull()
  })

  test('a viewer without manageSharing sees no admin switch or link, even if sent', async () => {
    allow('write')
    const { client } = fakeClient(
      status({
        enabled: true,
        running: true,
        admin: true,
        shareUrls: urls([URL1], [FULL1], [ADMIN1]),
      }),
    )
    const el = await mount(client)
    expect(q(el, 'wa-admin-toggle')).toBeNull()
    expect(el.querySelector('[data-wa-links="admin"]')).toBeNull()
    expect(el.textContent).not.toContain(ADMIN1)
  })

  test('a rejected set shows the error and re-reads the status', async () => {
    const { client } = fakeClient(status())
    client.set = async () => {
      throw new Error('bind failed')
    }
    const el = await mount(client)
    const toggle = q(el, 'wa-toggle') as HTMLInputElement
    toggle.checked = true
    toggle.dispatchEvent(new Event('change'))
    await settle()
    expect(el.querySelector('[data-wa-error]')?.textContent).toContain('bind failed')
    expect(toggle.checked).toBe(false)
  })

  test('an invalid port shows a message and sends nothing', async () => {
    const { client, calls } = fakeClient(status())
    const el = await mount(client)
    const port = q(el, 'wa-port') as HTMLInputElement
    port.value = '99999'
    port.dispatchEvent(new Event('input'))
    port.dispatchEvent(new Event('change'))
    await settle()
    expect(el.querySelector('[data-wa-error]')?.textContent).toContain('Port must be')
    expect(calls).toEqual([])
  })

  test('shows the load error', async () => {
    const { client } = fakeClient(status())
    client.status = async () => {
      throw new Error('ipc down')
    }
    const el = await mount(client)
    expect(el.querySelector('[data-wa-load-error]')?.textContent).toContain('ipc down')
  })

  test('the copy button writes the URL to the clipboard', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    try {
      const { client } = fakeClient(
        status({ enabled: true, running: true, shareUrls: urls([URL1]) }),
      )
      const el = await mount(client)
      q(el, `wa-copy-read-0`).click()
      await settle()
      expect(writeText).toHaveBeenCalledWith(URL1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  test('unticking the last interface sends nothing', async () => {
    const { client, calls } = fakeClient(
      status({ enabled: true, running: true, listen: { interfaces: ['192.168.1.5'] } }),
    )
    const el = await mount(client)
    const box = q(el, 'wa-iface-192.168.1.5') as HTMLInputElement
    box.checked = false
    box.dispatchEvent(new Event('change'))
    await settle()
    expect(calls).toEqual([])
    expect(el.querySelector('[data-wa-needs-iface]')?.textContent).toContain(
      'still listening on the previous setting',
    )
  })

  test('unticking the last interface of a stopped server does not claim it is listening', async () => {
    const { client } = fakeClient(
      status({ enabled: true, running: false, listen: { interfaces: ['192.168.1.5'] } }),
    )
    const el = await mount(client)
    const box = q(el, 'wa-iface-192.168.1.5') as HTMLInputElement
    box.checked = false
    box.dispatchEvent(new Event('change'))
    await settle()
    const note = el.querySelector('[data-wa-needs-iface]')
    expect(note?.textContent).toContain('choose at least one interface')
    expect(note?.textContent).not.toContain('still listening')
  })

  test('the form and its off switch stay when the interfaces cannot be listed', async () => {
    const { client, calls } = fakeClient(
      status({ enabled: true, running: true, listen: { interfaces: ['10.0.0.9'] } }),
    )
    client.interfaces = async () => {
      throw new Error('web access interfaces: HTTP 500')
    }
    const el = await mount(client)
    expect(el.querySelector('[data-wa-iface-error]')?.textContent).toContain('HTTP 500')
    set(el, 'wa-toggle', false)
    await settle()
    expect(calls).toEqual([
      { enabled: false, listen: { interfaces: ['10.0.0.9'] }, port: 7421, admin: false },
    ])
  })

  test('an address this computer no longer has is listed, so it can be unticked', async () => {
    const { client, calls } = fakeClient(
      status({ enabled: true, listen: { interfaces: ['192.168.1.5', '10.0.0.9'] } }),
    )
    const el = await mount(client)
    set(el, 'wa-iface-10.0.0.9', false)
    await settle()
    expect(calls.map((c) => c.listen)).toEqual([{ interfaces: ['192.168.1.5'] }])
    expect(q(el, 'wa-iface-10.0.0.9')).toBeNull()
  })

  test('a failed load can be tried again', async () => {
    const { client } = fakeClient(status({ enabled: true, running: true }))
    const read = client.status
    client.status = async () => {
      throw new Error('ipc down')
    }
    const el = await mount(client)
    expect(q(el, 'wa-toggle')).toBeNull()
    client.status = read
    q(el, 'wa-retry').click()
    await settle()
    expect((q(el, 'wa-toggle') as HTMLInputElement).checked).toBe(true)
  })

  test('share-link test ids use the list index, not the URL', async () => {
    const { client } = fakeClient(
      status({
        enabled: true,
        running: true,
        shareUrls: urls([URL1, 'http://192.168.1.5:7421/?t=two']),
      }),
    )
    const el = await mount(client)
    const ids = [...el.querySelectorAll('[data-wa-share] [data-testid]')].map((n) =>
      n.getAttribute('data-testid'),
    )
    expect(ids).toEqual(['wa-copy-read-0', 'wa-copy-read-1'])
    expect(ids.join()).not.toContain('t=')
  })

  test.each<['admin' | 'full', string, string]>([
    ['admin', 'wa-show-admin', ADMIN1],
    ['full', 'wa-show-full', FULL1],
  ])('a revealed %s link is hidden again after sharing goes off and on', async (_, btn, url) => {
    const { client } = fakeClient(status())
    let current = status({
      enabled: true,
      running: true,
      admin: true,
      shareUrls: urls([URL1], [FULL1], [ADMIN1]),
    })
    client.status = async () => current
    client.set = async (cfg) => {
      current = status({
        ...cfg,
        running: cfg.enabled,
        shareUrls: cfg.enabled ? urls([URL1], [FULL1], [ADMIN1]) : urls(),
      })
      return current
    }
    const el = await mount(client)
    q(el, btn).click()
    await settle()
    expect(el.innerHTML).toContain(url)
    for (const on of [false, true]) {
      const toggle = q(el, 'wa-toggle') as HTMLInputElement
      toggle.checked = on
      toggle.dispatchEvent(new Event('change'))
      await settle()
    }
    expect(el.innerHTML).not.toContain(url)
    expect(q(el, btn).textContent).toContain('Show')
  })

  test.each<[string, () => Promise<AccessState>]>([
    ['fails', () => Promise.reject(new Error('offline'))],
    ['never settles', () => new Promise<AccessState>(() => {})],
  ])('interfaces() refused while the access load %s: the status still renders', async (_, load) => {
    provideAccess({ load })
    const { client } = fakeClient(status({ enabled: true, running: true }))
    client.interfaces = async () => {
      throw new Error('web access interfaces: HTTP 403')
    }
    const el = await mount(client)
    expect(el.querySelector('[data-wa-load-error]')).toBeNull()
    expect(q(el, 'wa-status')).not.toBeNull()
  })

  test('a viewer who cannot manage sharing still loads when interfaces() is refused', async () => {
    allow('write')
    const { client } = fakeClient(status({ enabled: true, running: true }))
    client.interfaces = async () => {
      throw new Error('web access interfaces: HTTP 403')
    }
    const el = await mount(client)
    expect(el.querySelector('[data-wa-load-error]')).toBeNull()
    expect(q(el, 'wa-status')).not.toBeNull()
  })

  test('turning sharing off is sent even with no interface ticked', async () => {
    const { client, calls } = fakeClient(
      status({ enabled: true, running: true, listen: { interfaces: ['192.168.1.5'] } }),
    )
    const el = await mount(client)
    const box = q(el, 'wa-iface-192.168.1.5') as HTMLInputElement
    box.checked = false
    box.dispatchEvent(new Event('change'))
    await settle()

    const toggle = q(el, 'wa-toggle') as HTMLInputElement
    toggle.checked = false
    toggle.dispatchEvent(new Event('change'))
    await until(() => calls.length > 0, 'the set call')
    expect(calls).toEqual([
      { enabled: false, listen: { interfaces: ['192.168.1.5'] }, port: 7421, admin: false },
    ])
    await until(() => !!q(el, 'wa-status').textContent?.includes('Off'), 'the Off status line')
  })

  test('turning admin access off is sent even with an invalid port draft', async () => {
    const { client, calls } = fakeClient(
      status({ enabled: true, running: true, admin: true, listen: 'allInterfaces' }),
    )
    const el = await mount(client)
    const port = q(el, 'wa-port') as HTMLInputElement
    port.value = '0'
    port.dispatchEvent(new Event('input'))
    await settle()

    const toggle = q(el, 'wa-admin-toggle') as HTMLInputElement
    toggle.checked = false
    toggle.dispatchEvent(new Event('change'))
    await until(() => calls.length > 0, 'the set call')
    expect(calls).toEqual([{ enabled: true, listen: 'allInterfaces', port: 7421, admin: false }])
    await until(() => !!el.querySelector('[data-wa-error]'), 'the not-applied message')
    expect(el.querySelector('[data-wa-error]')?.textContent).toContain(
      'Turned off. The other changes were not applied: port must be',
    )
  })

  test('turning sharing off with no interface ticked says the interface change was not applied', async () => {
    const { client, calls } = fakeClient(
      status({ enabled: true, running: true, listen: { interfaces: ['192.168.1.5'] } }),
    )
    const el = await mount(client)
    const box = q(el, 'wa-iface-192.168.1.5') as HTMLInputElement
    box.checked = false
    box.dispatchEvent(new Event('change'))
    await settle()

    const toggle = q(el, 'wa-toggle') as HTMLInputElement
    toggle.checked = false
    toggle.dispatchEvent(new Event('change'))
    await until(() => !!el.querySelector('[data-wa-error]'), 'the not-applied message')
    expect(calls).toHaveLength(1)
    expect(el.querySelector('[data-wa-error]')?.textContent).toContain(
      'The other changes were not applied: choose at least one interface.',
    )
  })

  test('a client that cannot change anything shows no form, whatever the viewer holds', async () => {
    const { client } = fakeClient(status({ enabled: true, running: true, admin: true }))
    const el = await mount({ ...client, readOnly: true })
    expect(q(el, 'wa-toggle')).toBeNull()
    expect(q(el, 'wa-admin-toggle')).toBeNull()
    expect(el.querySelector('[data-wa-readonly]')).not.toBeNull()
  })

  test('a viewer without manageSharing is not shown the text of the error', async () => {
    allow('write')
    const { client } = fakeClient(status({ enabled: true, error: '/Users/me/token: denied' }))
    const el = await mount(client)
    expect(q(el, 'wa-status').textContent).toContain('it could not start')
    expect(el.innerHTML).not.toContain('/Users/me')
  })

  test.each([
    ['on', false],
    ['off', true],
  ])(
    'a switch %s that fails and cannot be checked shows no switch until a retry',
    async (_, admin) => {
      const { client } = fakeClient(status({ enabled: true, running: true, admin }))
      const { set: apply, status: read } = client
      const el = await mount(client)
      client.set = async () => {
        client.status = client.set as never
        throw new Error('ipc down')
      }
      set(el, 'wa-admin-toggle', !admin)
      await settle()
      expect(q(el, 'wa-admin-toggle')).toBeNull()
      expect(el.querySelector('[data-wa-load-error]')?.textContent).toContain(
        'may have been applied',
      )
      Object.assign(client, { set: apply, status: read })
      q(el, 'wa-retry').click()
      await settle()
      expect((q(el, 'wa-admin-toggle') as HTMLInputElement).checked).toBe(admin)
      expect(el.querySelector('[data-wa-error]')).toBeNull()
    },
  )

  test.each(['wa-toggle', 'wa-admin-toggle'])(
    'with no status to go by, turning %s off turns both off',
    async (id) => {
      const { client, calls } = fakeClient(
        status({ enabled: true, running: true, admin: true, listen: 'allInterfaces' }),
      )
      const el = await mount(client)
      client.status = async () => {
        throw new Error('ipc down')
      }
      set(el, id, false)
      await settle()
      expect(calls).toEqual([{ enabled: false, listen: 'loopback', port: 7421, admin: false }])
      expect(el.querySelector('[data-wa-error]')?.textContent).toContain('were both turned off')
    },
  )

  test('with no status to go by, turning something on sends nothing and keeps the form', async () => {
    const { client, calls } = fakeClient(status())
    const el = await mount(client)
    client.status = async () => {
      throw new Error('ipc down')
    }
    set(el, 'wa-toggle', true)
    await settle()
    expect(calls).toEqual([])
    expect((q(el, 'wa-toggle') as HTMLInputElement).checked).toBe(false)
    expect(el.querySelector('[data-wa-error]')?.textContent).toContain('Nothing was changed')
  })

  test('a turn-off that fails is not reported as done, with an invalid port draft too', async () => {
    const { client } = fakeClient(status({ enabled: true, running: true }))
    client.set = async () => {
      throw new Error('disk full')
    }
    const el = await mount(client)
    const port = q(el, 'wa-port') as HTMLInputElement
    port.value = '0'
    port.dispatchEvent(new Event('input'))
    set(el, 'wa-toggle', false)
    await settle()
    expect((q(el, 'wa-toggle') as HTMLInputElement).checked).toBe(true)
    expect(el.querySelector('[data-wa-error]')?.textContent?.trim()).toBe('disk full')
  })

  test('a pending switch is applied once an interface is ticked', async () => {
    const { client, calls } = fakeClient(status({ listen: { interfaces: [] } }))
    const el = await mount(client)
    set(el, 'wa-toggle', true)
    await settle()
    expect(calls).toEqual([])
    set(el, 'wa-iface-192.168.1.5', true)
    await settle()
    expect(calls).toEqual([
      { enabled: true, listen: { interfaces: ['192.168.1.5'] }, port: 7421, admin: false },
    ])
  })
})

describe('settings changed in another window', () => {
  const ON = status({ enabled: true, running: true, admin: true })

  /** Mount on `shown`, then let another window leave the backend at `now`. */
  async function stale(shown: WebAccessStatus, now: WebAccessStatus) {
    const { client, calls } = fakeClient(shown)
    const el = await mount(client)
    client.status = async () => now
    return { el, calls }
  }

  test.each<[string, WebAccessStatus]>([
    ['admin access', { ...ON, admin: false }],
    ['sharing', { ...ON, enabled: false, running: false }],
  ])('%s turned off there is not turned on by a change here', async (_, now) => {
    const { el, calls } = await stale(ON, now)
    const port = q(el, 'wa-port') as HTMLInputElement
    port.value = '8000'
    port.dispatchEvent(new Event('input'))
    port.dispatchEvent(new Event('change'))
    await settle()
    expect(calls).toEqual([])
    expect((q(el, 'wa-admin-toggle') as HTMLInputElement).checked).toBe(now.admin)
    expect((q(el, 'wa-toggle') as HTMLInputElement).checked).toBe(now.enabled)
    expect(el.querySelector('[data-wa-error]')?.textContent).toContain('changed in another window')
  })

  test('sharing is not turned on with an admin link turned on elsewhere', async () => {
    const shown = status({ admin: true, adminLink: false })
    const { el, calls } = await stale(shown, { ...shown, adminLink: true })
    set(el, 'wa-toggle', true)
    await settle()
    expect(calls).toEqual([])
    expect(el.querySelector('[data-wa-error]')?.textContent).toContain('changed in another window')
  })

  test('sharing is not turned on for more interfaces than this window shows', async () => {
    const { el, calls } = await stale(status(), status({ listen: 'allInterfaces' }))
    set(el, 'wa-toggle', true)
    await settle()
    expect(calls).toEqual([])
    expect((q(el, 'wa-listen') as HTMLSelectElement).value).toBe('all')
  })

  test('turning sharing off is sent, with the settings held now', async () => {
    const { el, calls } = await stale(ON, { ...ON, admin: false, listen: 'allInterfaces' })
    set(el, 'wa-toggle', false)
    await settle()
    expect(calls).toEqual([{ enabled: false, listen: 'allInterfaces', port: 7421, admin: false }])
    expect(el.querySelector('[data-wa-error]')).toBeNull()
  })

  test('a port typed here and sharing turned off: only the switch is sent', async () => {
    const { el, calls } = await stale(ON, { ...ON, admin: false })
    const port = q(el, 'wa-port') as HTMLInputElement
    port.value = '8000'
    port.dispatchEvent(new Event('input'))
    set(el, 'wa-toggle', false)
    await settle()
    expect(calls).toEqual([{ enabled: false, listen: 'loopback', port: 7421, admin: false }])
    expect(el.querySelector('[data-wa-error]')?.textContent).toContain(
      'Turned off. The other changes were not applied',
    )
  })

  async function focus() {
    window.dispatchEvent(new Event('focus'))
    await settle()
  }
  const checked = (el: HTMLElement, id: string) => (q(el, id) as HTMLInputElement).checked

  test('focus shows the new settings', async () => {
    const { el } = await stale(ON, { ...ON, admin: false })
    await focus()
    expect(checked(el, 'wa-admin-toggle')).toBe(false)
    expect(el.querySelector('[data-wa-error]')).toBeNull()
  })

  test('focus keeps a change that is not applied yet while the settings are the same', async () => {
    const { el } = await stale(ON, { ...ON })
    const port = q(el, 'wa-port') as HTMLInputElement
    port.value = '80'
    port.dispatchEvent(new Event('input'))
    await focus()
    expect(port.value).toBe('80')
    expect(el.querySelector('[data-wa-error]')).toBeNull()
  })

  test.each([
    ['no interface ticked', 'wa-listen', 'specific', 'change'],
    ['an invalid port', 'wa-port', '0', 'input'],
  ])('with %s, focus still shows that sharing was turned on', async (_, id, value, event) => {
    const { el, calls } = await stale(status(), ON)
    const field = q(el, id) as HTMLInputElement
    field.value = value
    field.dispatchEvent(new Event(event))
    await settle()
    expect(checked(el, 'wa-toggle')).toBe(false)
    await focus()
    expect(checked(el, 'wa-toggle')).toBe(true)
    expect(checked(el, 'wa-admin-toggle')).toBe(true)
    expect(q(el, 'wa-status').textContent).toContain('Running')
    expect(el.querySelector('[data-wa-error]')?.textContent).toContain('changed in another window')
    expect(calls).toEqual([])
  })

  test('focus shows a new link and error, and keeps a change that is not applied yet', async () => {
    const { el } = await stale(ON, { ...ON, running: false, error: 'port in use' })
    const port = q(el, 'wa-port') as HTMLInputElement
    port.value = '80'
    port.dispatchEvent(new Event('input'))
    await focus()
    expect(port.value).toBe('80')
    expect(q(el, 'wa-status').textContent).toContain('port in use')
  })

  test.each<[string, WebAccessStatus, WebAccessStatus]>([
    ['wa-toggle', ON, { ...ON, enabled: false, running: false }],
    ['wa-admin-toggle', ON, { ...ON, admin: false }],
    [
      'wa-iface-192.168.1.5',
      { ...ON, listen: { interfaces: ['127.0.0.1', '192.168.1.5'] } },
      { ...ON, listen: { interfaces: ['127.0.0.1'] } },
    ],
    // The new settings moved this switch under the click.
    ['wa-admin-toggle', { ...ON, admin: false }, { ...ON, admin: false, listen: 'allInterfaces' }],
  ])('the click that gives focus does not turn %s on', async (id, shown, now) => {
    const { el, calls } = await stale(shown, now)
    await focus()
    set(el, id, true)
    await settle()
    expect(calls).toEqual([])
    expect(el.querySelector('[data-wa-error]')?.textContent).toContain('changed in another window')

    const time = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 1500)
    set(el, id, true)
    await settle()
    time.mockRestore()
    expect(calls).toHaveLength(1)
  })

  test('the click that gives focus does not widen what the server listens on', async () => {
    const { el, calls } = await stale(status(), ON)
    await focus()
    const listen = q(el, 'wa-listen') as HTMLSelectElement
    listen.value = 'all'
    listen.dispatchEvent(new Event('change'))
    await settle()
    expect(calls).toEqual([])
    expect(el.querySelector('[data-wa-error]')?.textContent).toContain('changed in another window')
  })

  test.each<[string, Partial<WebAccessConfig>]>([
    ['wa-toggle', { enabled: false }],
    ['wa-admin-toggle', { admin: false }],
    ['wa-iface-192.168.1.5', { listen: { interfaces: ['127.0.0.1'] } }],
  ])('%s can be turned off right after focus', async (id, off) => {
    const listen = { interfaces: ['127.0.0.1', '192.168.1.5'] }
    const { el, calls } = await stale(status(), { ...ON, listen })
    await focus()
    set(el, id, false)
    await settle()
    expect(calls).toEqual([{ enabled: true, listen, port: 7421, admin: true, ...off }])
  })

  test('focus on settings that did not change does not hold a switch back', async () => {
    const { el, calls } = await stale(status(), status())
    await focus()
    set(el, 'wa-toggle', true)
    await settle()
    expect(calls).toHaveLength(1)
  })

  test('of two reads on focus, the later one counts', async () => {
    const { client } = fakeClient(status())
    const el = await mount(client)
    const answers: ((value: WebAccessStatus) => void)[] = []
    client.status = () => new Promise((resolve) => answers.push(resolve))
    window.dispatchEvent(new Event('focus'))
    window.dispatchEvent(new Event('focus'))
    answers[0]?.(status())
    await settle()
    answers[1]?.(ON)
    await settle()
    expect(checked(el, 'wa-toggle')).toBe(true)
  })

  test('listening can be set to this device only right after focus', async () => {
    const { el, calls } = await stale(status(), { ...ON, listen: 'allInterfaces' })
    await focus()
    const listen = q(el, 'wa-listen') as HTMLSelectElement
    listen.value = 'loopback'
    listen.dispatchEvent(new Event('change'))
    await settle()
    expect(calls).toEqual([{ enabled: true, listen: 'loopback', port: 7421, admin: true }])
  })

  test('a slow read on focus does not replace a newer result', async () => {
    const { client } = fakeClient(status())
    const el = await mount(client)
    const read = client.status
    let answer: (value: WebAccessStatus) => void = () => {}
    client.status = () => new Promise((resolve) => (answer = resolve))
    window.dispatchEvent(new Event('focus'))
    client.status = read
    set(el, 'wa-toggle', true)
    await settle()
    answer(status())
    await settle()
    expect(checked(el, 'wa-toggle')).toBe(true)
  })
})
