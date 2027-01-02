# @osdlc/cron-slots

## [0.1.0] - 2026-12-28

First release. Moved out of the sdlc CLI.

- `parseCron`, `nextSlot` and `prevSlot` read a five-field cron expression and find its slots in a
  time zone, with daylight saving handled.
- `due` decides whether a job should run now, wait, or skip a slot it is too late for.
- `describeCron` puts common expressions into plain English.
- `assertZone` refuses a time zone name the runtime does not know.
