/**
 * `@osdlc/fleet`: a thin wrapper over `@osdlc/tiered-dirs` for one vendor.
 *
 * `@osdlc/tiered-dirs` does the work: the tier and home axes, the per-OS
 * table, the override order and the test-root rules. This package fixes the
 * override variables and keeps one short entry point:
 *
 * - The vendor is a required parameter and has no default. It is the vendor
 *   tier's segment and the prefix of every suite segment
 *   (`<vendor>.<suite>`). It must be a reverse-DNS name such as
 *   `com.example`, see {@link isValidVendor}.
 * - {@link ENV_VARS} are the `FLEET_*` variables: `FLEET_ROOT`,
 *   `FLEET_<KEY>_DIR`, `FLEET_REQUIRE_OVERRIDE` and `FLEET_CONVENTION`.
 *
 * `Fleet.fromSystem` uses the native per-OS table, for GUI apps. `Fleet.cli`
 * uses the XDG table, for CLI and developer tools.
 *
 * ```ts
 * Fleet.fromSystem({ vendor: 'com.example' })
 *   .suite('acme')
 *   .cache()
 *   .scoped('vaults', id)
 *   .app('vault-search')
 * ```
 *
 * The Rust `osdlc-fleet` crate is the twin of this package, over the
 * `tiered-dirs` crate.
 *
 * Stable in 0.x.
 */

import {
  TieredDirs,
  TieredDirsError,
  envVars,
  overrideVars,
  systemBaseDirs as resolveBaseDirs,
} from '@osdlc/tiered-dirs'
import type { BaseDirs, EnvVars, ResolveOptions } from '@osdlc/tiered-dirs'

export {
  TieredDirs,
  TieredDirsError as FleetError,
  isValidSegment,
  rootedBaseDirs,
} from '@osdlc/tiered-dirs'
export type {
  BaseDirs,
  Convention,
  EnvVars,
  Home,
  ResolveOptions,
  Tier as FleetTier,
  TierKind,
} from '@osdlc/tiered-dirs'

/** The `FLEET_*` override variables. */
export const ENV_VARS: EnvVars = envVars('FLEET')

/** `FLEET_ROOT`: moves every root not moved by its own {@link OVERRIDE_VAR}. */
export const ROOT_VAR = ENV_VARS.root

/** The variable that moves one base directory: `FLEET_<KEY>_DIR`. */
export const OVERRIDE_VAR: Readonly<Record<keyof BaseDirs, string>> = ENV_VARS.dirs

/** Every variable that moves a base directory. */
export const OVERRIDE_VARS: readonly string[] = overrideVars(ENV_VARS)

/** The options of {@link Fleet.fromSystem} and {@link Fleet.cli}: {@link ResolveOptions} and the vendor. */
export interface FleetOptions extends ResolveOptions {
  /** The vendor segment, a reverse-DNS name such as `com.example`. No default. */
  vendor: string
}

// Two or more dot-separated labels; a label is letters, digits and hyphens,
// and starts and ends with a letter or digit.
const VENDOR_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/

/**
 * Whether `vendor` is a reverse-DNS name: at least two dot-separated labels,
 * each of letters, digits and hyphens that starts and ends with a letter or
 * digit, as `com.example`. It is stricter than a path segment, which the
 * tiered-dirs layer checks too.
 */
export function isValidVendor(vendor: string): boolean {
  const labels = vendor.split('.')
  return labels.length >= 2 && labels.every((label) => VENDOR_LABEL.test(label))
}

function assertVendor(vendor: string): void {
  if (typeof vendor !== 'string' || !isValidVendor(vendor)) {
    throw new TieredDirsError(
      'INVALID_KEY',
      `invalid vendor key ${JSON.stringify(vendor)}: want a reverse-DNS name such as "com.example"`,
    )
  }
}

/** The base directories, resolved with the `FLEET_*` variables. */
export function systemBaseDirs(opts: ResolveOptions = {}): BaseDirs {
  return resolveBaseDirs(ENV_VARS, opts)
}

/** A {@link TieredDirs} for one vendor that reads the `FLEET_*` variables. */
export class Fleet extends TieredDirs {
  /**
   * Build from injected roots, such as the ones a nitro server arm reads from
   * `useRuntimeConfig()`.
   *
   * Throws `FleetError` with code `INVALID_KEY` unless `vendor` is a
   * reverse-DNS name.
   */
  constructor(vendor: string, bases: BaseDirs) {
    assertVendor(vendor)
    super(vendor, bases)
  }

  /**
   * Build from the environment, reading it exactly once.
   *
   * Throws `FleetError` when `vendor` is not a reverse-DNS name, or when a
   * base directory cannot be resolved; its `code` says why (see
   * `systemBaseDirs` in `@osdlc/tiered-dirs`).
   */
  static fromSystem({ vendor, ...opts }: FleetOptions): Fleet {
    assertVendor(vendor)
    return new Fleet(vendor, systemBaseDirs(opts))
  }

  /**
   * {@link Fleet.fromSystem} with the `xdg` table, for a CLI or developer
   * tool: `~/.config/<tool>` on macOS as on Linux.
   */
  static cli(opts: FleetOptions): Fleet {
    return Fleet.fromSystem({ ...opts, convention: 'xdg' })
  }
}
