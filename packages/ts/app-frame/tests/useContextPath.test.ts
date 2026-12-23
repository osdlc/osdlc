import { afterEach, describe, expect, test } from 'vitest'
import { ref } from 'vue'
import {
  PATH_SEGMENT_ORDER,
  registerPathSegments,
  resetPathSegments,
  unregisterPathSegments,
  useContextPath,
  usePathSegmentProviders,
  useScopeDots,
  type PathSegment,
} from '../app/composables/useContextPath'

/**
 * The path-segment registry, exercised with real Vue reactivity.
 *
 * What matters about this registry, and what these tests pin:
 *   1. composition order is `order` then registration sequence, so two
 *      providers claiming the same slot cannot flip between reloads;
 *   2. a provider is a FUNCTION read inside a computed, so a provider closing
 *      over host state re-renders the path with no push and no second copy of
 *      that state;
 *   3. re-registering an id REPLACES in place — a component that remounts must
 *      not double its segment nor jump position;
 *   4. one bad provider must not blank the whole titlebar.
 */
describe('context-path registry', () => {
  afterEach(() => resetPathSegments())

  const segment = (id: string, extra: Partial<PathSegment> = {}): PathSegment => ({
    id,
    label: id,
    ...extra,
  })

  test('composes in `order`, then in registration sequence', () => {
    const path = useContextPath()
    registerPathSegments({
      id: 'leaf',
      order: PATH_SEGMENT_ORDER.leaf,
      segments: () => segment('leaf'),
    })
    registerPathSegments({
      id: 'app',
      order: PATH_SEGMENT_ORDER.app,
      segments: () => segment('app'),
    })
    // Same slot as `leaf`, registered after it: the tiebreak is sequence.
    registerPathSegments({
      id: 'leaf-2',
      order: PATH_SEGMENT_ORDER.leaf,
      segments: () => segment('leaf-2'),
    })
    registerPathSegments({
      id: 'scope',
      order: PATH_SEGMENT_ORDER.scope,
      segments: () => segment('scope'),
    })

    expect(path.value.map((s) => s.id)).toEqual(['app', 'scope', 'leaf', 'leaf-2'])
  })

  test('a provider may contribute several segments, or none', () => {
    const path = useContextPath()
    registerPathSegments({
      id: 'pair',
      order: 10,
      segments: () => [segment('a'), segment('b')],
    })
    registerPathSegments({ id: 'silent', order: 20, segments: () => null })

    expect(path.value.map((s) => s.id)).toEqual(['a', 'b'])
  })

  test('segments track the state a provider closes over — one source of truth', () => {
    const path = useContextPath()
    const scope = ref(['atlas', 'kiln'])
    registerPathSegments({
      id: 'scope',
      order: PATH_SEGMENT_ORDER.scope,
      segments: () =>
        segment('scope', {
          kind: 'scope',
          label: `${scope.value.length} items`,
          dots: scope.value.map((id) => ({ id, hue: 212 })),
        }),
    })

    expect(path.value[0]!.label).toBe('2 items')
    expect(path.value[0]!.dots).toHaveLength(2)

    scope.value = ['atlas']
    expect(path.value[0]!.label).toBe('1 items')
    expect(path.value[0]!.dots).toHaveLength(1)
  })

  test('re-registering an id replaces in place and keeps its position', () => {
    const path = useContextPath()
    registerPathSegments({ id: 'a', order: 10, segments: () => segment('a1') })
    registerPathSegments({ id: 'b', order: 10, segments: () => segment('b') })
    // The remount: same id, new closure.
    registerPathSegments({ id: 'a', order: 10, segments: () => segment('a2') })

    expect(usePathSegmentProviders().value).toHaveLength(2)
    expect(path.value.map((s) => s.id)).toEqual(['a2', 'b'])
  })

  test('registering returns an unregister, and unregistering by id also works', () => {
    const path = useContextPath()
    const dispose = registerPathSegments({ id: 'a', order: 10, segments: () => segment('a') })
    registerPathSegments({ id: 'b', order: 20, segments: () => segment('b') })

    expect(path.value.map((s) => s.id)).toEqual(['a', 'b'])
    dispose()
    expect(path.value.map((s) => s.id)).toEqual(['b'])
    unregisterPathSegments('b')
    expect(path.value).toEqual([])
  })

  test('a stale disposer does not remove the provider that replaced it', () => {
    const path = useContextPath()
    // Page navigation mounts the new page before it unmounts the old one.
    const disposeOld = registerPathSegments({ id: 'note', segments: () => segment('old') })
    const disposeNew = registerPathSegments({ id: 'note', segments: () => segment('new') })
    expect(path.value.map((s) => s.id)).toEqual(['new'])

    disposeOld()
    expect(path.value.map((s) => s.id)).toEqual(['new'])
    disposeNew()
    expect(path.value).toEqual([])
  })

  test('a throwing provider is skipped, not fatal — chrome degrades, it does not vanish', () => {
    const path = useContextPath()
    registerPathSegments({ id: 'app', order: 0, segments: () => segment('app') })
    registerPathSegments({
      id: 'bad',
      order: 10,
      segments: () => {
        throw new Error('boom')
      },
    })
    registerPathSegments({ id: 'leaf', order: 20, segments: () => segment('leaf') })

    expect(path.value.map((s) => s.id)).toEqual(['app', 'leaf'])
  })

  test('useScopeDots reads the scope segment, so path and search cannot disagree', () => {
    const dots = useScopeDots()
    expect(dots.value).toEqual([])

    const scope = ref([{ id: 'atlas', hue: 212 }])
    registerPathSegments({
      id: 'scope',
      order: PATH_SEGMENT_ORDER.scope,
      segments: () => segment('scope', { kind: 'scope', dots: scope.value }),
    })

    expect(dots.value).toEqual([{ id: 'atlas', hue: 212 }])
    scope.value = []
    expect(dots.value).toEqual([])
  })
})
