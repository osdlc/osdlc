import { describe, expect, test } from 'vitest'

import { describeCron } from '../src/words.ts'

const CASES: ReadonlyArray<readonly [string, string]> = [
  // every n minutes
  ['*/5 * * * *', 'Every 5 minutes'],
  ['*/15 * * * *', 'Every 15 minutes'],
  ['*/1 * * * *', 'Every minute'],
  // a fixed minute and hour
  ['30 9 * * *', 'Every day at 09:30'],
  ['0 0 * * *', 'Every day at 00:00'],
  ['5 23 * * *', 'Every day at 23:05'],
  // with weekdays
  ['0 9 * * 1-5', 'Every weekday at 09:00'],
  ['0 9 * * 1,2,3,4,5', 'Every weekday at 09:00'],
  ['0 9 * * mon-fri', 'Every weekday at 09:00'],
  ['0 9 * * 1', 'Every Monday at 09:00'],
  ['0 9 * * 0', 'Every Sunday at 09:00'],
  ['0 9 * * 7', 'Every Sunday at 09:00'],
  ['0 9 * * 1,3,5', 'Every Monday, Wednesday and Friday at 09:00'],
  ['0 9 * * 1-3', 'Every Monday, Tuesday and Wednesday at 09:00'],
  ['0 9 * * 6,0', 'Every Saturday and Sunday at 09:00'],
  ['0 9 * * 5-7', 'Every Friday, Saturday and Sunday at 09:00'],
  // with a day of month
  ['0 2 1 * *', 'On day 1 of every month at 02:00'],
  ['15 14 31 * *', 'On day 31 of every month at 14:15'],
  // surrounding whitespace does not matter
  ['  0   9 * * 1-5 ', 'Every weekday at 09:00'],
]

// Anything else comes back unchanged.
const FALLBACKS = [
  '*/5 9 * * *', // step in the minute with a fixed hour
  '0 */2 * * *', // step in the hour
  '0 9,17 * * *', // list of hours
  '0 9-17 * * *', // range of hours
  '0,30 9 * * *', // list of minutes
  '* * * * *', // every minute written out
  '0 * * * *', // every hour
  '0 9 * 1 *', // month field
  '0 9 * jan *', // month name
  '0 9 1 1 *', // month with a day of month
  '0 9 1 * 1', // day of month and weekday together
  '0 9 L * *', // last day of month
  '0 9 15W * *', // nearest weekday
  '0 9 * * 5L', // last Friday
  '0 9 * * 1#2', // second Monday
  '0 9 * * */2', // step in the weekday
  '0 9 * * 5-1', // wrapping weekday range
  '0 9 1-5 * *', // range of days of month
  '0 9 1,15 * *', // list of days of month
  '*/45 * * * *', // an uneven step: :00 and :45
  '*/7 * * * *', // an uneven step
  '*/0 * * * *', // zero step
  '*/60 * * * *', // step past the minute range
  '60 9 * * *', // minute out of range
  '0 24 * * *', // hour out of range
  '0 9 32 * *', // day out of range
  '0 9 0 * *', // day out of range
  '0 9 * * 8', // weekday out of range
  '0 9 * *', // four fields
  '0 9 * * * *', // six fields
  '@daily',
  '',
]

describe('describeCron', () => {
  test.each(CASES)('%s -> %s', (expr, words) => {
    expect(describeCron(expr)).toBe(words)
  })

  test.each(FALLBACKS)('falls back to the expression %j', (expr) => {
    expect(describeCron(expr)).toBe(expr)
  })
})
