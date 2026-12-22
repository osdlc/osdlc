<script setup lang="ts">
// @experimental
/**
 * The "Web access" settings section, driving a host-supplied
 * {@link WebAccessClient}: each change goes through client.set and the draft is
 * replaced by the returned status.
 *
 * The view-only link leads. The full-access link (shown only with
 * `manageSharing`) sits behind a button, since whoever holds it can edit. The
 * form is likewise `manageSharing` only. Admin access (a link that lets its
 * holder run commands on the host) is a separate switch, off by default; only
 * while it is on does the admin link appear, under a warning, behind its own
 * reveal button so a screen share or screenshot does not show it.
 */
import { computed, onMounted, ref, watch } from 'vue'
import QRCode from 'qrcode'
import { useAccess } from '../composables/useAccess'
import ShareLinkList from './ShareLinkList.vue'
import type { Grant } from '../utils/access'
import type {
  WebAccessClient,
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
const actionError = ref<string | null>(null)
const busy = ref(false)

const enabled = ref(false)
const admin = ref(false)
const mode = ref<ListenMode>('loopback')
const selected = ref<string[]>([])
const port = ref('')
const copied = ref<string | null>(null)
const qr = ref<Record<string, string>>({})
let qrRun = 0

const { can, ready } = useAccess()
const canManage = computed(() => can('manageSharing'))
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

const statusLine = computed(() => {
  const s = status.value
  if (!s) return ''
  if (s.error) return `Error: ${s.error}`
  if (s.running) return `Running on port ${s.port}`
  return s.enabled ? 'Enabled, not running' : 'Off'
})

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** Replace the draft with the backend's truth. */
function adopt(next: WebAccessStatus): void {
  status.value = next
  enabled.value = next.enabled
  admin.value = next.admin
  port.value = String(next.port)
  if (typeof next.listen === 'object') {
    mode.value = 'specific'
    selected.value = [...next.listen.interfaces]
  } else {
    mode.value = next.listen === 'allInterfaces' ? 'all' : 'loopback'
    selected.value = []
  }
}

/** Resolves once the viewer's access is known, so a refused call is judged against it. */
function accessReady(): Promise<void> {
  if (ready.value) return Promise.resolve()
  return new Promise((resolve) => {
    const stop = watch(ready, (known) => {
      if (!known) return
      stop()
      resolve()
    })
  })
}

async function load(): Promise<void> {
  loading.value = true
  loadError.value = null
  try {
    // Only managers show the interface list; a host may refuse the route to others.
    // Decide once both have settled: the viewer's access can still be loading when the call fails.
    const listed = props.client.interfaces().then(
      (list) => ({ list, error: null as unknown }),
      (error: unknown) => ({ list: [], error }),
    )
    const [s, { list: ifaces, error }] = await Promise.all([props.client.status(), listed])
    if (error !== null) {
      await accessReady()
      if (canManage.value) throw error
    }
    interfaces.value = ifaces
    adopt(s)
  } catch (e) {
    loadError.value = message(e)
  } finally {
    loading.value = false
  }
}

async function run(action: () => Promise<WebAccessStatus>): Promise<void> {
  busy.value = true
  actionError.value = null
  try {
    adopt(await action())
  } catch (e) {
    actionError.value = message(e)
    // The draft may now disagree with the backend; show what it holds.
    try {
      adopt(await props.client.status())
    } catch {
      /* keep the action error */
    }
  } finally {
    busy.value = false
  }
}

async function apply(): Promise<void> {
  const n = Number(port.value)
  const portValid = Number.isInteger(n) && n >= 1 && n <= 65535
  const draftValid = portValid && !needsInterface.value
  const s = status.value
  // Turning sharing or admin access off needs no valid port or interface list,
  // so an invalid draft must not block it: send it with the backend's own.
  // The rest of the draft is dropped, so say so.
  if (!draftValid && s && ((s.enabled && !enabled.value) || (s.admin && !admin.value))) {
    const reason = portValid
      ? 'choose at least one interface.'
      : 'port must be a whole number from 1 to 65535.'
    await run(() =>
      props.client.set({
        enabled: s.enabled && enabled.value,
        listen: s.listen,
        port: s.port,
        admin: s.admin && admin.value,
      }),
    )
    if (actionError.value === null) {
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
  await run(() =>
    props.client.set({ enabled: enabled.value, listen: listen.value, port: n, admin: admin.value }),
  )
}

function setEnabled(value: boolean): void {
  enabled.value = value
  void apply()
}

function setAdmin(value: boolean): void {
  admin.value = value
  void apply()
}

function setMode(value: unknown): void {
  mode.value = value as ListenMode
  void apply()
}

function toggleInterface(ip: string, on: boolean): void {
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
  void run(() => props.client.rotateToken(grant))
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

onMounted(load)
</script>

<template>
  <DsSurfaceSection
    title="Web access"
    description="Open this app from a browser on another device."
    layout="divided"
    data-web-access-settings
  >
    <p v-if="loading" class="px-4 py-3 text-xs text-(--ds-text-secondary)">Loading web access…</p>
    <p
      v-else-if="loadError"
      class="px-4 py-3 text-xs text-(--ds-status-error-ink)"
      data-wa-load-error
    >
      Could not load web access: {{ loadError }}
    </p>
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
          <p v-if="interfaces.length === 0" class="text-xs text-(--ds-text-secondary)">
            No network interfaces found.
          </p>
          <label
            v-for="iface in interfaces"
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
          description="Let a link run commands on this Mac. Off unless you need it."
        >
          <USwitch
            :model-value="admin"
            :disabled="busy"
            data-testid="wa-admin-toggle"
            @update:model-value="setAdmin"
          />
        </DsSettingRow>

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

      <div v-if="canManage && status && status.admin" data-wa-links="admin">
        <p
          class="px-4 py-3 text-xs text-(--ds-status-warning-ink)"
          role="alert"
          data-testid="wa-admin-warning"
        >
          Anyone with this link can run any command on this Mac as you. Web access is not encrypted,
          so use it only on a network you trust.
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
