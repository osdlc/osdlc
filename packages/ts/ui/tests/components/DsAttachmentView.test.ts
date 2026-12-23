/**
 * `DsAttachmentView` draws one attachment by kind from a URL the host gives it:
 * an image, a PDF frame, a video or an audio element, each carrying the file's
 * name for assistive tech. A failed image, video or audio load emits `error`.
 */
import { afterEach, describe, expect, test } from 'vitest'

import { mountComponent, type MountedComponent } from '../setup/mountComponent'
import DsAttachmentView from '../../app/components/DsAttachmentView.vue'

let mounted: MountedComponent | null = null
afterEach(() => {
  mounted?.unmount()
  mounted = null
})

const SRC = 'blob:http://localhost/abc'

describe('DsAttachmentView', () => {
  test('an image kind renders an <img> with the name as alt text', () => {
    mounted = mountComponent(DsAttachmentView, { kind: 'image', src: SRC, name: 'cat.png' })
    const img = mounted.host.querySelector('img')!
    expect(img.getAttribute('src')).toBe(SRC)
    expect(img.getAttribute('alt')).toBe('cat.png')
    expect(img.getAttribute('data-ds-attachment')).toBe('image')
  })

  test('a pdf kind renders an <iframe> titled with the name', () => {
    mounted = mountComponent(DsAttachmentView, { kind: 'pdf', src: SRC, name: 'paper.pdf' })
    const frame = mounted.host.querySelector('iframe')!
    expect(frame.getAttribute('src')).toBe(SRC)
    expect(frame.getAttribute('title')).toBe('paper.pdf')
    expect(frame.getAttribute('data-ds-attachment')).toBe('pdf')
  })

  test('a video kind renders <video controls> labelled with the name', () => {
    mounted = mountComponent(DsAttachmentView, { kind: 'video', src: SRC, name: 'clip.mp4' })
    const video = mounted.host.querySelector('video')!
    expect(video.hasAttribute('controls')).toBe(true)
    expect(video.getAttribute('aria-label')).toBe('clip.mp4')
    expect(video.getAttribute('data-ds-attachment')).toBe('video')
  })

  test('an audio kind renders <audio controls> labelled with the name', () => {
    mounted = mountComponent(DsAttachmentView, { kind: 'audio', src: SRC, name: 'song.mp3' })
    const audio = mounted.host.querySelector('audio')!
    expect(audio.hasAttribute('controls')).toBe(true)
    expect(audio.getAttribute('aria-label')).toBe('song.mp3')
    expect(audio.getAttribute('data-ds-attachment')).toBe('audio')
  })

  test('a load failure on an image, video or audio emits `error`', () => {
    const errors: string[] = []
    for (const [kind, tag] of [
      ['image', 'img'],
      ['video', 'video'],
      ['audio', 'audio'],
    ] as const) {
      mounted = mountComponent(DsAttachmentView, {
        kind,
        src: SRC,
        name: 'x',
        onError: () => errors.push(kind),
      })
      mounted.host.querySelector(tag)!.dispatchEvent(new Event('error'))
      mounted.unmount()
      mounted = null
    }
    expect(errors).toEqual(['image', 'video', 'audio'])
  })
})
