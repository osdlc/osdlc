---
"@osdlc/code-host": patch
---

Fixed: on GitHub, `postComment`, `updateComment` and `listComments` go to the host of the clone. They went to gh's default host, the wrong one in a clone of a GitHub Enterprise repository. The first of them on an adapter asks gh for the clone's repository, which is two more `gh` runs, and needs a token that may use GraphQL, as the adapter's other calls do. Like those calls, they no longer follow `GH_REPO`. A test fake that answers the comment calls must answer those too, as `fakeGitHub` does.
