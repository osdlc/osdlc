/**
 * Why a history could not be read.
 *
 * @experimental
 */
export type PackageHistoryErrorCode = 'NO_REPOSITORY' | 'REF_NOT_FOUND' | 'NO_FILES'

/**
 * Thrown when what the caller asked for is not there. A git command that fails throws
 * `@osdlc/typed-git`'s own error.
 *
 * @experimental
 */
export class PackageHistoryError extends Error {
  override readonly name = 'PackageHistoryError'
  readonly code: PackageHistoryErrorCode

  constructor(code: PackageHistoryErrorCode, message: string) {
    super(message)
    this.code = code
  }
}
