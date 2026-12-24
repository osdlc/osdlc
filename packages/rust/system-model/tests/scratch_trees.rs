//! Walk and graph cases written against scratch trees rather than the shared
//! `mini-repo` fixture, which the other cases read and which these must not change.

use std::fs;
use std::path::{Path, PathBuf};

use system_model::{
    ContainmentOptions, DependencyGraph, GraphOptions, ManifestInfo, SpecifierKind, WalkOptions,
    apply_containment, build_dependency_graph, walk_manifests,
};

/// A scratch directory removed on drop.
struct Tree(PathBuf);

impl Tree {
    fn new(label: &str, files: &[(&str, &str)]) -> Tree {
        let root =
            std::env::temp_dir().join(format!("system-model-{label}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        for (rel, body) in files {
            let path = root.join(rel);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, body).unwrap();
        }
        Tree(root)
    }

    fn path(&self) -> &Path {
        &self.0
    }

    fn walk(&self) -> Vec<ManifestInfo> {
        walk_manifests(self.path(), &WalkOptions::default())
    }
}

impl Drop for Tree {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn at<'a>(manifests: &'a [ManifestInfo], dir: &str) -> &'a ManifestInfo {
    manifests
        .iter()
        .find(|m| m.dir == dir)
        .unwrap_or_else(|| panic!("no manifest at dir \"{dir}\""))
}

fn edges(graph: &DependencyGraph) -> Vec<String> {
    graph
        .edges
        .iter()
        .map(|e| format!("{} -> {}", e.from, e.to))
        .collect()
}

#[test]
fn cargo_target_specific_dependency_tables_are_read() {
    let tree = Tree::new(
        "target-deps",
        &[
            (
                "a/Cargo.toml",
                "[package]\nname = \"a\"\n\n\
                 [target.'cfg(unix)'.dependencies]\nb = { path = \"../b\" }\n\n\
                 [target.'cfg(windows)'.dev-dependencies]\nc = \"1\"\n\n\
                 [target.x86_64-apple-darwin.build-dependencies]\nd = \"2\"\n",
            ),
            ("b/Cargo.toml", "[package]\nname = \"b\"\n"),
        ],
    );
    let manifests = tree.walk();
    let deps: Vec<(String, &str)> = at(&manifests, "a")
        .deps
        .iter()
        .map(|d| (d.name.clone(), d.kind.as_str()))
        .collect();
    assert_eq!(
        deps,
        vec![
            ("b".to_string(), "prod"),
            ("c".to_string(), "dev"),
            ("d".to_string(), "build"),
        ]
    );
    let graph = build_dependency_graph(&manifests, &GraphOptions::default());
    assert_eq!(edges(&graph), vec!["a -> b"]);
}

#[test]
fn npm_github_shorthand_is_not_a_registry_specifier() {
    let tree = Tree::new(
        "gh-shorthand",
        &[(
            "p/package.json",
            r#"{"name":"p","dependencies":{"gh":"user/repo","gh2":"user/repo#main","reg":"^1.0.0"}}"#,
        )],
    );
    let manifests = tree.walk();
    let kind = |name: &str| {
        at(&manifests, "p")
            .deps
            .iter()
            .find(|d| d.name == name)
            .unwrap()
            .specifier_kind
    };
    assert_eq!(kind("gh"), SpecifierKind::Other);
    assert_eq!(kind("gh2"), SpecifierKind::Other);
    assert_eq!(kind("reg"), SpecifierKind::Registry);
}

#[test]
fn an_empty_manifest_name_raises_no_collision_warning() {
    let tree = Tree::new(
        "empty-name",
        &[
            ("packages/a/package.json", r#"{"name":""}"#),
            ("packages/b/package.json", r#"{"name":""}"#),
        ],
    );
    let graph = build_dependency_graph(&tree.walk(), &GraphOptions::default());
    let ids: Vec<&str> = graph.nodes.iter().map(|n| n.id.as_str()).collect();
    assert_eq!(ids, vec!["packages/a", "packages/b"]);
    assert!(graph.warnings.is_empty(), "{:?}", graph.warnings);
}

#[test]
fn npm_alias_dependencies_resolve_to_the_real_package() {
    let tree = Tree::new(
        "npm-alias",
        &[
            ("a/package.json", r#"{"name":"lodash"}"#),
            ("b/package.json", r#"{"name":"real-pkg"}"#),
            ("c/package.json", r#"{"name":"@scope/real"}"#),
            (
                "app/package.json",
                r#"{"name":"app","dependencies":{"lodash":"npm:lodash-es@^4","alias":"npm:real-pkg@*","sc":"npm:@scope/real@^1","bare":"npm:@scope/real"}}"#,
            ),
        ],
    );
    let manifests = tree.walk();
    let app = at(&manifests, "app");
    let names: Vec<(&str, &str)> = app
        .deps
        .iter()
        .map(|d| (d.name.as_str(), d.specifier.as_str()))
        .collect();
    // In key order (alias, bare, lodash, sc), not document order.
    assert_eq!(
        names,
        vec![
            ("real-pkg", "npm:real-pkg@*"),
            ("@scope/real", "npm:@scope/real"),
            ("lodash-es", "npm:lodash-es@^4"),
            ("@scope/real", "npm:@scope/real@^1"),
        ]
    );
    let graph = build_dependency_graph(&manifests, &GraphOptions::default());
    assert_eq!(
        edges(&graph),
        vec![
            "app -> @scope/real",
            "app -> @scope/real",
            "app -> real-pkg"
        ]
    );
}

#[test]
fn cargo_publish_empty_array_is_private() {
    let tree = Tree::new(
        "publish-array",
        &[
            ("c/Cargo.toml", "[package]\nname = \"c\"\npublish = []\n"),
            (
                "d/Cargo.toml",
                "[package]\nname = \"d\"\npublish = [\"my-registry\"]\n",
            ),
        ],
    );
    let manifests = tree.walk();
    assert!(at(&manifests, "c").private);
    assert!(!at(&manifests, "d").private);
}

#[test]
fn workspace_inherited_deps_take_the_rename_from_workspace_dependencies() {
    let tree = Tree::new(
        "ws-rename",
        &[
            (
                "Cargo.toml",
                "[workspace]\nmembers = [\"b\", \"user\"]\n\n\
                 [workspace.dependencies]\nbee = { package = \"real-b\", path = \"b\" }\nplain = \"1\"\n",
            ),
            ("b/Cargo.toml", "[package]\nname = \"real-b\"\n"),
            (
                "user/Cargo.toml",
                "[package]\nname = \"user\"\n\n\
                 [dependencies]\nbee = { workspace = true }\nplain = { workspace = true }\n",
            ),
        ],
    );
    let manifests = tree.walk();
    let deps: Vec<(&str, SpecifierKind)> = at(&manifests, "user")
        .deps
        .iter()
        .map(|d| (d.name.as_str(), d.specifier_kind))
        .collect();
    assert_eq!(
        deps,
        vec![
            ("real-b", SpecifierKind::Workspace),
            ("plain", SpecifierKind::Workspace),
        ]
    );
    let graph = build_dependency_graph(&manifests, &GraphOptions::default());
    assert_eq!(edges(&graph), vec!["user -> real-b"]);
}

fn dep_names(m: &ManifestInfo) -> Vec<&str> {
    m.deps.iter().map(|d| d.name.as_str()).collect()
}

#[test]
fn a_package_json_that_starts_with_a_bom_is_read() {
    let tree = Tree::new("bom", &[("package.json", "\u{feff}{\"name\":\"a\"}")]);
    let manifests = tree.walk();
    assert_eq!(at(&manifests, "").error, None);
    assert_eq!(at(&manifests, "").name.as_deref(), Some("a"));
}

#[test]
fn a_cargo_toml_that_starts_with_a_bom_is_read() {
    let tree = Tree::new(
        "bom-toml",
        &[("Cargo.toml", "\u{feff}[package]\nname = \"a\"\n")],
    );
    let manifests = tree.walk();
    assert_eq!(at(&manifests, "").error, None);
    assert_eq!(at(&manifests, "").name.as_deref(), Some("a"));
}

#[test]
fn an_alias_whose_name_starts_with_a_multi_byte_letter_loses_its_range() {
    let tree = Tree::new(
        "alias-multi-byte",
        &[(
            "package.json",
            r#"{"dependencies":{"a":"npm:épkg@1","b":"workspace:épkg@*"}}"#,
        )],
    );
    assert_eq!(dep_names(at(&tree.walk(), "")), vec!["épkg", "épkg"]);
}

#[test]
fn a_pnpm_workspace_alias_goes_by_the_package_it_points_at() {
    let tree = Tree::new(
        "workspace-alias",
        &[
            ("foo/package.json", r#"{"name":"foo"}"#),
            ("ui/package.json", r#"{"name":"@acme/ui"}"#),
            (
                "app/package.json",
                r#"{"name":"app","dependencies":{"a":"workspace:foo@*","b":"workspace:@acme/ui@^","foo":"workspace:^","@acme/ui":"workspace:../ui","p":"workspace:../a@b","q":"workspace:packages/@acme/ui"}}"#,
            ),
        ],
    );
    let manifests = tree.walk();
    // In key order: @acme/ui, a, b, foo, p, q. A range or a path is no alias.
    assert_eq!(
        dep_names(at(&manifests, "app")),
        vec!["@acme/ui", "foo", "@acme/ui", "foo", "p", "q"]
    );
    assert!(
        at(&manifests, "app")
            .deps
            .iter()
            .all(|d| d.specifier_kind == SpecifierKind::Workspace)
    );
    let graph = build_dependency_graph(&manifests, &GraphOptions::default());
    assert_eq!(
        edges(&graph),
        vec![
            "app -> @acme/ui",
            "app -> @acme/ui",
            "app -> foo",
            "app -> foo"
        ]
    );
}

#[test]
fn a_yarn_npm_range_is_not_an_alias() {
    let tree = Tree::new(
        "npm-range",
        &[(
            "package.json",
            r#"{"dependencies":{"a":"npm:^4.17.0","b":"npm:4.17.21","c":"npm:>=1 <3","d":"npm:*","e":"npm:7zip","f":"npm:7zip@1","g":"npm:~2","h":"npm:4"}}"#,
        )],
    );
    assert_eq!(
        dep_names(at(&tree.walk(), "")),
        vec!["a", "b", "c", "d", "7zip", "7zip", "g", "h"]
    );
}

#[test]
fn publish_is_inherited_from_the_workspace_package_table() {
    let member =
        |name: &str| format!("[package]\nname = \"{name}\"\npublish = {{ workspace = true }}\n");
    let (a, b, c, d) = (member("a"), member("b"), member("c"), member("d"));
    let tree = Tree::new(
        "ws-publish",
        &[
            ("Cargo.toml", "[workspace.package]\npublish = false\n"),
            ("a/Cargo.toml", &a),
            ("own/Cargo.toml", "[package]\nname = \"own\"\n"),
            // The nearest `[workspace]` decides, its own package included.
            (
                "open/Cargo.toml",
                "[package]\nname = \"open\"\npublish.workspace = true\n\
                 [workspace.package]\npublish = [\"my-registry\"]\n",
            ),
            ("open/b/Cargo.toml", &b),
            ("none/Cargo.toml", "[workspace.package]\npublish = []\n"),
            ("none/c/Cargo.toml", &c),
            ("unset/Cargo.toml", "[workspace]\n"),
            ("unset/d/Cargo.toml", &d),
        ],
    );
    let manifests = tree.walk();
    let private: Vec<(&str, bool)> = manifests
        .iter()
        .filter(|m| m.name.is_some())
        .map(|m| (m.dir.as_str(), m.private))
        .collect();
    assert_eq!(
        private,
        vec![
            ("a", true),
            ("none/c", true),
            ("open", false),
            ("open/b", false),
            ("own", false),
            ("unset/d", false),
        ]
    );
}

#[test]
fn the_deprecated_project_table_is_read_as_package() {
    let tree = Tree::new(
        "project-table",
        &[
            (
                "Cargo.toml",
                "[project]\nname = \"old\"\nversion = \"0.1.0\"\npublish = false\n",
            ),
            (
                "both/Cargo.toml",
                "[project]\nname = \"old\"\n[package]\nname = \"new\"\n",
            ),
        ],
    );
    let manifests = tree.walk();
    let old = at(&manifests, "");
    assert_eq!(old.name.as_deref(), Some("old"));
    assert_eq!(old.version.as_deref(), Some("0.1.0"));
    assert!(old.private);
    assert_eq!(at(&manifests, "both").name.as_deref(), Some("new"));
}

/// `cargo test --features toml/preserve_order` is the run that can fail: without that
/// feature the parser sorts the tables itself.
#[test]
fn target_tables_are_read_in_sorted_key_order() {
    let tree = Tree::new(
        "target-order",
        &[(
            "Cargo.toml",
            "[target.'cfg(windows)'.dependencies]\nw = \"1\"\n\
             [target.'cfg(unix)'.dependencies]\nu = \"1\"\n",
        )],
    );
    assert_eq!(dep_names(at(&tree.walk(), "")), vec!["u", "w"]);
}

#[test]
fn the_nearest_workspace_gives_the_rename_its_own_included() {
    const INHERITS: &str = "[dependencies]\nbee = { workspace = true }\n";
    let crate_toml = |name: &str| format!("[package]\nname = \"{name}\"\n{INHERITS}");
    let (a, b, c) = (crate_toml("a"), crate_toml("b"), crate_toml("c"));
    let inner = format!(
        "{}[workspace.dependencies]\nbee = {{ package = \"nearer\", version = \"1\" }}\n",
        crate_toml("inner")
    );
    let tree = Tree::new(
        "nearest-workspace",
        &[
            (
                "Cargo.toml",
                "[workspace.dependencies]\nbee = { package = \"outer\", version = \"1\" }\n",
            ),
            ("a/Cargo.toml", &a),
            ("inner/Cargo.toml", &inner),
            ("inner/b/Cargo.toml", &b),
            // A nearer root without the rename ends the search: cargo reads one root.
            ("plain/Cargo.toml", "[workspace]\n"),
            ("plain/c/Cargo.toml", &c),
        ],
    );
    let manifests = tree.walk();
    assert_eq!(dep_names(at(&manifests, "a")), vec!["outer"]);
    assert_eq!(dep_names(at(&manifests, "inner")), vec!["nearer"]);
    assert_eq!(dep_names(at(&manifests, "inner/b")), vec!["nearer"]);
    assert_eq!(dep_names(at(&manifests, "plain/c")), vec!["bee"]);
}

#[test]
fn a_specifier_that_is_not_a_string_is_shown_as_its_json() {
    let tree = Tree::new(
        "non-string-specifier",
        &[(
            "package.json",
            r#"{"dependencies":{"a":{"version":"1"},"b":["x"],"c":null}}"#,
        )],
    );
    let manifests = tree.walk();
    let specifiers: Vec<&str> = at(&manifests, "")
        .deps
        .iter()
        .map(|d| d.specifier.as_str())
        .collect();
    assert_eq!(specifiers, vec![r#"{"version":"1"}"#, r#"["x"]"#, "null"]);
}

#[test]
fn a_relative_root_gives_absolute_manifest_paths() {
    let manifests = walk_manifests(Path::new("tests/mini-repo/crates"), &WalkOptions::default());
    assert_eq!(manifests.len(), 3);
    for m in &manifests {
        assert!(Path::new(&m.path).is_absolute(), "{}", m.path);
        assert!(Path::new(&m.path).is_file(), "{}", m.path);
    }
    assert_eq!(manifests[1].dir, "crate-one");
}

/// Reading a named pipe waits for a writer, so a walk that opened one would never return.
#[cfg(unix)]
#[test]
fn a_manifest_name_that_is_not_a_regular_file_is_skipped() {
    let tree = Tree::new("fifo", &[("a/package.json", r#"{"name":"a"}"#)]);
    let made = std::process::Command::new("mkfifo")
        .arg(tree.path().join("package.json"))
        .status()
        .unwrap();
    assert!(made.success());

    let root = tree.path().to_path_buf();
    let (done, walked) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = done.send(walk_manifests(&root, &WalkOptions::default()));
    });
    let manifests = walked
        .recv_timeout(std::time::Duration::from_secs(10))
        .expect("the walk opened the named pipe");
    let dirs: Vec<&str> = manifests.iter().map(|m| m.dir.as_str()).collect();
    assert_eq!(dirs, vec!["a"]);
}

/// Nothing checks a manifest's name, and a nameless one goes by its directory, so
/// either can spell an id that containment mints.
#[test]
fn a_manifest_cannot_take_a_synthetic_id() {
    let tree = Tree::new(
        "synthetic-ids",
        &[
            ("a/package.json", r#"{"name":"repo:root"}"#),
            (
                "b/package.json",
                r#"{"name":"external:node","dependencies":{"external:node":"1","repo:root":"1","external:rust":"1"}}"#,
            ),
        ],
    );
    let mut graph = build_dependency_graph(
        &tree.walk(),
        &GraphOptions {
            include_external: true,
        },
    );
    apply_containment(&mut graph, &ContainmentOptions::default());
    let ids: Vec<(&str, Option<&str>)> = graph
        .nodes
        .iter()
        .map(|n| (n.id.as_str(), n.parent.as_deref()))
        .collect();
    assert_eq!(
        ids,
        vec![
            ("repo:root", None),
            ("a", Some("repo:root")),
            ("b", Some("repo:root")),
            ("external:node", None),
            ("external:rust#external", Some("external:node")),
        ]
    );
    assert_eq!(
        graph.warnings,
        vec![
            "id collision: \"repo:root\" (a) already taken — using \"a\"",
            "id collision: \"external:node\" (b) already taken — using \"b\"",
        ]
    );
    assert_eq!(
        edges(&graph),
        vec!["b -> a", "b -> b", "b -> external:rust#external"]
    );
}

#[cfg(unix)]
#[test]
fn a_directory_cannot_take_an_external_groups_id() {
    let tree = Tree::new(
        "synthetic-dir",
        &[
            (
                "external:node/a/package.json",
                r#"{"dependencies":{"x":"1"}}"#,
            ),
            ("external:node/b/package.json", "{}"),
        ],
    );
    let mut graph = build_dependency_graph(
        &tree.walk(),
        &GraphOptions {
            include_external: true,
        },
    );
    apply_containment(&mut graph, &ContainmentOptions::default());
    let ids: Vec<&str> = graph.nodes.iter().map(|n| n.id.as_str()).collect();
    assert_eq!(
        ids,
        vec![
            "repo:root",
            "external:node/a",
            "external:node/b",
            "external:node#group",
            "external:node",
            "x",
        ]
    );
}
