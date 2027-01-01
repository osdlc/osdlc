// A long press opens the context menu a right-click does. In a plugin, so its
// window listeners come before those of any component: the menu closes on a
// `mousedown` outside it, and must not see the one the lifting finger makes.
import { installLongPress } from '../utils/longPress'

export default defineNuxtPlugin(() => {
  installLongPress()
})
