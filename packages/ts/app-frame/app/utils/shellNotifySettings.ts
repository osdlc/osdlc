// The OS-notification preference, in the `shell` settings namespace.
// `useNotifications.ts`'s `resolveNotifyGate` reads the `notify.os` key live.
// The frame's Notifications section and a product's own Notifications page
// both render it from this one declaration.
import { z } from 'zod'

/**
 * @experimental
 */
export const shellNotifySchema = z.object({
  'notify.os': z
    .boolean()
    .default(true)
    .describe('Also show notifications from your operating system, not only inside the app.'),
})

/**
 * @experimental
 */
export const shellNotifyLabels = { 'notify.os': 'Desktop notifications' } as const

/**
 * Native notifications exist only in the desktop app.
 *
 * @experimental
 */
export const shellNotifyRequires = { 'notify.os': ['osNotifications'] } as const
