import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test } from 'vitest'

import { containedPath } from '../../src/cli/contain.js'

// `bad/s/s/s/out` leads out of `bad`, and the folder it is in goes deeper than `PATH_MAX`: the
// system opens a file there, but nothing can name its real path.
test.runIf(process.platform === 'linux')('a file whose real path is too long is refused', () => {
  const top = realpathSync.native(mkdtempSync(join(tmpdir(), 'agent-call-contain-')))
  try {
    const script = String.raw`set -e; top=$PWD; d=$(printf 'd%.0s' $(seq 200)); mkdir good bad; cd bad
for i in 1 2 3; do mkdir -p $d/$d/$d/$d/$d/$d/$d/$d; ln -s $d/$d/$d/$d/$d/$d/$d/$d s; cd -P s; done
ln -s "$top/good" out`
    execFileSync('bash', ['-c', script], { cwd: top })
    writeFileSync(join(top, 'good/made-up.txt'), 'outside')
    const [root, path] = [join(top, 'bad'), 's/s/s/out/made-up.txt']
    expect(readFileSync(`${root}/${path}`, 'utf8')).toBe('outside')
    expect(() => containedPath(root, path)).toThrow('cannot be resolved')
    expect(containedPath(root, 's/s/new.txt')).toBe(join(root, 's/s/new.txt'))
  } finally {
    // `rmSync` cannot remove folders this deep.
    execFileSync('rm', ['-rf', top])
  }
})
