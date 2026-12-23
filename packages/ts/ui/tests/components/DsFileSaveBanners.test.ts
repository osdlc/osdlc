import { afterEach, describe, expect, test } from 'vitest'
import { nextTick, reactive } from 'vue'
import { mountComponent, type MountedComponent } from '../setup/mountComponent'
import DsFileSaveBanners from '../../app/components/DsFileSaveBanners.vue'

let mounted: MountedComponent | null = null
afterEach(() => {
  mounted?.unmount()
  mounted = null
  document.body.querySelectorAll('[data-test-target]').forEach((el) => el.remove())
})

type Answer = 'reload' | 'keepEditing' | 'keepMine' | 'takeTheirs'

function mount(extra: Record<string, unknown> = {}) {
  const answers: Answer[] = []
  const props = reactive({
    noun: 'canvas',
    testidPrefix: 'canvas',
    ...extra,
    onReload: () => answers.push('reload'),
    onKeepEditing: () => answers.push('keepEditing'),
    onKeepMine: () => answers.push('keepMine'),
    onTakeTheirs: () => answers.push('takeTheirs'),
  }) as Record<string, unknown>
  mounted = mountComponent(DsFileSaveBanners, props)
  const $ = (id: string) => mounted!.host.querySelector<HTMLElement>(`[data-testid="canvas-${id}"]`)
  return { host: mounted.host, props, answers, $ }
}

describe('DsFileSaveBanners', () => {
  test('nothing to say: only the empty live region, polite', () => {
    const { host, $ } = mount()
    const status = $('save-status')!
    expect(status.getAttribute('role')).toBe('status')
    expect(status.getAttribute('aria-live')).toBe('polite')
    expect(status.textContent?.trim()).toBe('')
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  test('a save error is an alert, outside the polite region', () => {
    const { $ } = mount({ saveError: 'disk full' })
    const error = $('save-error')!
    expect(error.getAttribute('role')).toBe('alert')
    expect(error.textContent?.trim()).toBe('disk full')
    expect(error.closest('[role="status"]')).toBeNull()
  })

  test('stale and conflict sit in the persistent region, with their buttons', () => {
    const { $ } = mount({ stale: true, conflict: true, keepMineLabel: 'Keep my board' })
    const status = $('save-status')!
    expect(status.contains($('stale-on-disk'))).toBe(true)
    expect(status.contains($('conflict'))).toBe(true)
    expect($('stale-on-disk')!.textContent).toContain('This canvas changed on disk.')
    expect($('conflict')!.textContent).toContain('Someone else saved this canvas first.')
    expect($('stale-reload')!.textContent?.trim()).toBe('Discard mine and reload')
    expect($('stale-keep')!.textContent?.trim()).toBe('Keep editing')
    expect($('keep-mine')!.textContent?.trim()).toBe('Keep my board')
    expect($('take-theirs')!.textContent?.trim()).toBe('Take the disk version')
    // Nothing inside is its own alert: the region announces it once.
    expect(status.querySelector('[role="alert"]')).toBeNull()
  })

  test('the icons are decorative', () => {
    const { host } = mount({ stale: true, conflict: true })
    const icons = [...host.querySelectorAll('i')]
    expect(icons).toHaveLength(2)
    for (const icon of icons) expect(icon.getAttribute('aria-hidden')).toBe('true')
  })

  test('each button answers its banner', () => {
    const { $, answers } = mount({ stale: true, conflict: true })
    for (const id of ['stale-reload', 'stale-keep', 'keep-mine', 'take-theirs']) $(id)!.click()
    expect(answers).toEqual(['reload', 'keepEditing', 'keepMine', 'takeTheirs'])
  })

  test('a button that removes its banner hands focus to focusTarget', async () => {
    const target = document.createElement('h1')
    target.tabIndex = -1
    target.dataset.testTarget = ''
    document.body.append(target)
    const { $, props } = mount({ stale: true, focusTarget: () => target })
    // The host answers by clearing the banner, as the docs store does.
    props.onKeepEditing = () => (props.stale = false)
    await nextTick()
    const keep = $('stale-keep')!
    keep.focus()
    keep.click()
    await nextTick()
    await nextTick()
    expect($('stale-on-disk')).toBeNull()
    expect(document.activeElement).toBe(target)
  })

  function addTarget() {
    const target = document.createElement('h1')
    target.tabIndex = -1
    target.dataset.testTarget = ''
    document.body.append(target)
    return target
  }

  test('a banner the host clears later still hands focus on', async () => {
    const target = addTarget()
    const { $, props } = mount({ stale: true, focusTarget: () => target })
    props.onReload = () => setTimeout(() => (props.stale = false), 5)
    await nextTick()
    const reload = $('stale-reload')!
    reload.focus()
    reload.click()
    await new Promise((done) => setTimeout(done, 20))
    expect($('stale-on-disk')).toBeNull()
    expect(document.activeElement).toBe(target)
  })

  test('focus the person has moved since is left where it is', async () => {
    const target = addTarget()
    const elsewhere = addTarget()
    const { $, props } = mount({ stale: true, focusTarget: () => target })
    $('stale-reload')!.focus()
    $('stale-reload')!.click()
    elsewhere.focus()
    props.stale = false
    await nextTick()
    expect(document.activeElement).toBe(elsewhere)
  })

  test('removing the whole component after an answer hands focus on', async () => {
    const target = addTarget()
    const { $ } = mount({ stale: true, focusTarget: () => target })
    $('stale-keep')!.focus()
    $('stale-keep')!.click()
    mounted!.unmount()
    mounted = null
    expect(document.activeElement).toBe(target)
  })

  test('a button whose banner stays keeps focus', async () => {
    const target = document.createElement('h1')
    target.dataset.testTarget = ''
    document.body.append(target)
    const { $ } = mount({ conflict: true, focusTarget: () => target })
    const keep = $('keep-mine')!
    keep.focus()
    keep.click()
    await nextTick()
    await nextTick()
    expect(document.activeElement).toBe(keep)
  })
})
