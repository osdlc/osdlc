---
"@osdlc/package-checks": minor
---

**Breaking:** Changed: `PackageChecksConfig` requires the settings `rustShared`, `rustTooling` and `rustReads`. Code that builds a whole config for `checkTsPackages` must set them, or start from `OSDLC` (`{ ...OSDLC, tsDir: 'libs' }`). `package-checks.json` files, `loadConfig` and `readConfig` are not affected.
