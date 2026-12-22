/**
 * `parseQuantity` reads what a person types into the unit the model stores,
 * and `displayQuantity` puts it back. The cases that matter are the ones where
 * the suffix, not the field, decides the unit — and the ones where the same
 * letter means different things for different quantities.
 */
import { readFile } from 'node:fs/promises'
import { describe, expect, test } from 'vitest'

import {
  CANONICAL_PRECISION,
  displayQuantity,
  parseQuantity,
  QUANTITY_UNITS,
} from '../../app/utils/parseQuantity'

/**
 * The capture grammar's copy of the same vocabulary, read rather than imported;
 * see `QUANTITY_UNITS` in app/utils/parseQuantity.ts for why (D-0035 §2).
 */
const FIXTURE = `${import.meta.dirname}/../fixtures/quantities.json`

describe('the shared unit table', () => {
  test('is the same table the capture grammar parses with', async () => {
    const shared = JSON.parse(await readFile(FIXTURE, 'utf8'))
    expect(shared.units).toEqual(QUANTITY_UNITS)
    expect(shared.precision).toEqual(CANONICAL_PRECISION)
  })
})

describe('parseQuantity — mass', () => {
  test('60kg is 60000 grams', () => {
    expect(parseQuantity('60kg', 'grams')).toBe(60000)
  })

  test('135lb is 61235 grams', () => {
    expect(parseQuantity('135lb', 'grams')).toBe(61235)
  })

  test('a bare number takes the field’s display unit', () => {
    expect(parseQuantity('60', 'grams', 'kg')).toBe(60000)
    expect(parseQuantity('135', 'grams', 'lb')).toBe(61235)
    expect(parseQuantity('60', 'grams')).toBe(60)
  })

  test('a typed suffix beats the display unit', () => {
    expect(parseQuantity('135lb', 'grams', 'kg')).toBe(61235)
  })

  test('spaces, capitals, plurals and thousands separators are all accepted', () => {
    expect(parseQuantity(' 2.5 KG ', 'grams')).toBe(2500)
    expect(parseQuantity('3 pounds', 'grams')).toBe(1361)
    expect(parseQuantity('1,200g', 'grams')).toBe(1200)
  })
})

describe('parseQuantity — distance', () => {
  test('5k is 5000 metres', () => {
    expect(parseQuantity('5k', 'metres')).toBe(5000)
  })

  test('miles and feet convert', () => {
    expect(parseQuantity('1mi', 'metres')).toBe(1609)
    expect(parseQuantity('100ft', 'metres')).toBe(30)
  })

  test('m is metres here, not minutes', () => {
    expect(parseQuantity('400m', 'metres')).toBe(400)
  })
})

describe('parseQuantity — duration', () => {
  test('2:30 is 150 seconds', () => {
    expect(parseQuantity('2:30', 'seconds')).toBe(150)
  })

  test('an hour-long clock reads three parts', () => {
    expect(parseQuantity('1:02:30', 'seconds')).toBe(3750)
  })

  test('m is minutes here, not metres', () => {
    expect(parseQuantity('45m', 'seconds')).toBe(2700)
    expect(parseQuantity('45min', 'seconds')).toBe(2700)
    expect(parseQuantity('1h', 'seconds')).toBe(3600)
  })

  test('the clock shape is a duration only', () => {
    expect(parseQuantity('2:30', 'grams')).toBeNull()
    expect(parseQuantity('2:30', 'metres')).toBeNull()
  })
})

describe('parseQuantity — counts and RPE', () => {
  test('a count is the number itself, with or without a rep suffix', () => {
    expect(parseQuantity('8', 'count')).toBe(8)
    expect(parseQuantity('8 reps', 'count')).toBe(8)
    expect(parseQuantity('8.6', 'count')).toBe(9)
  })

  test('a display unit the table does not know reads as canonical, as displayQuantity shows it', () => {
    expect(parseQuantity('30', 'count', 's')).toBe(30)
    expect(parseQuantity('180', 'count', 'cm')).toBe(180)
    expect(parseQuantity('180cm', 'count', 'cm')).toBe(180)
    expect(parseQuantity('180', 'count', 'cm')).toBe(displayQuantity(180, 'count', 'cm'))
    expect(parseQuantity('180kg', 'count', 'cm')).toBeNull()
  })

  test('RPE keeps its half step', () => {
    expect(parseQuantity('7.5', 'rpe')).toBe(7.5)
    expect(parseQuantity('8', 'rpe')).toBe(8)
  })
})

describe('parseQuantity — refusals', () => {
  test('blank text is null, not zero', () => {
    expect(parseQuantity('', 'grams')).toBeNull()
    expect(parseQuantity('   ', 'count')).toBeNull()
  })

  test('a suffix this quantity does not accept is null', () => {
    expect(parseQuantity('5k', 'grams')).toBeNull()
    expect(parseQuantity('60kg', 'metres')).toBeNull()
    expect(parseQuantity('7lb', 'rpe')).toBeNull()
  })

  test('text that is not a quantity is null', () => {
    expect(parseQuantity('heavy', 'grams')).toBeNull()
    expect(parseQuantity('60kg or so', 'grams')).toBeNull()
  })

  test('a comma that is not a thousands group is null, not a stripped digit', () => {
    expect(parseQuantity('2,5kg', 'grams')).toBeNull()
    expect(parseQuantity('2,5', 'grams', 'kg')).toBeNull()
    expect(parseQuantity('1,5km', 'metres')).toBeNull()
    expect(parseQuantity('12,3,4', 'count')).toBeNull()
    expect(parseQuantity(',5', 'grams')).toBeNull()
    expect(parseQuantity('1,5', 'count')).toBeNull()
    // Real groups still read.
    expect(parseQuantity('12,345', 'count')).toBe(12345)
    expect(parseQuantity('1,234,567.5 g', 'grams')).toBe(1234568)
  })

  test('a suffix that names a property of every object is still not a unit', () => {
    expect(parseQuantity('5constructor', 'grams')).toBeNull()
    expect(displayQuantity(5, 'grams', 'constructor')).toBe(5)
  })
})

describe('displayQuantity', () => {
  test('inverts parseQuantity for the unit on screen', () => {
    expect(displayQuantity(60000, 'grams', 'kg')).toBe(60)
    expect(displayQuantity(61235, 'grams', 'lb')).toBe(135)
    expect(displayQuantity(5000, 'metres', 'km')).toBe(5)
    expect(displayQuantity(150, 'seconds', 'min')).toBe(2.5)
  })

  test('no unit, or one this quantity does not know, leaves the value alone', () => {
    expect(displayQuantity(8, 'count')).toBe(8)
    expect(displayQuantity(7.5, 'rpe')).toBe(7.5)
    expect(displayQuantity(60000, 'grams', 'furlongs')).toBe(60000)
  })

  test('a display unit this quantity does not know reads a bare number unchanged, as displayQuantity shows it', () => {
    expect(displayQuantity(30, 'count', 's')).toBe(30)
    expect(parseQuantity('30', 'count', 's')).toBe(30)
    expect(parseQuantity('145', 'count', 'bpm')).toBe(145)
    // A typed suffix the quantity does not accept is still refused.
    expect(parseQuantity('30kg', 'count', 's')).toBeNull()
  })

  test('rounding keeps float noise out of the field', () => {
    expect(displayQuantity(2500, 'grams', 'lb')).toBe(5.512)
  })
})
