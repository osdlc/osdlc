---
"@osdlc/markdown-vault-astro": minor
---

**Breaking:** the transform leaves out a symlink that leads out of the vault, or to a dot file or dot folder in it. It published what the link led to. Set `symlinks: follow` in the config for the old behaviour. A collection's `vaultDir` and `assets.vaultDir` may still be symlinks out of the vault, and a link into such a folder still counts.
