# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- idle-guard: an idle-exit guard for a long-running server, with a registry of busy reasons, an idle timer on an injectable clock, a tower layer that holds a token for every request, and a shutdown routine that drains and flushes before the caller exits.
