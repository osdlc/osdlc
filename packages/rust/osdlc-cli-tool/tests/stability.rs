//! The `**Experimental.**` markers stay out of the published schemas. That the
//! markers and the README name the same items is `pnpm run check:crates`.

const MARKER: &str = "**Experimental.**";

#[test]
fn the_marker_stays_out_of_the_published_schemas() {
    for schema in [
        cli_tool::payload_schema::<cli_tool::HelpReport>(),
        cli_tool::payload_schema::<cli_tool::SchemaReport>(),
    ] {
        assert!(!schema.to_string().contains(MARKER), "{schema:#}");
    }
}
