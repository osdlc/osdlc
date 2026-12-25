<script setup lang="ts">
/**
 * The terminal's settings section: font, cursor, scrollback, renderer, default
 * profile, `macOptionIsMeta`, the keyboard policy, link activation, what an
 * exited shell's pane does and what closing a detached window does. Stored per device (see `core/settings.ts`).
 */
import { onBeforeUnmount, ref, shallowRef } from 'vue'
import type {
  CloseOnExit,
  DetachedClose,
  LinkActivation,
  TerminalSettings,
} from '@osdlc/terminal-vue/core'
import { useTerminalRuntime } from '@osdlc/terminal-vue/module'

const { controller } = useTerminalRuntime()
const settings = shallowRef(controller.settings.get())
const stop = controller.settings.subscribe((s) => (settings.value = s))
onBeforeUnmount(stop)

const skipText = ref(settings.value.commandsToSkipShell.join('\n'))
const set = (patch: Partial<TerminalSettings>) => controller.settings.set(patch)
/** Store a number field; an emptied or unparseable one shows the stored value again. */
function setNum(key: 'fontSize' | 'scrollback', e: Event) {
  const input = e.target as HTMLInputElement
  const value = input.valueAsNumber
  if (Number.isNaN(value)) input.value = String(settings.value[key])
  else set({ [key]: value })
}
const checked = (e: Event) => (e.target as HTMLInputElement).checked
</script>

<template>
  <form class="terminal-settings" data-testid="terminal-settings" @submit.prevent>
    <label>
      Font family
      <input
        type="text"
        :value="settings.fontFamily"
        placeholder="monospace"
        @change="set({ fontFamily: ($event.target as HTMLInputElement).value })"
      />
    </label>
    <label>
      Font size
      <input
        type="number"
        min="8"
        max="32"
        :value="settings.fontSize"
        @change="setNum('fontSize', $event)"
      />
    </label>
    <label>
      Scrollback (lines)
      <input
        type="number"
        min="0"
        max="100000"
        :value="settings.scrollback"
        @change="setNum('scrollback', $event)"
      />
    </label>
    <label class="row">
      <input
        type="checkbox"
        :checked="settings.cursorBlink"
        @change="set({ cursorBlink: checked($event) })"
      />
      Blinking cursor
    </label>
    <label class="row">
      <input type="checkbox" :checked="settings.gpu" @change="set({ gpu: checked($event) })" />
      GPU renderer (WebGL)
    </label>
    <label>
      Default profile
      <input
        type="text"
        :value="settings.defaultProfile"
        placeholder="the host's default"
        @change="set({ defaultProfile: ($event.target as HTMLInputElement).value })"
      />
    </label>
    <label class="row">
      <input
        type="checkbox"
        :checked="settings.macOptionIsMeta"
        @change="set({ macOptionIsMeta: checked($event) })"
      />
      Option is Meta (macOS)
    </label>
    <label class="row">
      <input
        type="checkbox"
        :checked="settings.sendKeybindingsToShell"
        @change="set({ sendKeybindingsToShell: checked($event) })"
      />
      Send keybindings to the shell (only the command palette stays with the app)
    </label>
    <label>
      Commands that skip the shell (one id per line,
      <code>-id</code>
      removes a default,
      <code>*</code>
      matches a prefix)
      <textarea
        rows="3"
        :value="skipText"
        @input="skipText = ($event.target as HTMLTextAreaElement).value"
        @change="
          set({
            commandsToSkipShell: skipText
              .split('\n')
              .map((l) => l.trim())
              .filter(Boolean),
          })
        "
      />
    </label>
    <label>
      Link activation
      <select
        :value="settings.linkActivation"
        @change="
          set({ linkActivation: ($event.target as HTMLSelectElement).value as LinkActivation })
        "
      >
        <option value="modClick">Cmd/Ctrl-click</option>
        <option value="click">Click</option>
      </select>
    </label>
    <label>
      When a shell exits
      <select
        :value="settings.closeOnExit"
        data-testid="terminal-close-on-exit"
        @change="set({ closeOnExit: ($event.target as HTMLSelectElement).value as CloseOnExit })"
      >
        <option value="onCleanExit">Close its pane, unless it failed</option>
        <option value="always">Always close its pane</option>
        <option value="never">Keep its pane open</option>
      </select>
    </label>
    <label>
      Closing a detached window
      <select
        :value="settings.detachedClose"
        @change="
          set({ detachedClose: ($event.target as HTMLSelectElement).value as DetachedClose })
        "
      >
        <option value="redock">Return to the panel</option>
        <option value="background">Keep running in the background</option>
        <option value="kill">Kill the session</option>
      </select>
    </label>
  </form>
</template>

<style scoped>
.terminal-settings {
  display: grid;
  gap: 12px;
  max-width: 520px;
  font-size: 13px;
}
.terminal-settings label {
  display: grid;
  gap: 4px;
  color: var(--ds-text-secondary, inherit);
}
.terminal-settings label.row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.terminal-settings input[type='text'],
.terminal-settings input[type='number'],
.terminal-settings select,
.terminal-settings textarea {
  font: inherit;
  color: var(--ds-text-primary, inherit);
  background: var(--ds-bg-control, transparent);
  border: 1px solid var(--ds-border-control, var(--ds-border, currentColor));
  border-radius: var(--ds-radius-xs, 4px);
  padding: 4px 6px;
}
</style>
