import { describe, expect, it } from 'vitest'
import { KINDS } from '../src/registry.ts'
import { SHARD_PATHS, shardKey } from '../src/shards.ts'

describe('shardKey', () => {
  it('is 16 lowercase hex digits', () => {
    expect(shardKey('pkg:npm/vue')).toMatch(/^[0-9a-f]{16}$/)
    expect(shardKey('')).toMatch(/^[0-9a-f]{16}$/)
  })

  it('matches pinned values, including non-ASCII', () => {
    expect(shardKey('pkg:npm/vue')).toBe('7e93d9d1982eded4')
    expect(shardKey('pkg:npm/é')).toBe('682da79ea46522c5')
  })

  it('is stable', () => {
    expect(shardKey('pkg:npm/vue')).toBe(shardKey('pkg:npm/vue'))
    expect(shardKey('repo:github.com/acme/monorepo')).toBe(
      shardKey('repo:github.com/acme/monorepo'),
    )
  })

  it('does not collide on a sample of 20000 ids', () => {
    const keys = new Set<string>()
    for (let i = 0; i < 20000; i++) keys.add(shardKey(`pkg:npm/@acme/lib-${i}`))
    expect(keys.size).toBe(20000)
  })
})

describe('SHARD_PATHS', () => {
  it('names the fixed files', () => {
    expect(SHARD_PATHS.meta).toBe('meta.json')
    expect(SHARD_PATHS.links).toBe('links.json')
  })

  it('keys node, level and entity paths by the shard key', () => {
    const key = shardKey('pkg:npm/vue')
    expect(SHARD_PATHS.node('pkg:npm/vue')).toBe(`node/${key}.json`)
    expect(SHARD_PATHS.level('pkg:npm/vue')).toBe(`level/${key}.json`)
    expect(SHARD_PATHS.entity('pkg:npm/vue')).toBe(`entity/${key}.json`)
  })

  it('encodes kind and view names', () => {
    expect(SHARD_PATHS.kind('aws.rds_instance')).toBe('kind/aws.rds_instance.json')
    expect(SHARD_PATHS.view('cross repo')).toBe('view/cross%20repo.json')
  })

  it('leaves every registry kind and `cross-repo` as they are, so a static host finds the file', () => {
    for (const { id } of KINDS) expect(SHARD_PATHS.kind(id)).toBe(`kind/${id}.json`)
    expect(SHARD_PATHS.view('cross-repo')).toBe('view/cross-repo.json')
  })
})
