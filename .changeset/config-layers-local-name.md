---
"@osdlc/config-layers": minor
---

`ConfigFileSpec.localName` puts the personal overlay of a tool's default project file anywhere under the project root, such as `osdlc/.local/project.yaml` beside `osdlc/project.yaml`. Without it the overlay stays beside the project file, as before.

`parseYamlText` (experimental) reads YAML text by the loader's rules and returns its mapping, for a caller that has the text and no file.
