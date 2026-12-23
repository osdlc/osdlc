/**
 * Every VM this package touches has a name that starts with `VM_PREFIX`; the images it clones
 * from need none, since it only reads them.
 * @experimental
 */
export const VM_PREFIX = 'macvm-'

const VM_NAME = /^macvm-[a-z0-9][a-z0-9-]{0,62}$/

/** A share's name: the folder under `SHARED_FOLDERS` (tart.ts). */
const SHARE_NAME = /^[A-Za-z0-9_-]{1,64}$/

/**
 * Thrown for a VM name `checkVmName` refuses.
 * @experimental
 */
export class VmNameError extends Error {
  constructor(name: string) {
    super(
      `refusing VM name '${name}': a name must start with '${VM_PREFIX}', then a lowercase ` +
        'letter or digit, then lowercase letters, digits and dashes',
    )
    this.name = 'VmNameError'
  }
}

/**
 * `name` when it is a VM name this package may touch, else a `VmNameError`.
 * @experimental
 */
export function checkVmName(name: string): string {
  if (!VM_NAME.test(name)) throw new VmNameError(name)
  return name
}

/**
 * `name` when it is a share name `tart run --dir` takes as is, else an `Error`.
 * @experimental
 */
export function checkShareName(name: string): string {
  if (!SHARE_NAME.test(name)) {
    throw new Error(`refusing share name '${name}': letters, digits, '_' and '-' only`)
  }
  return name
}
