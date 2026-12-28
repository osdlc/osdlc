/**
 * Tests for the registry parser and the fall-forward candidate order.
 *
 * Fall-forward that leaves the band would put a second copy of one project on
 * another project's port, and only when both run at once.
 */
import { describe, expect, test } from 'vitest'

import {
  EPHEMERAL_START,
  UNSAFE_PORTS,
  bandOwning,
  candidatesFor,
  declaredPorts,
  isUnsafePort,
  parseRegistry,
  portFor,
  registryProblems,
} from '../src/registry.ts'

const SAMPLE = `
bands:
  packages-ts:
    range: [4000, 4009]
    owner: packages/ts
  products:
    range: [5000, 5009]
    owner: products

reserved:
  8787:
    why: external convention.

ports:
  ui-storybook:
    port: 4000
    band: packages-ts
    project: packages/ts/ui
  product-blank:
    port: 5000
    band: products
    project: products/blank
  product-notes:
    port: 5002
    band: products
    project: products/notes
`

const reg = () => parseRegistry(SAMPLE)

describe('parseRegistry', () => {
  test('reads bands, reserved numbers and entries', () => {
    const r = reg()
    expect(r.bands['products']!.range).toEqual([5000, 5009])
    expect(r.bands['packages-ts']!.owner).toBe('packages/ts')
    expect(r.ports['product-notes']!.port).toBe(5002)
    expect(r.reserved.has(8787)).toBe(true)
  })

  test('ignores comments and blank lines', () => {
    const r = parseRegistry(`# a comment\n\nbands:\n  x:\n    range: [1, 2]\n    owner: y\n`)
    expect(r.bands['x']!.range).toEqual([1, 2])
  })
})

describe('portFor', () => {
  test('returns the declared port', () => {
    expect(portFor('product-blank', reg())).toBe(5000)
  })

  test('an unknown name is an error naming the file, not a silent default', () => {
    // Returning a default here is how the old ad-hoc numbers got picked.
    expect(() => portFor('nope', reg())).toThrow(/not declared in dev-ports\.yaml/)
  })
})

describe('candidatesFor', () => {
  test('offers the declared port first', () => {
    expect(candidatesFor('product-blank', reg())[0]).toBe(5000)
  })

  test('never leaves the owning band', () => {
    const all = candidatesFor('product-blank', reg())
    expect(Math.min(...all)).toBeGreaterThanOrEqual(5000)
    expect(Math.max(...all)).toBeLessThanOrEqual(5009)
    expect(all).not.toContain(4000)
  })

  test('skips ports another project declares', () => {
    // 5002 is product-notes'. Falling onto it would trade a self-collision for
    // a collision with a different project, which is strictly worse.
    expect(candidatesFor('product-blank', reg())).not.toContain(5002)
  })

  test('skips reserved numbers', () => {
    const r = parseRegistry(SAMPLE.replace('  8787:', '  5003:'))
    expect(candidatesFor('product-blank', r)).not.toContain(5003)
  })

  test('gives a second instance somewhere to go', () => {
    // The whole point: the same project launched twice must have a next choice.
    expect(candidatesFor('product-blank', reg()).length).toBeGreaterThan(1)
  })
})

describe('unsafe ports', () => {
  // The failure this guards against: a product declared on SIP's 5061 came up
  // on a fallback port while its Tauri devUrl waited on 5061 forever, because
  // Nuxt's port picker silently refuses browser-blocked numbers.
  const unsafeSample = SAMPLE.replace('range: [5000, 5009]', 'range: [5058, 5067]').replace(
    'port: 5000\n',
    'port: 5061\n',
  )

  test('the set carries the SIP pair and X11', () => {
    expect(isUnsafePort(5060)).toBe(true)
    expect(isUnsafePort(5061)).toBe(true)
    expect(isUnsafePort(6000)).toBe(true)
    expect(isUnsafePort(15061)).toBe(false)
  })

  test('a declared unsafe port is a registry problem', () => {
    const problems = registryProblems(parseRegistry(unsafeSample))
    expect(problems.some((p) => p.includes("'product-blank' is 5061"))).toBe(true)
  })

  test('a band spanning an unsafe port is a registry problem', () => {
    const problems = registryProblems(parseRegistry(unsafeSample))
    expect(problems.some((p) => p.includes('band products (5058-5067) contains 5060'))).toBe(true)
  })

  test('a band reaching the ephemeral range is a registry problem', () => {
    const r = parseRegistry(
      SAMPLE.replace('range: [5000, 5009]', `range: [5000, ${EPHEMERAL_START}]`),
    )
    expect(registryProblems(r).some((p) => p.includes('reaches the ephemeral range'))).toBe(true)
  })

  test('overlapping bands are a registry problem', () => {
    const r = parseRegistry(SAMPLE.replace('range: [5000, 5009]', 'range: [4005, 5009]'))
    expect(registryProblems(r)).toContain(
      'dev-ports.yaml: band products (4005-5009) overlaps band packages-ts (4000-4009)',
    )
  })

  test('a band nested inside another is a registry problem', () => {
    // Both bands start at 5000, so the overlap is found on a tied start.
    const r = parseRegistry(
      SAMPLE.replace(
        '    owner: products\n',
        '    owner: products\n  dashboard:\n    range: [5000, 5001]\n    owner: products/dashboard\n',
      ),
    )
    expect(r.bands['dashboard']!.range).toEqual([5000, 5001])
    // A tie keeps file order, so dashboard sorts after products and is the
    // one reported.
    expect(registryProblems(r)).toEqual([
      'dev-ports.yaml: band dashboard (5000-5001) overlaps band products (5000-5009)',
    ])
  })

  test('a band overlapping several earlier bands is reported against each', () => {
    const r = parseRegistry(
      SAMPLE.replace(
        '    owner: packages/ts\n',
        '    owner: packages/ts\n  mid:\n    range: [4002, 4003]\n    owner: packages/ts/ui\n  late:\n    range: [4003, 4005]\n    owner: packages/ts/late\n',
      ),
    )
    expect(registryProblems(r)).toEqual([
      'dev-ports.yaml: band mid (4002-4003) overlaps band packages-ts (4000-4009)',
      'dev-ports.yaml: band late (4003-4005) overlaps band packages-ts (4000-4009)',
      'dev-ports.yaml: band late (4003-4005) overlaps band mid (4002-4003)',
    ])
  })

  test('a band without a range is a registry problem', () => {
    const r = parseRegistry(
      SAMPLE.replace(
        '    range: [4000, 4009]\n    owner: packages/ts\n',
        '    owner: packages/ts\n',
      ),
    )
    expect(r.bands['packages-ts']!.range).toEqual([0, 0])
    expect(registryProblems(r)).toContain('dev-ports.yaml: band packages-ts has no range')
  })

  test('an inverted band is a registry problem', () => {
    const r = parseRegistry(SAMPLE.replace('range: [4000, 4009]', 'range: [4009, 4000]'))
    expect(registryProblems(r)).toEqual([
      'dev-ports.yaml: band packages-ts (4009-4000) starts above its end',
      "dev-ports.yaml: 'ui-storybook' is 4000, outside band packages-ts (4009-4000)",
    ])
  })

  test('a band past a nested one is still checked against the wide band', () => {
    const r = parseRegistry(
      SAMPLE.replace('range: [5000, 5009]', 'range: [4007, 5009]').replace(
        '    owner: packages/ts\n',
        '    owner: packages/ts\n  inner:\n    range: [4001, 4002]\n    owner: packages/ts/ui\n',
      ),
    )
    expect(registryProblems(r)).toContain(
      'dev-ports.yaml: band products (4007-5009) overlaps band packages-ts (4000-4009)',
    )
  })

  test('fall-forward never lands on an unsafe port', () => {
    const r = parseRegistry(SAMPLE.replace('range: [5000, 5009]', 'range: [5000, 5069]'))
    const all = candidatesFor('product-blank', r)
    for (const u of UNSAFE_PORTS) expect(all).not.toContain(u)
  })

  test('five-digit reserved entries parse', () => {
    const r = parseRegistry(SAMPLE.replace('  8787:', '  18787:'))
    expect(r.reserved.has(18787)).toBe(true)
  })
})

describe('bandOwning', () => {
  test('longest owner prefix wins', () => {
    const r = reg()
    expect(bandOwning('products/blank/nuxt.config.ts', r.bands)).toBe('products')
    expect(bandOwning('packages/ts/ui/package.json', r.bands)).toBe('packages-ts')
    expect(bandOwning('tools/cage/moon.yml', r.bands)).toBeUndefined()
  })
})

describe('declaredPorts', () => {
  test('indexes by number', () => {
    expect(declaredPorts(reg()).get(5002)).toBe('product-notes')
  })
})

describe('values that are not ports', () => {
  test('an inline comment is not part of the value', () => {
    const r = parseRegistry(
      SAMPLE.replace('port: 5000\n', 'port: 5000 # the blank app\n').replace(
        'range: [5000, 5009]',
        'range: [5000, 5009] # ten',
      ),
    )
    expect(portFor('product-blank', r)).toBe(5000)
    expect(registryProblems(r)).toEqual([])
  })

  test('a port that is not a whole number is a registry problem, and is never handed out', () => {
    const r = parseRegistry(SAMPLE.replace('port: 5000\n', 'port: soon\n'))
    expect(registryProblems(r)).toEqual(["dev-ports.yaml: 'product-blank' has no port number"])
    expect(() => portFor('product-blank', r)).toThrow(/no port number/)
  })

  test('a range that is not two numbers is a registry problem', () => {
    const r = parseRegistry(SAMPLE.replace('range: [4000, 4009]', 'range: [4000]'))
    expect(registryProblems(r)).toContain(
      'dev-ports.yaml: band packages-ts needs a range of two port numbers',
    )
  })

  test('reserved may be a list, and a section of any other shape is refused', () => {
    const list = SAMPLE.replace(
      'reserved:\n  8787:\n    why: external convention.',
      'reserved: [8787]',
    )
    expect(parseRegistry(list)).toEqual(reg())
    expect(() => parseRegistry('ports: [web]')).toThrow(
      'dev-ports.yaml: ports must be a map of names',
    )
    expect(() => parseRegistry('reserved: 14050')).toThrow('reserved must be a list of ports')
    expect(() => parseRegistry('just text')).toThrow('must be a map of sections')
  })

  test('a declared port that is reserved is a registry problem', () => {
    const r = parseRegistry(SAMPLE.replace('  8787:', '  5000:'))
    expect(registryProblems(r)).toEqual([
      "dev-ports.yaml: 'product-blank' is 5000, which is reserved",
    ])
  })

  test('a name every object has is not a declared one', () => {
    expect(() => portFor('toString', reg())).toThrow(/not declared/)
    expect(() => candidatesFor('constructor', reg())).toThrow(/not declared/)
  })

  test('a reserved key that is not a number is a registry problem', () => {
    const r = parseRegistry(SAMPLE.replace('  8787:', '  worker:'))
    expect(registryProblems(r)).toEqual([
      'dev-ports.yaml: something under reserved is not a port number',
    ])
  })

  test('other sections are ignored, and an empty file has no ports', () => {
    expect(parseRegistry(`${SAMPLE}\nserve:\n  range: [1, 2]\n`)).toEqual(reg())
    expect(parseRegistry('')).toEqual({ bands: {}, reserved: new Set(), ports: {} })
  })
})
