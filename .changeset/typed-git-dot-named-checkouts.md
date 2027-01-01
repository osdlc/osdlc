---
'@osdlc/typed-git': patch
'@osdlc/ecosystem': patch
'@osdlc/repo-cleaner': patch
'@osdlc/workstation-cleaner': patch
---

Fixed: `discoverCheckouts` and `scanForCheckouts` find a checkout whose folder name starts with a dot, such as a clone of an owner's `.github` repository. Dot-named folders that are not checkouts are still not entered. A scan of a home folder now also finds clones such as `~/.oh-my-zsh`. The locator in `@osdlc/ecosystem`, a directory target of `@osdlc/repo-cleaner` and the checkout search of `@osdlc/workstation-cleaner` find them too.
