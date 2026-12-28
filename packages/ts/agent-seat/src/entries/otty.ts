/**
 * `@osdlc/agent-seat/otty`: the otty CLI's argv builders and reply parsers, without the host.
 */

export {
  ottyCaptureArgv,
  ottyCloseArgv,
  ottyCreateArgv,
  ottyFocusArgv,
  ottyListArgv,
  ottySendArgv,
  ottyTag,
  parseOttyPanes,
} from '../hosts/otty-argv.ts'
