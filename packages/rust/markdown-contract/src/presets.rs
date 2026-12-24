//! Shorthands for common contract shapes: the two usual level options, body grammars
//! built from them, and an optional section. The TypeScript package's `presets.ts`.
//!
//! ```
//! use markdown_contract::{Contract, STRICT, optional_section, section, strict_body, validate};
//!
//! let contract = Contract::new().body(strict_body(vec![section("Goal"), optional_section("Notes")]));
//! let findings = validate("## Goal\n\n## Extra\n", &contract, "task.md");
//! assert_eq!(findings[0].id, "structure/section-unknown");
//! assert_eq!(strict_body(vec![]).opts, STRICT);
//! ```

use crate::contract::{
    LevelOpts, Order, SectionOpts, SectionSeq, Spec, optional, section, section_with, sections,
};

/// Level options for a body in any order that allows undeclared sections.
pub const LENIENT: LevelOpts = LevelOpts {
    order: Order::None,
    allow_unknown: true,
};

/// Level options for a body in strict order with no undeclared sections.
pub const STRICT: LevelOpts = LevelOpts {
    order: Order::Strict,
    allow_unknown: false,
};

/// A body grammar in any order that allows undeclared sections:
/// `sections(LENIENT, specs)`.
pub fn lenient_body(specs: Vec<Spec>) -> SectionSeq {
    sections(LENIENT, specs)
}

/// A body grammar in strict order with no undeclared sections: `sections(STRICT, specs)`.
pub fn strict_body(specs: Vec<Spec>) -> SectionSeq {
    sections(STRICT, specs)
}

/// An optional section: `optional(section(name))`.
pub fn optional_section(name: impl Into<String>) -> Spec {
    optional(section(name))
}

/// An optional section with options: `optional(section_with(name, opts))`.
pub fn optional_section_with(name: impl Into<String>, opts: SectionOpts) -> Spec {
    optional(section_with(name, opts))
}

#[cfg(test)]
mod tests {
    use super::*;

    // Ported from the TypeScript package's tests/core/presets.test.ts.

    #[test]
    fn the_level_presets_are_the_two_usual_combinations() {
        assert_eq!(
            LENIENT,
            LevelOpts {
                order: Order::None,
                allow_unknown: true
            }
        );
        assert_eq!(LENIENT, LevelOpts::default());
        assert_eq!(
            STRICT,
            LevelOpts {
                order: Order::Strict,
                allow_unknown: false
            }
        );
    }

    #[test]
    fn the_body_shorthands_take_their_preset() {
        let lenient = lenient_body(vec![section("Goal")]);
        assert_eq!(lenient.opts, LENIENT);
        assert_eq!(lenient.specs.len(), 1);
        assert_eq!(strict_body(vec![section("Goal")]).opts, STRICT);
    }

    #[test]
    fn optional_section_wraps_a_section() {
        let Spec::Optional(inner) = optional_section("Notes") else {
            panic!("not optional")
        };
        let Spec::Section(spec) = *inner else {
            panic!("not a section")
        };
        assert_eq!(spec.names, ["Notes"]);
        assert!(spec.opts.is_none());

        let opts = SectionOpts {
            anchor: Some("why".into()),
            ..SectionOpts::default()
        };
        let Spec::Optional(inner) = optional_section_with("Why", opts) else {
            panic!("not optional")
        };
        let Spec::Section(spec) = *inner else {
            panic!("not a section")
        };
        assert_eq!(spec.opts.unwrap().anchor.as_deref(), Some("why"));
    }
}
