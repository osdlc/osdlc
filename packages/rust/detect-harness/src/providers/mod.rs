//! The built-in providers, one per [`crate::BUILTIN_HARNESSES`] id.

use std::sync::Arc;

use crate::contract::HarnessProvider;
use crate::harnesses::BuiltinHarness;
use crate::locations::locations;

mod basic;
mod claude;
mod codex;
mod cursor;

/// A built-in provider: the id, label, binary and app bundles of its
/// location table entry, and its reader.
struct Builtin {
    harness: BuiltinHarness,
    collect: fn(&crate::contract::ProviderContext) -> crate::contract::ProviderResult,
}

impl HarnessProvider for Builtin {
    fn id(&self) -> &str {
        self.harness.as_str()
    }
    fn label(&self) -> &str {
        &locations(self.harness).label
    }
    fn binary(&self) -> Option<&str> {
        Some(&locations(self.harness).binary)
    }
    fn app_bundles(&self) -> &[String] {
        &locations(self.harness).app_bundles
    }
    fn collect(
        &self,
        ctx: &crate::contract::ProviderContext,
    ) -> Result<crate::contract::ProviderResult, crate::contract::ProviderError> {
        Ok((self.collect)(ctx))
    }
}

/// The provider for one built-in harness.
pub fn builtin_provider(harness: BuiltinHarness) -> Arc<dyn HarnessProvider> {
    let collect = match harness {
        BuiltinHarness::Claude => claude::collect,
        BuiltinHarness::Codex => codex::collect,
        BuiltinHarness::Cursor => cursor::collect,
        BuiltinHarness::Opencode => basic::opencode,
        BuiltinHarness::Pi => basic::pi,
        BuiltinHarness::Antigravity => basic::antigravity,
        BuiltinHarness::Grok => basic::grok,
    };
    Arc::new(Builtin { harness, collect })
}

/// The providers [`crate::detect`] uses by default, one per built-in
/// harness, in report order.
pub fn builtin_providers() -> Vec<Arc<dyn HarnessProvider>> {
    crate::harnesses::BUILTIN_HARNESSES
        .into_iter()
        .map(builtin_provider)
        .collect()
}
