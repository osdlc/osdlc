import { describe, expect, test } from 'vitest'
import {
  IMAGE_ZOOM_MAX,
  IMAGE_ZOOM_MIN,
  anchorScroll,
  fitScale,
  scaleOf,
  stepZoom,
  wheelZoom,
  zoomKey,
  zoomLabel,
} from '../../app/utils/imageZoom'

describe('fitScale', () => {
  test('a large image shrinks to the viewport, less the padding, aspect kept', () => {
    const pad = { x: 20, top: 20, bottom: 20 }
    expect(fitScale({ w: 2000, h: 1000 }, { w: 1040, h: 1040 }, pad)).toBe(0.5)
    expect(fitScale({ w: 1000, h: 2000 }, { w: 1040, h: 1040 }, pad)).toBe(0.5)
  })
  test('a tall image leaves the top and bottom room, toolbar included', () => {
    expect(fitScale({ w: 100, h: 1000 }, { w: 800, h: 568 }, { x: 16, top: 16, bottom: 52 })).toBe(
      0.5,
    )
  })
  test('a small image is never enlarged', () => {
    expect(fitScale({ w: 100, h: 50 }, { w: 800, h: 600 })).toBe(1)
  })
  test('0 before anything is measured', () => {
    expect(fitScale({ w: 0, h: 0 }, { w: 800, h: 600 })).toBe(0)
    expect(fitScale({ w: 100, h: 100 }, { w: 0, h: 600 })).toBe(0)
  })
})

describe('stepZoom', () => {
  test('steps to the next listed scale, from any scale', () => {
    expect(stepZoom(1, 'in')).toBe(1.5)
    expect(stepZoom(1, 'out')).toBe(0.75)
    expect(stepZoom(0.6, 'in')).toBe(0.75)
    expect(stepZoom(0.6, 'out')).toBe(0.5)
  })
  test('the ends hold', () => {
    expect(stepZoom(16, 'in')).toBe(IMAGE_ZOOM_MAX)
    expect(stepZoom(0.1, 'out')).toBe(IMAGE_ZOOM_MIN)
    expect(stepZoom(0.05, 'out')).toBe(IMAGE_ZOOM_MIN)
  })
  test('below the smallest step, zoom out never enlarges', () => {
    expect(stepZoom(0.03, 'out')).toBe(0.03)
    expect(stepZoom(0.03, 'in')).toBe(0.05)
  })
})

describe('wheelZoom', () => {
  test('up zooms in, down zooms out, within the limits', () => {
    expect(wheelZoom(1, -10)).toBeGreaterThan(1)
    expect(wheelZoom(1, 10)).toBeLessThan(1)
    expect(wheelZoom(16, -1000)).toBe(IMAGE_ZOOM_MAX)
    expect(wheelZoom(0.05, 1000)).toBe(IMAGE_ZOOM_MIN)
    expect(wheelZoom(0.03, 10)).toBe(0.03)
    expect(wheelZoom(0.03, -10)).toBeGreaterThan(0.03)
  })
})

describe('zoomKey', () => {
  test('+ and = in, - out, 0 fit; with a modifier, nothing', () => {
    expect(zoomKey({ key: '+' })).toBe('in')
    expect(zoomKey({ key: '=' })).toBe('in')
    expect(zoomKey({ key: '-' })).toBe('out')
    expect(zoomKey({ key: '0' })).toBe('fit')
    expect(zoomKey({ key: '0', metaKey: true })).toBeNull()
    expect(zoomKey({ key: 'f' })).toBeNull()
  })
})

test('scaleOf and zoomLabel', () => {
  expect(scaleOf('fit', 0.42)).toBe(0.42)
  expect(scaleOf(2, 0.42)).toBe(2)
  expect(zoomLabel(0.4234)).toBe('42%')
  expect(zoomLabel(3.5)).toBe('350%')
})

describe('anchorScroll', () => {
  test('the point under the pointer stays put when the image doubles', () => {
    // A 100 px image at offset 50; the pointer at viewport x 100 is image x 50.
    const next = anchorScroll(
      { left: 0, top: 0 },
      { x: 100, y: 100 },
      { left: 50, top: 50, w: 100, h: 100 },
      { left: 0, top: 0, w: 200, h: 200 },
    )
    // Image x 50 is now at content x 100; under the pointer at 100 needs scroll 0.
    expect(next).toEqual({ left: 0, top: 0 })
    const zoomed = anchorScroll(
      { left: 0, top: 0 },
      { x: 100, y: 50 },
      { left: 0, top: 0, w: 200, h: 200 },
      { left: 0, top: 0, w: 400, h: 400 },
    )
    expect(zoomed).toEqual({ left: 100, top: 50 })
  })
})
