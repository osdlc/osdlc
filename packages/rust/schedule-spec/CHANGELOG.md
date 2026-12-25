# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.1](https://github.com/osdlc/osdlc/compare/schedule-spec/v0.1.0...schedule-spec/v0.1.1) - 2026-12-25

### Other

- run the newest ten under `All` after a gap, and refuse an empty cron field

### Added

- schedule-spec, a crate for schedule math: a cron in a time zone or a fixed interval, its next occurrence, and a plan for occurrences missed while nothing was running.
