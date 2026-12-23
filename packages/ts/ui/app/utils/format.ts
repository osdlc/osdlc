/**
 * Shared display-format helpers. Layer utils are auto-imported into every
 * app that extends this layer, so these names are unprefixed — this is the
 * one place they're defined.
 *
 * Two distinct byte-formatting conventions are kept as separate exports on
 * purpose: `fmtBytes` uses binary-prefixed units (KiB/MiB/GiB/TiB — the media
 * family's convention); `formatBytes` uses plain B/KB/MB/GB/TB labels (the
 * backup/sites family's convention). Collapsing them into one function would
 * silently change displayed text in whichever experience lost its
 * convention.
 *
 * @experimental
 */

// ─── Media family: binary-prefixed units ──────────────────────────────

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ['KiB', 'MiB', 'GiB', 'TiB']
  let v = n / 1024
  let u = 0
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024
    u++
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[u]}`
}

/** Stat-tile values: grouped below 10,000, compact (12.9K) from there. */
export function fmtCount(n: number): string {
  return n < 10_000
    ? n.toLocaleString('en-US')
    : new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n)
}

export function fmtWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

export function fmtDims(w?: number, h?: number): string {
  return w && h ? `${w}×${h}` : ''
}

// ─── Backup/sites family: plain unit labels ────────────────────────────

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return '—'
  if (bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  // Floored at 0: a fraction of a byte (an average, say) has a negative logarithm.
  const power = Math.floor(Math.log(Math.abs(bytes)) / Math.log(1024))
  const i = Math.min(Math.max(power, 0), units.length - 1)
  const value = bytes / 1024 ** i
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[i]}`
}

export function formatDelta(delta: number | null): string {
  if (delta === null) return 'initial'
  if (delta === 0) return '±0 B'
  return `${delta > 0 ? '+' : '−'}${formatBytes(Math.abs(delta))}`
}

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

export function formatDateTime(iso: string): string {
  return `${formatDate(iso)} at ${formatTime(iso)}`
}

/** "Today" / "Yesterday" / formatted date — macOS-style day group labels. */
export function dayLabel(iso: string): string {
  const date = new Date(iso)
  const today = new Date()
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const diffDays = Math.round((startOf(today) - startOf(date)) / 86_400_000)
  if (diffDays === 0) return 'Today'
  if (diffDays === 1) return 'Yesterday'
  return formatDate(iso)
}

/**
 * Elapsed time since an ISO stamp: 'just now', '4 min ago', '2 hr ago',
 * 'yesterday', 'N days ago'. Malformed input passes through untouched
 * rather than emitting 'NaN days ago'.
 * `now` (epoch ms) is for callers that measure against a fixed clock.
 */
export function timeAgo(iso: string, now: number = Date.now()): string {
  const stamp = new Date(iso).getTime()
  if (Number.isNaN(stamp)) return iso
  const seconds = Math.max(0, (now - stamp) / 1000)
  if (seconds < 60) return 'just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} hr ago`
  const days = Math.floor(hours / 24)
  return days === 1 ? 'yesterday' : `${days} days ago`
}

// ─── Connector/scheduler family: daemon stamp/uptime ───────────────────

/** ISO stamp → local time (today) or local date+time. */
export function stamp(value: string | null | undefined): string {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return value
  const today = new Date().toDateString() === d.toDateString()
  return today ? d.toLocaleTimeString() : d.toLocaleString()
}

/** Human uptime since an ISO start stamp: '2d 3h', '4h 12m', '9m 30s', '42s'. */
export function uptime(startedAt: string): string {
  const start = Date.parse(startedAt)
  if (Number.isNaN(start)) return startedAt
  let s = Math.max(0, Math.floor((Date.now() - start) / 1000))
  const d = Math.floor(s / 86400)
  s %= 86400
  const h = Math.floor(s / 3600)
  s %= 3600
  const m = Math.floor(s / 60)
  s %= 60
  if (d) return `${d}d ${h}h`
  if (h) return `${h}h ${m}m`
  if (m) return `${m}m ${s}s`
  return `${s}s`
}
