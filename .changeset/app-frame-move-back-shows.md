---
"@osdlc/app-frame": minor
---

Fixed: "Move Back to Main Window" now shows the panel it returns. The region selects its tab and opens if it was collapsed while the panel was out. In a browser, a detached window that closes without its last message reaching the main window, as when its page crashes, no longer keeps its panel: the main window notices within about two seconds and takes the panel back. New: `ViewHost.onMovedBack`, and `windowClosed` in `ViewHostDeps`.
