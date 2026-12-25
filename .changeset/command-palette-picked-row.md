---
"@osdlc/command-palette": minor
"@osdlc/ui": minor
---

Changed: which row of `useCommandPalette`, and so of `DsCommandPalette`, is active in three cases.

- A row the person moved to stays active when ranked rows change. With `filter: 'none'` or a ranker, results that arrived later used to move the active row back to the top, so Enter chose a row the person had not picked. Now a row reached by arrow key or pointer stays active wherever the new rows put it. A new query, another scope or reopening starts from the top hit again.
- A palette mounted already open starts on its first row. It used to have no active row, and Enter did nothing. An `activeKey` or `query` you pass in is kept. `DsCommandPalette` already did this.
- A finger that moves over a row, as when scrolling the list, no longer makes it active. A tap still chooses it.
