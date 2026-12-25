# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.1](https://github.com/osdlc/osdlc/compare/idle-guard/v0.1.0...idle-guard/v0.1.1) - 2026-12-25

### Other

- no shutdown under work a job hands to a source, and a drain that keeps its cap

### Added

- idle-guard: an idle-exit guard for a long-running server, with a registry of busy reasons, an idle timer on an injectable clock, a tower layer that holds a token for every request, and a shutdown routine that drains and flushes before the caller exits.

### Fixed

- `commit_shutdown` could say yes while a source was busy, when a job dropped its token just after the source had been asked. `run_until_idle` then flushed and returned under that work.
- `run_until_idle` keeps to `drain_cap` when the shutdown had already begun. With a source that stayed busy, it answered requests with 503 for as long as that lasted.
- `Status::idle_for` and `idle_for()` are zero while a token is held. They kept counting from the last request or finished job.
- The size hint of an event stream's body is no longer exact, since `stream_cap` may cut the body, and it is zero once cut. A server that sends an exact hint as `Content-Length` would have sent less than it promised. A `Content-Length` header the wrapped service sets itself is passed on as before.
