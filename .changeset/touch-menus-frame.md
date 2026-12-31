---
'@osdlc/app-frame': minor
---

Added: a long press by finger or pen opens the context menu that a right-click opens, for every element with a `contextmenu` handler that calls `preventDefault()`. A press that moves opens none, and a press in a field or an editor stays the browser's. On a touch screen the frame's own controls take a tap over 44 pixels, and the focus button of a scope card always shows.
