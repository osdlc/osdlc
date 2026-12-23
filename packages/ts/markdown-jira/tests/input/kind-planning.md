## Summary

This PR adds a task for exporting widgets to a file.

1. **A new task, `docs/tasks/widget-export.md`.** It is ready to pick up.

## Goal

Let users keep a copy of their widgets outside the database.

## Scope

- In: a `widgets export <path>` command that writes JSON.
- Out: import, and formats other than JSON.

## AC

- [ ] `widgets export <path>` writes every widget as JSON.
- [ ] An existing file is kept unless `--force` is passed.

## Open questions

- Should the export include deleted widgets?

## References

- [acme/widgets#40](https://github.com/acme/widgets/issues/40): the request this plans.
