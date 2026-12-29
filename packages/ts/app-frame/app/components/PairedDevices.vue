<script setup lang="ts">
// @experimental
/**
 * The part of the "Web access" section that pairs devices: it opens a one-time
 * code to type on the other device, and lists the paired devices, each with a
 * Revoke button. `WebAccessSettings` shows it to managers only.
 *
 * The code is cancelled when this goes away. A code that is still open when this
 * appears, such as after a reload, is shown again.
 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import QRCode from 'qrcode'
import ShareLinkList from './ShareLinkList.vue'
import type { Grant } from '../utils/access'
import type { WebAccessDevice, WebAccessPairing, WebAccessPairingCode } from '../utils/web-access'

const props = defineProps<{
  pairing: WebAccessPairing
  /** Whether the server runs: without it no device can reach the pairing page. */
  running: boolean
  /** Whether a device may be paired with the admin grant. */
  admin: boolean
}>()

const GRANTS: Record<Grant, { label: string; note: string }> = {
  read: { label: 'View only', note: 'The device can look but not change anything.' },
  full: { label: 'Full access', note: 'The device can edit everything.' },
  admin: {
    label: 'Admin',
    note: 'The device can run any command on this computer as you.',
  },
}
/** How often an open code is read back, to notice that it was used. */
const POLL_MS = 2000

const grant = ref<Grant>('full')
const items = computed(() =>
  (['read', 'full', 'admin'] as const)
    .filter((g) => g !== 'admin' || props.admin)
    .map((g) => ({ label: GRANTS[g].label, value: g })),
)

const devices = ref<WebAccessDevice[]>([])
const code = shallowRef<WebAccessPairingCode | null>(null)
const qr = ref<Record<string, string>>({})
const copied = ref<string | null>(null)
const now = ref(Date.now())
const busy = ref(false)
const notice = ref<string | null>(null)
const error = ref<string | null>(null)
const listError = ref<string | null>(null)
let timer: ReturnType<typeof setInterval> | undefined
let lastPoll = 0
let polling = false
let gone = false
let listRun = 0
/** The devices from before the code opened, by id; `null` when they could not be read. */
let known: Set<string> | null = null

const left = computed(() =>
  code.value ? Math.max(0, code.value.expiresAt - Math.floor(now.value / 1000)) : 0,
)
const leftText = computed(
  () => `${Math.floor(left.value / 60)}:${String(left.value % 60).padStart(2, '0')}`,
)

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function nameOf(device: WebAccessDevice): string {
  return device.name || 'Unnamed device'
}

function day(seconds: number): string {
  return new Date(seconds * 1000).toLocaleDateString(undefined, { dateStyle: 'medium' })
}

function seen(device: WebAccessDevice): string {
  return device.lastSeen === null ? 'not used yet' : `last used ${day(device.lastSeen)}`
}

/** Read the devices. Returns them, or `null` when they cannot be read. */
async function list(): Promise<WebAccessDevice[] | null> {
  const run = ++listRun
  try {
    const next = await props.pairing.devices()
    if (run === listRun) {
      devices.value = next
      listError.value = null
    }
    return next
  } catch (e) {
    if (run === listRun) listError.value = `Could not list the paired devices: ${message(e)}`
    return null
  }
}

/** Stop showing the code. */
function drop(): void {
  clearInterval(timer)
  timer = undefined
  code.value = null
  qr.value = {}
}

async function show(next: WebAccessPairingCode, before: WebAccessDevice[] | null): Promise<void> {
  drop()
  known = before && new Set(before.map((d) => d.id))
  code.value = next
  now.value = lastPoll = Date.now()
  timer = setInterval(tick, 1000)
  const codes: Record<string, string> = {}
  for (const url of next.urls) {
    try {
      codes[url] = await QRCode.toString(url, { type: 'svg', margin: 1 })
    } catch {
      // A URL too long for a QR code simply shows no code.
    }
  }
  if (code.value === next) qr.value = codes
}

/** Show a code that was left open, so that none works unseen. */
async function resume(): Promise<void> {
  const before = await list()
  try {
    const left = await props.pairing.current()
    if (left && !gone && !busy.value && !code.value) await show(left, before)
  } catch {
    // The list, read from the same host, says what is wrong.
  }
}

/** Cancel the code `mine`, but not one that another window opened since. */
async function closeCode(mine: string): Promise<void> {
  let current: WebAccessPairingCode | null | undefined
  try {
    current = await props.pairing.current()
  } catch {
    // Unknown, so cancel whatever is open.
  }
  if (current === undefined || current?.code === mine) await props.pairing.close()
}

async function open(): Promise<void> {
  busy.value = true
  notice.value = error.value = null
  try {
    const before = await list()
    if (gone) return
    const next = await props.pairing.open(grant.value)
    if (gone) {
      void closeCode(next.code).catch(() => {})
      return
    }
    await show(next, before)
  } catch (e) {
    error.value = `Could not make a pairing code: ${message(e)}`
  } finally {
    busy.value = false
  }
}

async function cancel(): Promise<void> {
  const mine = code.value?.code
  drop()
  if (!mine) return
  try {
    await closeCode(mine)
  } catch (e) {
    error.value = `The code may still work until it runs out: ${message(e)}`
  }
}

function tick(): void {
  now.value = Date.now()
  if (left.value === 0 || now.value - lastPoll >= POLL_MS) void poll()
}

/** Ask whether the code still works. When it does not, say what became of it. */
async function poll(): Promise<void> {
  const shown = code.value
  if (!shown || polling) return
  polling = true
  lastPoll = Date.now()
  try {
    const current = await props.pairing.current()
    if (code.value !== shown) return
    const expired = shown.expiresAt * 1000 <= Date.now()
    if (current?.code === shown.code) {
      if (!expired) return
      // The host's timer can stand still while the computer sleeps, so end the code here.
      await props.pairing.close()
    }
    const after = await list()
    if (code.value !== shown) return
    const before = known
    const paired = before && after?.find((d) => !before.has(d.id))
    drop()
    if (paired) {
      notice.value = `Paired ${nameOf(paired)}.`
    } else if (!before || !after) {
      notice.value = 'The code no longer works. Check the paired devices to see if it was used.'
    } else if (expired) {
      notice.value = 'The code ran out. Make a new one to pair a device.'
    } else {
      notice.value =
        'The code no longer works: it was mistyped too often, sharing changed, or another window made or cancelled a code.'
    }
  } catch {
    // Read again at the next tick.
  } finally {
    polling = false
  }
}

async function revoke(device: WebAccessDevice): Promise<void> {
  busy.value = true
  notice.value = error.value = null
  try {
    await props.pairing.revoke(device.id)
    notice.value = `Revoked ${nameOf(device)}. It is signed out.`
  } catch (e) {
    error.value = `Could not revoke ${nameOf(device)}: ${message(e)}`
  } finally {
    busy.value = false
  }
  await list()
}

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    copied.value = text
    setTimeout(() => {
      if (copied.value === text) copied.value = null
    }, 1500)
  } catch (e) {
    error.value = `Could not copy: ${message(e)}`
  }
}

// Stopping the server cancels the code. Turning admin off cancels an admin one
// and forgets the admin devices.
watch(
  () => [props.running, props.admin],
  () => {
    if (!props.admin && grant.value === 'admin') grant.value = 'full'
    void poll()
    void list()
  },
)

/** The window closes or reloads: there is only time to send one call. */
function leave(): void {
  if (code.value) void props.pairing.close().catch(() => {})
}

onMounted(() => {
  void resume()
  window.addEventListener('pagehide', leave)
  window.addEventListener('focus', list)
})
onBeforeUnmount(() => {
  gone = true
  window.removeEventListener('focus', list)
  window.removeEventListener('pagehide', leave)
  if (code.value) void closeCode(code.value.code).catch(() => {})
  drop()
})
</script>

<template>
  <div data-wa-pairing>
    <DsSettingRow
      label="Pair a device"
      description="The device stays signed in until you revoke it. You type a one-time code on it once."
    >
      <div class="flex items-center gap-2">
        <DsSelect
          v-model="grant"
          :items="items"
          size="sm"
          class="w-32"
          :disabled="busy || code !== null"
          data-testid="wa-pair-grant"
        />
        <DsButton
          size="sm"
          :disabled="busy || !running || code !== null"
          data-testid="wa-pair"
          @click="open"
        >
          Pair
        </DsButton>
      </div>
    </DsSettingRow>
    <p v-if="!running" class="px-4 pb-3 text-xs text-(--ds-text-secondary)">
      Turn sharing on to pair a device.
    </p>

    <div v-if="code" class="px-4 pb-3 text-xs" data-testid="wa-pair-code">
      <p class="text-(--ds-text-primary)">
        On the other device, open this address and type the code. {{ GRANTS[code.grant].note }}
      </p>
      <p class="py-2">
        <span
          class="font-mono text-2xl font-semibold tracking-widest text-(--ds-text-primary)"
          data-wa-code
        >
          {{ code.code }}
        </span>
        <span class="pl-3 text-(--ds-text-secondary)" data-wa-code-left>
          Works once, for {{ leftText }}
        </span>
      </p>
      <DsButton size="xs" data-testid="wa-pair-cancel" @click="cancel">Cancel</DsButton>
    </div>
    <ShareLinkList
      v-if="code"
      group="pair"
      :urls="code.urls"
      :qr="qr"
      :copied="copied"
      @copy="copy"
    />

    <p
      v-if="notice"
      class="px-4 pb-3 text-xs text-(--ds-text-secondary)"
      role="status"
      data-wa-pair-notice
    >
      {{ notice }}
    </p>
    <p v-if="error" class="px-4 pb-3 text-xs text-(--ds-status-error-ink)" data-wa-pair-error>
      {{ error }}
    </p>

    <p v-if="listError" class="px-4 pb-3 text-xs text-(--ds-status-error-ink)" data-wa-list-error>
      {{ listError }}
    </p>
    <template v-if="devices.length > 0">
      <div class="px-4 pt-3 text-xs font-medium text-(--ds-text-primary)">Paired devices</div>
      <!-- The device chose its name, so it is only ever shown as text. -->
      <div
        v-for="device in devices"
        :key="device.id"
        class="flex items-center gap-3 px-4 py-2 text-xs"
        data-wa-device
      >
        <div class="min-w-0 flex-1">
          <div class="truncate text-(--ds-text-primary)">{{ nameOf(device) }}</div>
          <div class="text-(--ds-text-secondary)">
            {{ GRANTS[device.grant].label }}, paired {{ day(device.pairedAt) }}, {{ seen(device) }}
          </div>
        </div>
        <DsButton
          size="xs"
          :disabled="busy"
          :aria-label="`Revoke ${nameOf(device)}`"
          :data-testid="`wa-revoke-${device.id}`"
          @click="revoke(device)"
        >
          Revoke
        </DsButton>
      </div>
    </template>
  </div>
</template>
