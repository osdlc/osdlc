---
'@osdlc/config-layers': minor
---

Edit JSON config files:

- `setPath` and `unsetPath` edit text that is a JSON object, and the result is JSON. They keep its indent, line ends, key order and the spacing of every other value. `setPath` used to throw on such text. `reconcileYaml` and the machine file's `migrate` gain the same. Removing the last key of a JSON object leaves `{}`, where it used to leave empty text. Start a new JSON file from `'{}\n'`.
- `machineConfigFile` takes a `path`, for a tool that has the file's path already, such as from `--config <file>`. No environment variable overrides it.
- The machine file's `write` throws, and writes nothing, when the file is not UTF-8 and the text holds the mark (`U+FFFD`) that `read` gives for what it cannot read. It used to save the mark over the original bytes.
- When the machine file is saved and its `.bak` cannot be written, the error says so.
