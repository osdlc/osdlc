---
"@osdlc/story-harness": patch
---

Fixed: `story-shots --update` keeps the baselines of a story that the filter leaves out. It compared the prefixes with file names, so `--include my-card--wide-` deleted `my-card--wide--light.png`, the baseline of the story `my-card--wide`.

Fixed in `story-shots --walk` and `walkPage`:

- A stop's role and name are its own. A focusable element with no role, such as a scrolling `div`, was recorded with the role and name of its first child, and is now recorded with its tag and its label or text. A name with a colon and a space, a brace, or a slash at both ends is read whole, a name can come from more than one `aria-labelledby` id, and an `iframe` gets its title.
- Controls in shadow roots count as inside the dialog around them, slotted ones too, so the walk no longer ends early or misses the dialog. A modal dialog in a shadow root is found, the reverse order is checked when the last stop is in one, and an opener in one that gets focus back is recorded as restored. `interactive`, `pageBox`, `selector` and the focus indicator look past the shadow root too.
- A closed dialog that is kept in the page with `visibility: hidden` is not taken for an open one, and focus in a modal dialog opened over another is not an escape.
- A dialog that closes when focus leaves it is not checked for Escape. A native `<dialog>` that did so failed the walk, and any other was recorded as closed by Escape.

Fixed: under the fake clock, an error thrown in a `requestIdleCallback` callback is a page error, as one in a timer is, so `story-shots` fails the story.

Fixed: `longTasks` and `noLongTasks` count a long task that the browser has not handed to the observer yet. A task that ended just before the read was missed.

Fixed: `captureStories` in the flat layout names a story by its id when the prefix is the whole id. It wrote `.png`, or `--light.png` and `--dark.png` with several themes; those are now `<id>.png` and `<id>--<theme>.png`.

Fixed: `story-shots --a11y` and `--walk` write an empty report when the run broke before any story, in place of a second error, and `serveStatic` knows `.jpeg` files.

The docs now say that `parameters.screenshot.skip` covers every mode, that `holdKey` sends whole presses, that `STORY_PERF_RUN` is kept when it is set, and what the walk's `escaped` counts.
