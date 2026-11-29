---
"@osdlc/workstation-cleaner": patch
---

The plan summary in `report` and `serve` ("What a plain `clean` would delete") is one table: each plugin with its items, size and the cost of deleting its rows. A plugin whose rows have more than one cost shows each with its count and size. One line under it gives the totals by cost. Before, a separate cost table sat beside the plugin table and its rows read as the plugins' costs.
