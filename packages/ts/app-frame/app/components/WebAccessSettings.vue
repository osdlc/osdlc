<script setup lang="ts">
// @experimental
/**
 * The "Web access" settings section, driving a host-supplied
 * {@link WebAccessClient}: each change goes through client.set and the draft is
 * replaced by the returned status. Another window may change the settings while
 * this one is open, so the status is read again when the window gets focus and
 * before each change. If it moved, only turning something off still goes through.
 *
 * The view-only link leads. The full-access link (shown only with
 * `manageSharing`) sits behind a button, since whoever holds it can edit. The
 * form is likewise `manageSharing` only. Admin access (running commands on the
 * host) is a separate switch, off by default. A device gets it by pairing
 * ({@link PairedDevices}). The admin link is a second switch, for a host whose
 * status has `adminLink`, and turning it on takes a confirmation. The link
 * appears under a warning, behind its own reveal button so a screen share or
 * screenshot does not show it.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import QRCode from 'qrcode'
import { useAccess } from '../composables/useAccess'
import PairedDevices from './PairedDevices.vue'
import ShareLinkList from './ShareLinkList.vue'
import type { Grant } from '../utils/access'
import type {
  WebAccessClient,
  WebAccessConfig,
  WebAccessInterface,
  WebAccessListen,
  WebAccessStatus,
} from '../utils/web-access'

const props = defineProps<{ client: WebAccessClient }>()

type ListenMode = 'loopback' | 'all' | 'specific'

const LISTEN_ITEMS = [
  { label: 'This device only', value: 'loopback' },
  { label: 'All interfaces', value: 'all' },
  { label: 'Specific interfaces', value: 'specific' },
]

const status = ref<WebAccessStatus | null>(null)
const interfaces = ref<WebAccessInterface[]>([])
const loading = ref(true)
const loadError = ref<string | null>(null)
// Shown only to managers; a host may refuse the interfaces route to other viewers.
const ifaceError = ref<string | null>(null)
const actionError = ref<string | null>(null)
const busy = ref(false)

const enabled = ref(false)
const admin = ref(false)
const adminLink = ref(false)
// Whether the warning that comes before turning the admin link on is showing.
const confirmLink = ref(false)
const mode = ref<ListenMode>('loopback')
const selected = ref<string[]>([])
const port = ref('')
const copied = ref<string | null>(null)
const qr = ref<Record<string, string>>({})
let qrRun = 0
// Counts the reads on focus and the statuses adopted, so a slow read does not replace a newer one.
let adopted = 0
// When a read on focus last changed the form.
let changedAt = -Infinity
const NOT_APPLIED =
  'The settings were changed in another window, so your change here was not applied. Check them and try again.'

const { can } = useAccess()
const canManage = computed(() => can('manageSharing') && !props.client.readOnly)
const showFull = ref(false)
const showAdmin = ref(false)
// A link must be revealed again after it goes away and comes back.
watch(
  () => status.value?.shareUrls.admin.length,
  (n) => {
    if (!n) showAdmin.value = false
  },
)
watch(
  () => status.value?.shareUrls.full.length,
  (n) => {
    if (!n) showFull.value = false
  },
)

const listen = computed<WebAccessListen>(() => {
  if (mode.value === 'specific') return { interfaces: [...selected.value] }
  return mode.value === 'all' ? 'allInterfaces' : 'loopback'
})
const showWarning = computed(() => !!status.value?.enabled && status.value.listen !== 'loopback')
const needsInterface = computed(() => mode.value === 'specific' && selected.value.length === 0)
// A stored address may be gone from this computer. List it, so it can be unticked.
const choices = computed(() => {
  const gone = selected.value.filter((ip) => !interfaces.value.some((i) => i.ip === ip))
  return [
    ...interfaces.value,
    ...gone.map((ip) => ({
      name: ifaceError.value ? 'Not listed' : 'Not found',
      ip,
      isLoopback: false,
    })),
  ]
})

const statusLine = computed(() => {
  const s = status.value
  if (!s) return ''
  // The error can name files on the host, which a viewer has no use for.
  if (s.error) return canManage.value ? `Error: ${s.error}` : 'Not running: it could not start'
  if (s.running) return `Running on port ${s.port}`
  return s.enabled ? 'Enabled, not running' : 'Off'
})

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** Replace the draft with the backend's truth. */
function adopt(next: WebAccessStatus): void {
  adopted++
  status.value = next
  enabled.value = next.enabled
  admin.value = next.admin
  // While admin access is off a stored `adminLink` has no effect, so it does not count as on.
  adminLink.value = next.admin && next.adminLink === true
  if (!next.admin || next.adminLink !== false) confirmLink.value = false
  port.value = String(next.port)
  if (typeof next.listen === 'object') {
    mode.value = 'specific'
    selected.value = [...next.listen.interfaces]
  } else {
    mode.value = next.listen === 'allInterfaces' ? 'all' : 'loopback'
    selected.value = []
  }
}

/** The settings the person changed here and that are not applied yet. */
function changes(): Partial<WebAccessConfig> {
  const s = status.value
  if (!s) return {}
  const out: Partial<WebAccessConfig> = {}
  if (enabled.value !== s.enabled) out.enabled = enabled.value
  if (admin.value !== s.admin) out.admin = admin.value
  if (s.adminLink !== undefined) {
    // The link goes with admin access. Turning access on sends the link as off even when the host
    // stored it as on, so that it does not come back without its warning.
    const link = adminLink.value && admin.value
    if (link !== (s.admin && s.adminLink) || (out.admin && link !== s.adminLink)) {
      out.adminLink = link
    }
  }
  if (String(port.value) !== String(s.port)) out.port = Number(port.value)
  if (!sameListen(listen.value, s.listen)) out.listen = listen.value
  return out
}

function sameSettings(a: WebAccessStatus, b: WebAccessStatus): boolean {
  return (
    a.enabled === b.enabled &&
    a.admin === b.admin &&
    a.adminLink === b.adminLink &&
    a.port === b.port &&
    sameListen(a.listen, b.listen)
  )
}

function sameListen(a: WebAccessListen, b: WebAccessListen): boolean {
  if (typeof a !== 'object' || typeof b !== 'object') return a === b
  return (
    a.interfaces.length === b.interfaces.length &&
    a.interfaces.every((ip) => b.interfaces.includes(ip))
  )
}

async function load(): Promise<void> {
  loading.value = true
  loadError.value = null
  ifaceError.value = null
  actionError.value = null
  try {
    const listed = props.client.interfaces().then(
      (list) => ({ list, error: null as unknown }),
      (error: unknown) => ({ list: [], error }),
    )
    const [s, { list: ifaces, error }] = await Promise.all([props.client.status(), listed])
    ifaceError.value = error === null ? null : message(error)
    interfaces.value = ifaces
    adopt(s)
  } catch (e) {
    loadError.value = `Could not load web access: ${message(e)}`
  } finally {
    loading.value = false
  }
}

/**
 * Show what another window changed. A draft that is not applied yet stays only while the settings
 * are the ones it was made on: otherwise a switch could read off for something that is on.
 */
async function refresh(): Promise<void> {
  if (!status.value || loading.value || busy.value) return
  const seen = ++adopted
  try {
    const next = await props.client.status()
    if (adopted !== seen || loading.value || busy.value) return
    const drafted = Object.keys(changes()).length > 0
    if (drafted && sameSettings(next, status.value)) {
      status.value = next
      return
    }
    if (!sameSettings(next, status.value)) changedAt = performance.now()
    adopt(next)
    if (drafted) {
      actionError.value = NOT_APPLIED
    }
  } catch {
    /* the next change reads it again */
  }
}

/**
 * The click that gives the window focus can land after `refresh()` changed the form. Meant to turn
 * its switch off, or for another one, it would then turn something on. So for a moment nothing can
 * be turned on, and the server cannot be set to listen on more than this device.
 */
function refused(on: boolean): boolean {
  if (!on || performance.now() - changedAt > 1000) return false
  actionError.value = NOT_APPLIED
  return true
}

/**
 * Run a change and show the status it returns. `action` calls `sending` right before it asks the
 * backend for the change. Returns whether the change went through.
 */
async function run(action: (sending: () => void) => Promise<WebAccessStatus>): Promise<boolean> {
  let sent = false
  busy.value = true
  actionError.value = null
  try {
    adopt(await action(() => (sent = true)))
    return true
  } catch (e) {
    if (!sent) {
      if (status.value) adopt(status.value)
      actionError.value = `Nothing was changed, because the current settings could not be read. What is shown may be old: ${message(e)}`
      return false
    }
    actionError.value = message(e)
    // The draft may now disagree with the backend; show what it holds.
    try {
      adopt(await props.client.status())
    } catch {
      // Nothing says what holds now, so show no switch that could read off for something that is on.
      loadError.value = `The change failed, but may have been applied: ${message(e)}`
      actionError.value = null
    }
    return false
  } finally {
    busy.value = false
  }
}

/** The part of `change` that turns sharing, admin access or the admin link off. */
function offOnly(change: Partial<WebAccessConfig>): Partial<WebAccessConfig> {
  return {
    ...(change.enabled === false && { enabled: false }),
    ...(change.admin === false && { admin: false }),
    ...(change.adminLink === false && { adminLink: false }),
  }
}

/**
 * Send `change` on top of what the backend holds now. When that is not what this window shows,
 * another window changed it, and the person has not seen what the change would apply to: sharing
 * could start on more interfaces, or admin access come back. Only the part that turns something
 * off is sent then, and the new settings are shown.
 *
 * When the backend cannot say what it holds, turning something off turns both off: the settings
 * this window shows may be old, and sending them could turn the other one back on. For the same
 * reason the server is set to listen on this device only.
 */
async function send(change: Partial<WebAccessConfig>): Promise<boolean> {
  const off = offOnly(change)
  const turnsOff = Object.keys(off).length > 0
  let moved = false
  let unread = false
  const done = await run(async (sending) => {
    const shown = status.value
    let now: WebAccessStatus
    try {
      now = await props.client.status()
    } catch (e) {
      if (!turnsOff || !shown) throw e
      unread = true
      sending()
      return props.client.set({
        enabled: false,
        listen: 'loopback',
        port: shown.port,
        admin: false,
      })
    }
    moved = shown !== null && !sameSettings(now, shown)
    if (moved && !turnsOff) return now
    sending()
    const { enabled, listen, port, admin, adminLink } = now
    return props.client.set({
      enabled,
      listen,
      port,
      admin,
      ...(adminLink !== undefined && { adminLink }),
      ...(moved ? off : change),
    })
  })
  if (!done) return false
  if (unread) {
    actionError.value =
      'Sharing and admin access were both turned off, and listening was set to this device only, because the current settings could not be read.'
  }
  const partly = moved && Object.keys(change).length > Object.keys(off).length
  if (partly) {
    actionError.value = `${turnsOff ? 'Turned off. The other changes were' : 'The change was'} not applied: the settings were changed in another window. Check them and try again.`
  }
  return !unread && !partly
}

async function apply(): Promise<void> {
  const n = Number(port.value)
  const portValid = Number.isInteger(n) && n >= 1 && n <= 65535
  const change = changes()
  // Turning something off needs no valid port or interface list,
  // so an invalid draft must not block it: send that alone.
  // The rest of the draft is dropped, so say so.
  if ((!portValid || needsInterface.value) && Object.keys(offOnly(change)).length > 0) {
    const reason = portValid
      ? 'choose at least one interface.'
      : 'port must be a whole number from 1 to 65535.'
    if (await send(offOnly(change))) {
      actionError.value = `Turned off. The other changes were not applied: ${reason}`
    }
    return
  }
  if (!portValid) {
    actionError.value = 'Port must be a whole number from 1 to 65535.'
    return
  }
  if (needsInterface.value) {
    // Nothing is sent, so the server keeps listening on the previous setting.
    return
  }
  await send(change)
}

function setEnabled(value: boolean): void {
  if (refused(value)) return
  enabled.value = value
  void apply()
}

function setAdmin(value: boolean): void {
  if (refused(value)) return
  admin.value = value
  void apply()
}

/** Turning the admin link on only asks; {@link turnLinkOn} does it. */
function setAdminLink(value: boolean): void {
  if (refused(value)) return
  confirmLink.value = value
  if (value) return
  adminLink.value = false
  void apply()
}

function turnLinkOn(): void {
  if (refused(true)) return
  confirmLink.value = false
  adminLink.value = true
  void apply()
}

function setMode(value: unknown): void {
  if (refused(value !== 'loopback')) return
  mode.value = value as ListenMode
  void apply()
}

function toggleInterface(ip: string, on: boolean): void {
  if (refused(on)) return
  selected.value = on ? [...selected.value, ip] : selected.value.filter((x) => x !== ip)
  void apply()
}

async function copy(url: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(url)
    copied.value = url
    setTimeout(() => {
      if (copied.value === url) copied.value = null
    }, 1500)
  } catch (e) {
    actionError.value = `Could not copy: ${message(e)}`
  }
}

function rotate(grant: Grant): void {
  void run((sending) => {
    sending()
    return props.client.rotateToken(grant)
  })
}

watch(
  () => {
    const u = status.value?.shareUrls
    return [...(u?.read ?? []), ...(u?.full ?? []), ...(u?.admin ?? [])]
  },
  async (urls) => {
    const run = ++qrRun
    const next: Record<string, string> = {}
    for (const url of urls) {
      try {
        next[url] = await QRCode.toString(url, { type: 'svg', margin: 1 })
      } catch {
        // A URL too long for a QR code simply shows no code.
      }
    }
    if (run === qrRun) qr.value = next
  },
  { immediate: true },
)

onMounted(() => {
  void load()
  window.addEventListener('focus', refresh)
})
onBeforeUnmount(() => window.removeEventListener('focus', refresh))
</script>

<template>
  <DsSurfaceSection
    title="Web access"
    description="Open this app from a browser on another device."
    layout="divided"
    data-web-access-settings
  >
    <p v-if="loading" class="px-4 py-3 text-xs text-(--ds-text-secondary)">Loading web access…</p>
    <div v-else-if="loadError" class="px-4 py-3 text-xs">
      <p class="text-(--ds-status-error-ink)" data-wa-load-error>
        {{ loadError }}
      </p>
      <DsButton size="xs" class="mt-1" data-testid="wa-retry" @click="load">Try again</DsButton>
    </div>
    <template v-else>
      <template v-if="canManage">
        <DsSettingRow
          label="Share over the network"
          description="Serve this app over HTTP so a browser can open it."
        >
          <USwitch
            :model-value="enabled"
            :disabled="busy"
            data-testid="wa-toggle"
            @update:model-value="setEnabled"
          />
        </DsSettingRow>

        <DsSettingRow label="Listen on" description="Which network interfaces accept connections.">
          <DsSelect
            :model-value="mode"
            :items="LISTEN_ITEMS"
            size="sm"
            class="w-48"
            :disabled="busy"
            data-testid="wa-listen"
            @update:model-value="setMode"
          />
        </DsSettingRow>

        <div v-if="mode === 'specific'" class="px-4 py-3" data-testid="wa-interfaces">
          <p v-if="ifaceError" class="text-xs text-(--ds-status-error-ink)" data-wa-iface-error>
            Could not list the network interfaces: {{ ifaceError }}
          </p>
          <p v-else-if="interfaces.length === 0" class="text-xs text-(--ds-text-secondary)">
            No network interfaces found.
          </p>
          <label
            v-for="iface in choices"
            :key="iface.ip"
            class="flex items-center gap-2 py-1 text-xs text-(--ds-text-primary)"
          >
            <UCheckbox
              :model-value="selected.includes(iface.ip)"
              :disabled="busy"
              :data-testid="`wa-iface-${iface.ip}`"
              @update:model-value="(on) => toggleInterface(iface.ip, on === true)"
            />
            <span>{{ iface.name }}</span>
            <code class="text-(--ds-text-secondary)">{{ iface.ip }}</code>
            <span v-if="iface.isLoopback" class="text-(--ds-text-muted)">(loopback)</span>
          </label>
          <p
            v-if="needsInterface"
            class="pt-1 text-xs text-(--ds-status-warning-ink)"
            data-wa-needs-iface
          >
            Not applied: choose at least one interface.
            <template v-if="status?.running">
              The server is still listening on the previous setting.
            </template>
          </p>
        </div>

        <DsSettingRow label="Port" description="The TCP port the server listens on.">
          <DsInput
            v-model="port"
            type="number"
            size="sm"
            class="w-28"
            :disabled="busy"
            data-testid="wa-port"
            @change="apply"
          />
        </DsSettingRow>

        <DsSettingRow
          label="Admin access from other devices"
          :description="
            status?.adminLink === undefined
              ? 'Let a link run commands on this computer. Off unless you need it.'
              : 'Let a device you choose run commands on this computer. Off unless you need it.'
          "
        >
          <USwitch
            :model-value="admin"
            :disabled="busy"
            data-testid="wa-admin-toggle"
            @update:model-value="setAdmin"
          />
        </DsSettingRow>

        <template v-if="admin && status?.adminLink !== undefined">
          <DsSettingRow
            label="Admin link"
            description="One link that always gives admin access. Pairing a device is safer."
          >
            <USwitch
              :model-value="adminLink || confirmLink"
              :disabled="busy"
              data-testid="wa-admin-link-toggle"
              @update:model-value="setAdminLink"
            />
          </DsSettingRow>
          <div
            v-if="confirmLink"
            class="px-4 py-3 text-xs text-(--ds-status-warning-ink)"
            role="alert"
            data-testid="wa-admin-link-confirm"
          >
            <p>
              Anyone who sees this link can run any command on this computer as you. A link can leak
              through a chat, the browser history or a photo. It works until you regenerate it or
              turn it off, and you cannot cut off one device alone.
            </p>
            <div class="flex gap-2 pt-2">
              <DsButton
                size="xs"
                :disabled="busy"
                data-testid="wa-admin-link-on"
                @click="turnLinkOn"
              >
                Turn on the admin link
              </DsButton>
              <DsButton size="xs" data-testid="wa-admin-link-cancel" @click="confirmLink = false">
                Keep it off
              </DsButton>
            </div>
          </div>
        </template>

        <div
          v-if="showWarning"
          class="px-4 py-3 text-xs text-(--ds-status-warning-ink)"
          role="alert"
          data-testid="wa-http-warning"
        >
          Traffic is plain HTTP: anyone on the network who can see it can read the access token in
          the share URL. Only share on networks you trust.
        </div>
      </template>

      <div class="px-4 py-3 text-xs" data-testid="wa-status">
        <span
          :class="status?.error ? 'text-(--ds-status-error-ink)' : 'text-(--ds-text-secondary)'"
        >
          {{ statusLine }}
        </span>
      </div>

      <PairedDevices
        v-if="canManage && status && client.pairing"
        :pairing="client.pairing"
        :running="status.running"
        :admin="status.admin"
      />

      <div v-if="status && status.shareUrls.read.length > 0" data-wa-links="read">
        <div class="px-4 pt-3 text-xs font-medium text-(--ds-text-primary)">View-only link</div>
        <ShareLinkList
          group="read"
          :urls="status.shareUrls.read"
          :qr="qr"
          :copied="copied"
          @copy="copy"
        />
        <DsSettingRow
          v-if="canManage"
          label="Regenerate view-only link"
          description="Signs out every browser using the old link."
        >
          <DsButton size="sm" :disabled="busy" data-testid="wa-rotate-read" @click="rotate('read')">
            Regenerate
          </DsButton>
        </DsSettingRow>
      </div>

      <div v-if="canManage && status && status.shareUrls.full.length > 0" data-wa-links="full">
        <div class="px-4 py-3">
          <DsButton size="xs" data-testid="wa-show-full" @click="showFull = !showFull">
            {{ showFull ? 'Hide full-access link' : 'Show full-access link' }}
          </DsButton>
        </div>
        <template v-if="showFull">
          <p class="px-4 text-xs text-(--ds-status-warning-ink)" data-testid="wa-full-warning">
            Whoever has this link can edit everything. Share it with care.
          </p>
          <ShareLinkList
            group="full"
            :urls="status.shareUrls.full"
            :qr="qr"
            :copied="copied"
            @copy="copy"
          />
          <DsSettingRow
            label="Regenerate full-access link"
            description="Signs out every browser using the old link."
          >
            <DsButton
              size="sm"
              :disabled="busy"
              data-testid="wa-rotate-full"
              @click="rotate('full')"
            >
              Regenerate
            </DsButton>
          </DsSettingRow>
        </template>
      </div>

      <div v-if="canManage && status?.admin && status.adminLink !== false" data-wa-links="admin">
        <p
          class="px-4 py-3 text-xs text-(--ds-status-warning-ink)"
          role="alert"
          data-testid="wa-admin-warning"
        >
          Anyone with this link can run any command on this computer as you. Web access is not
          encrypted, so use it only on a network you trust.
        </p>
        <div v-if="status.shareUrls.admin.length > 0" class="px-4 pb-3">
          <DsButton size="xs" data-testid="wa-show-admin" @click="showAdmin = !showAdmin">
            {{ showAdmin ? 'Hide admin link' : 'Show admin link' }}
          </DsButton>
        </div>
        <template v-if="showAdmin && status.shareUrls.admin.length > 0">
          <ShareLinkList
            group="admin"
            :urls="status.shareUrls.admin"
            :qr="qr"
            :copied="copied"
            @copy="copy"
          />
          <DsSettingRow
            label="Regenerate admin link"
            description="Signs out every browser using the old link."
          >
            <DsButton
              size="sm"
              :disabled="busy"
              data-testid="wa-rotate-admin"
              @click="rotate('admin')"
            >
              Regenerate
            </DsButton>
          </DsSettingRow>
        </template>
      </div>

      <p v-if="!canManage" class="px-4 py-2 text-xs text-(--ds-text-secondary)" data-wa-readonly>
        These settings can only be changed from the desktop app.
      </p>
      <p v-if="actionError" class="px-4 py-2 text-xs text-(--ds-status-error-ink)" data-wa-error>
        {{ actionError }}
      </p>
    </template>
  </DsSurfaceSection>
</template>
