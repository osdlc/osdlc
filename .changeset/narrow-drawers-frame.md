---
'@osdlc/app-frame': minor
---

Added: in a window narrower than 900 pixels, such as half of an iPad, the side panes fold and open over the page as drawers. They close on a tap outside, on Escape and after a navigation. When the window is wide again the panes are as the user left them. `useNarrowWindow` and `closePaneDrawer` let a page take part. The layout also keeps clear of the safe areas, and the layer sets `viewport-fit=cover`.
