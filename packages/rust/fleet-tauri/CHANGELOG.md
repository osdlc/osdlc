# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

First release. The Tauri arm of the fleet path SDK: `AppDirs` resolves the vendor
and suite directories and the per-product directory from a Tauri `App` handle and
a vendor, and `exit_on_setup_error` reports a failed `setup` and exits 1. `AppDirs` is
behind the `tauri` feature, which is off by default.
