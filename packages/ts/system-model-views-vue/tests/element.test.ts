import { expect, it, vi } from 'vitest'

// Importing the module registers the element, as a page does with a script tag.
vi.mock('@osdlc/graph-canvas-vue/style.css', () => ({}))

it('registers <system-model-graph>', async () => {
  await import('../src/element/system-model-graph.ts')
  expect(customElements.get('system-model-graph')).toBeDefined()
})
