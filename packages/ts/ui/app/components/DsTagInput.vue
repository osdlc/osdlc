<script setup lang="ts">
// @experimental
// `DsTagInput` — a free-text tag editor: type + Enter/comma to add, click
// or Backspace-on-empty to remove, with an optional suggestion dropdown.
// Use for freeform label/tag entry. Do NOT use for a fixed choice set —
// reach for a `USelectMenu`/checkbox group instead.
// Consumes: focusRing, focusRingCompact, isImeKeydown, `--ds-*` tokens.
import { computed, ref } from 'vue'
import { focusRing, focusRingCompact } from '../utils/dsSemantics'
import { isImeKeydown } from '../utils/keys'

const props = withDefaults(
  defineProps<{
    modelValue: string[]
    /** Candidate tags shown in the dropdown once the input has text; already-selected tags are filtered out. */
    suggestions?: string[]
    placeholder?: string
    maxTagLength?: number
    /**
     * Dims the control and sets `aria-disabled` on its frame, so its tags are inactive to
     * axe as well (WCAG 1.4.3 exempts inactive components from contrast).
     */
    disabled?: boolean
    /**
     * How an entered tag is normalised. `'lowercase'` (the default) folds case
     * so `Bug` and `bug` are one tag. `'none'` preserves what was typed, for
     * callers whose values are somebody else's data rather than this
     * control's taxonomy — frontmatter `aliases: [Alpha One]` must not become
     * `alpha one` because a properties panel round-tripped it.
     */
    normalize?: 'lowercase' | 'none'
    /** Accessible name of the text field. Without it the placeholder names it. */
    label?: string
    /** The id of what describes the field, such as an error under it. */
    describedby?: string
    /** The tags do not save as they are: sets `aria-invalid` on the field. */
    invalid?: boolean
  }>(),
  {
    suggestions: () => [],
    placeholder: 'Add tag...',
    maxTagLength: 30,
    disabled: false,
    normalize: 'lowercase',
    label: undefined,
    describedby: undefined,
    invalid: false,
  },
)

const emit = defineEmits<{ 'update:modelValue': [value: string[]] }>()

const inputText = ref('')
const showSuggestions = ref(false)
const inputEl = ref<HTMLInputElement | null>(null)

/** Each tag with a key of its own: the tag, and which of its duplicates it is. */
const pills = computed(() => {
  const seen = new Map<string, number>()
  return props.modelValue.map((tag) => {
    const nth = seen.get(tag) ?? 0
    seen.set(tag, nth + 1)
    return { tag, key: `${nth}:${tag}` }
  })
})

const filteredSuggestions = computed(() => {
  const query = inputText.value.toLowerCase().trim()
  if (!query) return []
  // Both sides folded: under `normalize: 'none'` the model holds whatever was
  // typed, so comparing a lowercased suggestion against it would re-offer a
  // tag that is already selected.
  const selected = new Set(props.modelValue.map((t) => t.toLowerCase()))
  return props.suggestions.filter(
    (s) => s.toLowerCase().includes(query) && !selected.has(s.toLowerCase()),
  )
})

function addTag(raw: string) {
  const trimmed = raw.trim()
  const tag = (props.normalize === 'none' ? trimmed : trimmed.toLowerCase()).slice(
    0,
    props.maxTagLength,
  )
  // The model may hold a tag the caller wrote in another case.
  const same = (t: string) => (props.normalize === 'none' ? t : t.toLowerCase()) === tag
  if (!tag || props.modelValue.some(same)) return
  emit('update:modelValue', [...props.modelValue, tag])
  inputText.value = ''
  showSuggestions.value = false
}

function removeTag(index: number) {
  const updated = [...props.modelValue]
  updated.splice(index, 1)
  emit('update:modelValue', updated)
}

function onKeydown(e: KeyboardEvent) {
  // Mid-composition these keys belong to the IME, and `inputText` still holds
  // the pre-composition text (v-model waits for compositionend), so an IME
  // Backspace would look like Backspace-on-empty and delete the last tag.
  if (isImeKeydown(e)) return
  if (e.key === 'Enter' || e.key === ',') {
    e.preventDefault()
    if (inputText.value.trim()) addTag(inputText.value)
  } else if (e.key === 'Backspace' && !inputText.value && props.modelValue.length > 0) {
    removeTag(props.modelValue.length - 1)
  }
}

function onInput() {
  showSuggestions.value = inputText.value.trim().length > 0
}

function selectSuggestion(suggestion: string) {
  addTag(suggestion)
  inputEl.value?.focus()
}

function onBlur() {
  // Delay so a mousedown on a suggestion can register before the list unmounts.
  setTimeout(() => {
    showSuggestions.value = false
  }, 150)
}
</script>

<template>
  <div class="relative">
    <div
      class="flex flex-wrap items-center gap-1.5 rounded-(--ds-radius-sm) border border-(--ds-border) bg-(--ds-bg-surface) px-2 py-1.5 focus-within:border-(--ds-accent)"
      :class="disabled ? 'opacity-50' : ''"
      :aria-disabled="disabled ? 'true' : undefined"
    >
      <span
        v-for="({ tag, key }, index) in pills"
        :key="key"
        class="inline-flex items-center gap-1 rounded-full bg-(--ds-accent)/15 px-2.5 py-0.5 text-xs font-medium text-(--ds-accent-text)"
      >
        {{ tag }}
        <button
          type="button"
          class="ml-0.5 rounded-full text-(--ds-accent-text)/70 hover:text-(--ds-accent-text)"
          :class="focusRingCompact"
          :disabled="disabled"
          :aria-label="`Remove tag ${tag}`"
          @click="removeTag(index)"
        >
          <UIcon name="i-lucide-x" class="size-3" />
        </button>
      </span>

      <input
        ref="inputEl"
        v-model="inputText"
        type="text"
        class="min-w-[80px] flex-1 border-0 bg-transparent p-0 text-sm text-(--ds-text-primary) outline-none placeholder:text-(--ds-text-muted)"
        :class="focusRing"
        :placeholder="placeholder"
        :aria-label="label"
        :aria-describedby="describedby"
        :aria-invalid="invalid ? 'true' : undefined"
        :maxlength="maxTagLength"
        :disabled="disabled"
        @keydown="onKeydown"
        @input="onInput"
        @blur="onBlur"
        @focus="onInput"
      />
    </div>

    <ul
      v-if="showSuggestions && filteredSuggestions.length > 0"
      class="absolute z-10 mt-1 max-h-32 w-full overflow-auto rounded-(--ds-radius-sm) border border-(--ds-border) bg-(--ds-bg-elevated) shadow-lg"
    >
      <li
        v-for="suggestion in filteredSuggestions"
        :key="suggestion"
        class="cursor-pointer px-3 py-1.5 text-sm text-(--ds-text-primary) hover:bg-(--ds-bg-hover)"
        @mousedown.prevent="selectSuggestion(suggestion)"
      >
        {{ suggestion }}
      </li>
    </ul>
  </div>
</template>
