/**
 * Reads a YAML contract file and compiles it. The compiler itself, which reads no files, is in
 * `compile.ts`.
 */
import { readFileSync } from 'node:fs'

import type { Contract } from '../core/types.js'
import { loadContract } from './compile.js'

/**
 * Reads a `*.contract.yaml` file and compiles it, as {@link loadContract} does.
 *
 * @param path The contract file's path.
 * @returns The compiled contract.
 * @throws {DeclarativeError} When the YAML is not a valid contract.
 * @throws {ContractBuildError} When the compiled grammar is malformed, such as two sections with
 *   the same camelCase key (`contract/key-collision`).
 * @throws {Error} When the file cannot be read.
 */
export function loadContractFile(path: string): Contract {
  return loadContract(readFileSync(path, 'utf8'))
}
