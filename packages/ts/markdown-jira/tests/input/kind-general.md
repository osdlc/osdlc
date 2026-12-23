## Summary

This PR moves widgets to version 2.0 of its HTTP client. Nothing changes for users.

1. **The HTTP client is on 2.0.** Version 1 no longer gets security fixes.
2. **Request timeouts are set in one place.** Each call used to set its own.

## Other changes

- Removes the unused `retry` helper.

## Checks

`cargo test -p widgets` and `cargo clippy -- -D warnings`, clean.

## References

- [HTTP client 2.0 release notes](https://example.com/http-client/2.0): the changes this follows.
