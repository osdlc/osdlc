//! What the shared suite cannot say as data: the provider context's
//! memoized reads and project-mode wall, a custom provider, stopping the
//! `--version` run, and the report's JSON round trip.

#![cfg(unix)]

use std::collections::BTreeMap;
use std::os::unix::fs::PermissionsExt;
use std::sync::Arc;
use std::time::{Duration, Instant};

use command_seam::ProcessGroups;
use detect_harness::contract::{ProviderError, ProviderResult};
use detect_harness::{
    DetectMode, DetectOptions, HarnessCatalog, HarnessProvider, JsonRead, Platform,
    ProviderContext, ReportStatus, detect,
};

struct Fixture {
    _dir: tempfile::TempDir,
    root: String,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().expect("a temporary folder");
        let root = std::fs::canonicalize(dir.path())
            .expect("a real path")
            .to_string_lossy()
            .into_owned();
        for d in ["home", "project", "system", "bin"] {
            std::fs::create_dir_all(format!("{root}/{d}")).expect("a folder");
        }
        Self { _dir: dir, root }
    }

    fn write(&self, rel: &str, content: &str) -> String {
        let path = format!("{}/{rel}", self.root);
        std::fs::create_dir_all(std::path::Path::new(&path).parent().expect("a parent"))
            .expect("a folder");
        std::fs::write(&path, content).expect("a file");
        path
    }

    fn options(&self) -> DetectOptions {
        DetectOptions {
            project_root: Some(format!("{}/project", self.root)),
            home: Some(format!("{}/home", self.root)),
            system_root: Some(format!("{}/system", self.root)),
            platform: Some(Platform::Linux),
            env: Some(BTreeMap::from([(
                "PATH".to_owned(),
                format!("{}/bin", self.root),
            )])),
            ..DetectOptions::default()
        }
    }
}

/// Reads one file twice through the context, changing it in between.
struct Probe {
    path: String,
    outside: String,
}

impl HarnessProvider for Probe {
    fn id(&self) -> &str {
        "probe"
    }
    fn label(&self) -> &str {
        "Probe"
    }
    fn collect(&self, ctx: &ProviderContext) -> Result<ProviderResult, ProviderError> {
        let first = ctx.read_text(&self.path);
        std::fs::write(&self.path, "changed").map_err(|e| Box::new(e) as ProviderError)?;
        let second = ctx.read_text(&self.path);
        if first != second {
            return Err("a read in one call is memoized".into());
        }
        let outside = ctx.read_json(&self.outside);
        let expected = match ctx.mode {
            DetectMode::Project => JsonRead::Absent,
            DetectMode::Full => JsonRead::Parsed(serde_json::Map::new()),
        };
        if outside != expected {
            return Err(format!("outside read: {outside:?}").into());
        }
        if ctx.runner("x").is_ok() != ctx.allow_exec {
            return Err("a runner needs allow_exec".into());
        }
        Ok(ProviderResult {
            status: Some(ReportStatus::Ok),
            ..ProviderResult::default()
        })
    }
}

#[test]
fn reads_are_memoized_and_project_mode_stays_in_the_project() {
    let f = Fixture::new();
    let path = f.write("project/notes.txt", "first");
    let outside = f.write("home/x.json", "{}");
    for mode in [DetectMode::Full, DetectMode::Project] {
        f.write("project/notes.txt", "first");
        let catalog = detect(&DetectOptions {
            mode,
            providers: Some(vec![Arc::new(Probe {
                path: path.clone(),
                outside: outside.clone(),
            })]),
            ..f.options()
        });
        let report = &catalog.reports[0];
        assert_eq!(report.status, ReportStatus::Ok, "{:?}", report.diagnostics);
    }
}

#[test]
fn a_stopped_process_group_ends_the_version_run() {
    let f = Fixture::new();
    let bin = f.write("bin/claude", "#!/bin/sh\nsleep 10\necho 9.9.9\n");
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).expect("chmod");
    let groups = ProcessGroups::new();
    groups.stop_all();
    let started = Instant::now();
    let catalog = detect(&DetectOptions {
        only: Some(vec!["claude".into()]),
        allow_exec: true,
        process_groups: Some(groups),
        ..f.options()
    });
    let install = &catalog.reports[0].install;
    assert!(install.found);
    assert_eq!(install.version, None);
    assert!(started.elapsed() < Duration::from_secs(5));
}

#[test]
fn the_catalog_round_trips_through_json() {
    let f = Fixture::new();
    f.write(
        "project/.mcp.json",
        r#"{"mcpServers":{"s":{"command":"c","env":{"B":"1","A":"2"}}}}"#,
    );
    f.write("home/.claude.json", r#"{"oauthAccount":{}}"#);
    f.write(
        "home/.codex/hooks.json",
        r#"{"hooks":{"Stop":[{"hooks":[{"command":"x","timeout":1.5}]}]}}"#,
    );
    let catalog = detect(&f.options());
    let text = serde_json::to_string(&catalog).expect("serializes");
    let back: HarnessCatalog = serde_json::from_str(&text).expect("deserializes");
    assert_eq!(back, catalog);
    // The env map keeps the file's order, and sign-in reads `true`.
    let claude = &catalog.reports[0];
    let env: Vec<&String> = claude.mcp_servers[0].env.keys().collect();
    assert_eq!(env, ["B", "A"]);
    let json = serde_json::to_value(claude).expect("serializes");
    assert_eq!(json["auth"]["signedIn"], true);
    assert_eq!(json["mcpServers"][0]["env"]["A"], "<redacted>");
}
