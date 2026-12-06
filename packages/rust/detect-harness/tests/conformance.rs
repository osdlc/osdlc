//! Runs `packages/conformance/detect-harness/suite.json`, the cases this crate
//! and the TypeScript package `@osdlc/detect-harness` must agree on.
//!
//! The TypeScript package is the reference: its generator writes every case's
//! `expect` or `error`. File-system cases are virtual trees: `files`, `dirs`,
//! `links` and `executables` are written under a fresh temporary root, `<root>`
//! in any path or content stands for that root, and every string of the result
//! has the root written as `<root>` again. Parse errors are compared without
//! the parser's own words (`not valid JSON (...)` reads `not valid JSON`).
//! See the family README for each section.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ffi::OsString;
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};

use command_seam::{CommandResult, CommandRunner, RunOptions, StopReason};
use detect_harness::contract::{ProviderError, ProviderResult};
use detect_harness::frontmatter::{
    argument_hint_of, frontmatter_string, parse_frontmatter, split_frontmatter,
};
use detect_harness::model::{
    ControlPlaneOptions, HarnessModel, ReadPluginOptions, read_claude_control_plane, read_plugin,
    read_plugin_control_plane,
};
use detect_harness::read::hooks::{
    Origin, codex_hook_hash, codex_trust, parse_flat_hooks, parse_nested_hooks, snake_event,
};
use detect_harness::read::mcp::{mark_active, parse_codex_mcp, parse_json_mcp};
use detect_harness::read::redact::{redact_args, redact_url, string_record};
use detect_harness::{
    BuiltinHarness, DetectMode, DetectOptions, Env, HarnessProvider, LocationContext, McpServer,
    McpTransport, Platform, ProviderKind, Scope, builtin_providers, current, default_system_root,
    detect, harness_id, harness_of_command, locations, parse_version, process_record_path,
    resolve_base, resolve_bases, resolve_config_dir, resolve_locations, resolve_template,
    select_providers, which,
};
use regex::Regex;
use serde_json::{Map, Value, json};

const SUITE: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../conformance/detect-harness/suite.json"
));

type Json = Map<String, Value>;

/// A case's outcome: the value, or the error kind.
type Outcome = Result<Value, String>;

// ------------------------------------------------------------------ helpers

fn str_of<'a>(input: &'a Json, key: &str) -> Option<&'a str> {
    input.get(key).and_then(Value::as_str)
}

fn bool_of(input: &Json, key: &str) -> Option<bool> {
    input.get(key).and_then(Value::as_bool)
}

fn strings_of(input: &Json, key: &str) -> Option<Vec<String>> {
    input.get(key).and_then(Value::as_array).map(|items| {
        items
            .iter()
            .map(|v| v.as_str().expect("a string item").to_owned())
            .collect()
    })
}

fn env_of(value: Option<&Value>, sub: &dyn Fn(&str) -> String) -> Env {
    value
        .and_then(Value::as_object)
        .map(|m| {
            m.iter()
                .map(|(k, v)| (k.clone(), sub(v.as_str().expect("a string value"))))
                .collect()
        })
        .unwrap_or_default()
}

fn to_value<T: serde::Serialize>(value: &T) -> Value {
    serde_json::to_value(value).expect("serializes")
}

fn harness_of(input: &Json) -> BuiltinHarness {
    str_of(input, "harness")
        .expect("a harness")
        .parse()
        .expect("a built-in harness")
}

fn location_context(raw: Option<&Value>) -> LocationContext {
    let c = raw.and_then(Value::as_object).cloned().unwrap_or_default();
    LocationContext {
        home: str_of(&c, "home").map(str::to_owned),
        env: env_of(c.get("env"), &|s| s.to_owned()),
        platform: Some(Platform::from_name(
            str_of(&c, "platform").unwrap_or("linux"),
        )),
        system_root: str_of(&c, "systemRoot").map(str::to_owned),
        project_root: str_of(&c, "projectRoot").map(str::to_owned),
    }
}

/// A virtual tree written to disk.
struct Tree {
    _dir: tempfile::TempDir,
    root: String,
}

impl Tree {
    fn sub(&self, text: &str) -> String {
        text.replace("<root>", &self.root)
    }

    fn path(&self, rel: &str) -> std::path::PathBuf {
        Path::new(&self.root).join(rel)
    }
}

fn materialize(input: &Json) -> Tree {
    let dir = tempfile::Builder::new()
        .prefix("detect-harness-conformance-")
        .tempdir()
        .expect("a temporary folder");
    let root = std::fs::canonicalize(dir.path())
        .expect("a real path")
        .to_string_lossy()
        .into_owned();
    let tree = Tree { _dir: dir, root };
    let mut dirs = vec!["home", "project", "system", "bin"]
        .into_iter()
        .map(str::to_owned)
        .collect::<Vec<_>>();
    dirs.extend(strings_of(input, "dirs").unwrap_or_default());
    for d in dirs {
        std::fs::create_dir_all(tree.path(&d)).expect("a folder");
    }
    let files = input
        .get("files")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    for (rel, content) in &files {
        let path = tree.path(rel);
        std::fs::create_dir_all(path.parent().expect("a parent")).expect("a folder");
        std::fs::write(&path, tree.sub(content.as_str().expect("text content"))).expect("a file");
    }
    for rel in strings_of(input, "executables").unwrap_or_default() {
        let path = tree.path(&rel);
        std::fs::create_dir_all(path.parent().expect("a parent")).expect("a folder");
        if !files.contains_key(&rel) {
            std::fs::write(&path, "#!/bin/sh\necho \"tool 1.2.3\"\n").expect("a stub");
        }
        make_executable(&path);
    }
    if let Some(links) = input.get("links").and_then(Value::as_object) {
        for (rel, target) in links {
            let path = tree.path(rel);
            std::fs::create_dir_all(path.parent().expect("a parent")).expect("a folder");
            symlink(&tree.sub(target.as_str().expect("a target")), &path);
        }
    }
    tree
}

#[cfg(unix)]
fn make_executable(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).expect("chmod");
}

#[cfg(not(unix))]
fn make_executable(_path: &Path) {}

#[cfg(unix)]
fn symlink(target: &str, path: &Path) {
    std::os::unix::fs::symlink(target, path).expect("a link");
}

#[cfg(not(unix))]
fn symlink(_target: &str, _path: &Path) {
    panic!("links are written on unix only");
}

/// Every string in `value` (keys too) with `root` written as `<root>`, and parse
/// errors without the parser's words.
fn relativise(value: Value, root: &str) -> Value {
    static PARSE: OnceLock<Regex> = OnceLock::new();
    let parse = PARSE.get_or_init(|| {
        Regex::new(r"(?s)not valid (JSON|TOML) \(.*\)$").expect("the pattern compiles")
    });
    let text = |s: &str| {
        parse
            .replace(&s.replace(root, "<root>"), "not valid $1")
            .into_owned()
    };
    match value {
        Value::String(s) => Value::String(text(&s)),
        Value::Array(items) => {
            Value::Array(items.into_iter().map(|v| relativise(v, root)).collect())
        }
        Value::Object(map) => Value::Object(
            map.into_iter()
                .map(|(k, v)| (text(&k), relativise(v, root)))
                .collect(),
        ),
        other => other,
    }
}

// ------------------------------------------------------------------ detect

/// A provider described as data: a fixed result, or an error.
struct DataProvider {
    id: String,
    label: String,
    kind: ProviderKind,
    binary: Option<String>,
    app_bundles: Vec<String>,
    result: Option<Json>,
    error: Option<String>,
}

fn field<T: serde::de::DeserializeOwned>(result: &Json, key: &str) -> Option<T> {
    result
        .get(key)
        .map(|v| serde_json::from_value(v.clone()).expect("a report field"))
}

impl HarnessProvider for DataProvider {
    fn id(&self) -> &str {
        &self.id
    }
    fn label(&self) -> &str {
        &self.label
    }
    fn kind(&self) -> ProviderKind {
        self.kind
    }
    fn binary(&self) -> Option<&str> {
        self.binary.as_deref()
    }
    fn app_bundles(&self) -> &[String] {
        &self.app_bundles
    }
    fn collect(
        &self,
        _ctx: &detect_harness::ProviderContext,
    ) -> Result<ProviderResult, ProviderError> {
        if let Some(e) = &self.error {
            return Err(e.clone().into());
        }
        let r = self.result.clone().unwrap_or_default();
        Ok(ProviderResult {
            status: field(&r, "status"),
            config_dirs: field(&r, "configDirs"),
            sources: field(&r, "sources"),
            plugins: field(&r, "plugins"),
            marketplaces: field(&r, "marketplaces"),
            skills: field(&r, "skills"),
            commands: field(&r, "commands"),
            agents: field(&r, "agents"),
            hooks: field(&r, "hooks"),
            mcp_servers: field(&r, "mcpServers"),
            permissions: field(&r, "permissions"),
            instructions: field(&r, "instructions"),
            auth: field(&r, "auth"),
            diagnostics: field(&r, "diagnostics"),
        })
    }
}

fn data_provider(raw: &Json) -> Arc<dyn HarnessProvider> {
    Arc::new(DataProvider {
        id: str_of(raw, "id").expect("an id").to_owned(),
        label: str_of(raw, "label").expect("a label").to_owned(),
        kind: match str_of(raw, "kind") {
            Some("exec") => ProviderKind::Exec,
            _ => ProviderKind::Parse,
        },
        binary: str_of(raw, "binary").map(str::to_owned),
        app_bundles: strings_of(raw, "appBundles").unwrap_or_default(),
        result: raw.get("result").and_then(Value::as_object).cloned(),
        error: str_of(raw, "error").map(str::to_owned),
    })
}

/// Answers every run with the case's `runner` result, and records the calls.
struct ScriptedRunner {
    binary: String,
    answer: Json,
    calls: Arc<Mutex<Vec<Value>>>,
}

impl CommandRunner for ScriptedRunner {
    fn run(&self, args: &[OsString], opts: &RunOptions) -> CommandResult {
        self.calls.lock().expect("the calls").push(json!({
            "binary": self.binary,
            "args": args.iter().map(|a| a.to_string_lossy().into_owned()).collect::<Vec<_>>(),
            "cwd": opts.cwd.as_ref().map(|c| c.to_string_lossy().into_owned()),
        }));
        let code = self
            .answer
            .get("exitCode")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let base = if bool_of(&self.answer, "neverExited") == Some(true) {
            CommandResult::stopped(StopReason::Timeout)
        } else {
            CommandResult::exited(i32::try_from(code).expect("an exit code"))
        };
        base.stdout(
            str_of(&self.answer, "stdout")
                .unwrap_or("")
                .as_bytes()
                .to_vec(),
        )
        .stderr(
            str_of(&self.answer, "stderr")
                .unwrap_or("")
                .as_bytes()
                .to_vec(),
        )
    }
}

fn run_detect(input: &Json) -> Outcome {
    let tree = materialize(input);
    let opts = input
        .get("options")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let mut env: Env = BTreeMap::new();
    env.insert("PATH".into(), format!("{}/bin", tree.root));
    env.extend(env_of(opts.get("env"), &|s| tree.sub(s)));
    let sub_or = |key: &str, fallback: &str| tree.sub(str_of(&opts, key).unwrap_or(fallback));
    let mut options = DetectOptions {
        project_root: Some(sub_or("projectRoot", "<root>/project")),
        home: Some(sub_or("home", "<root>/home")),
        system_root: Some(sub_or("systemRoot", "<root>/system")),
        platform: Some(Platform::from_name(
            str_of(&opts, "platform").unwrap_or("linux"),
        )),
        env: Some(env),
        mode: match str_of(&opts, "mode") {
            Some("project") => DetectMode::Project,
            _ => DetectMode::Full,
        },
        only: strings_of(&opts, "only"),
        exclude: strings_of(&opts, "exclude"),
        binaries: opts
            .get("binaries")
            .and_then(Value::as_object)
            .map(|m| {
                m.iter()
                    .map(|(k, v)| (k.clone(), v.as_str().expect("a binary").to_owned()))
                    .collect::<HashMap<_, _>>()
            })
            .unwrap_or_default(),
        allow_exec: bool_of(&opts, "allowExec").unwrap_or(false),
        read_contents: bool_of(&opts, "readContents").unwrap_or(false),
        include_values: bool_of(&opts, "includeValues").unwrap_or(false),
        ..DetectOptions::default()
    };
    if let Some(Value::Array(raw)) = input.get("providers") {
        let own = raw
            .iter()
            .map(|p| data_provider(p.as_object().expect("a provider")));
        let mut providers = if bool_of(input, "builtins") == Some(true) {
            builtin_providers()
        } else {
            Vec::new()
        };
        providers.extend(own);
        options.providers = Some(providers);
    }
    if let Some(message) = str_of(input, "whichError") {
        let message = message.to_owned();
        options.which = Some(Arc::new(move |_: &str| Err(message.clone())));
    }
    let calls = Arc::new(Mutex::new(Vec::new()));
    let runner = input.get("runner").and_then(Value::as_object).cloned();
    if let Some(answer) = runner.clone() {
        let calls = Arc::clone(&calls);
        options.make_runner = Some(Arc::new(move |binary: &str| {
            Box::new(ScriptedRunner {
                binary: binary.to_owned(),
                answer: answer.clone(),
                calls: Arc::clone(&calls),
            }) as Box<dyn CommandRunner>
        }));
    }
    let mut catalog = to_value(&detect(&options));
    catalog
        .as_object_mut()
        .expect("an object")
        .remove("generatedAt");
    let mut out = json!({ "catalog": catalog });
    if runner.is_some() {
        out["calls"] = Value::Array(calls.lock().expect("the calls").clone());
    }
    Ok(relativise(out, &tree.root))
}

fn run_which(input: &Json) -> Outcome {
    let tree = materialize(input);
    let env = env_of(input.get("env"), &|s| tree.sub(s));
    let found = which(
        &tree.sub(str_of(input, "binary").expect("a binary")),
        &env,
        &Platform::from_name(str_of(input, "platform").unwrap_or("linux")),
    );
    Ok(relativise(to_value(&found), &tree.root))
}

fn in_tree(input: &Json, run: impl FnOnce(&str) -> Outcome) -> Outcome {
    let tree = materialize(input);
    let plugin = format!("{}/plugin", tree.root);
    run(&plugin).map(|v| relativise(v, &tree.root))
}

fn origin_of(input: &Json) -> Origin {
    let from = input
        .get("from")
        .and_then(Value::as_object)
        .expect("a from");
    Origin {
        scope: serde_json::from_value(from["scope"].clone()).expect("a scope"),
        origin: str_of(from, "origin").expect("an origin").to_owned(),
        source: str_of(from, "source").expect("a source").to_owned(),
    }
}

fn stub_server(raw: &Value) -> McpServer {
    let scope: Scope = serde_json::from_value(raw["scope"].clone()).expect("a scope");
    McpServer {
        name: raw["name"].as_str().expect("a name").to_owned(),
        transport: McpTransport::Stdio,
        command: None,
        args: Vec::new(),
        env: Default::default(),
        url: None,
        headers: Default::default(),
        scope,
        origin: scope.as_str().to_owned(),
        source: "/x".into(),
        active: raw["active"].as_bool().expect("active"),
    }
}

// ------------------------------------------------------------------ sections

fn location_error(e: &detect_harness::LocationError) -> String {
    e.kind().to_owned()
}

fn run(section: &str, input: &Json) -> Outcome {
    match section {
        "detect" => run_detect(input),
        "which" => run_which(input),
        "current" => Ok(to_value(&current(&env_of(input.get("env"), &|s| {
            s.to_owned()
        })))),
        "harness_id" => Ok(to_value(&harness_id(
            str_of(input, "name").expect("a name"),
        ))),
        "select_providers" => {
            let options = DetectOptions {
                only: strings_of(input, "only"),
                exclude: strings_of(input, "exclude"),
                ..DetectOptions::default()
            };
            Ok(to_value(
                &select_providers(&options)
                    .iter()
                    .map(|p| p.id().to_owned())
                    .collect::<Vec<_>>(),
            ))
        }
        "parse_version" => Ok(to_value(&parse_version(
            str_of(input, "text").expect("a text"),
        ))),
        "locations" => Ok(to_value(locations(harness_of(input)))),
        "default_system_root" => Ok(to_value(&default_system_root(
            &Platform::from_name(str_of(input, "platform").expect("a platform")),
            &env_of(input.get("env"), &|s| s.to_owned()),
        ))),
        "resolve_base" => resolve_base(
            harness_of(input),
            str_of(input, "name").expect("a name"),
            &location_context(input.get("ctx")),
        )
        .map(|v| to_value(&v))
        .map_err(|e| location_error(&e)),
        "resolve_bases" => resolve_bases(harness_of(input), &location_context(input.get("ctx")))
            .map(|v| to_value(&v))
            .map_err(|e| location_error(&e)),
        "resolve_config_dir" => Ok(to_value(&resolve_config_dir(
            harness_of(input),
            &location_context(input.get("ctx")),
        ))),
        "resolve_template" => {
            let harness = str_of(input, "harness").map(|h| h.parse().expect("a built-in harness"));
            resolve_template(
                harness,
                str_of(input, "template").expect("a template"),
                &location_context(input.get("ctx")),
            )
            .map(|v| to_value(&v))
            .map_err(|e| location_error(&e))
        }
        "resolve_locations" => {
            resolve_locations(harness_of(input), &location_context(input.get("ctx")))
                .map(|v| to_value(&v))
                .map_err(|e| location_error(&e))
        }
        "harness_of_command" => Ok(to_value(&harness_of_command(
            &strings_of(input, "argv").expect("argv"),
        ))),
        "process_record_path" => Ok(to_value(&process_record_path(
            harness_of(input),
            input
                .get("pid")
                .and_then(Value::as_u64)
                .and_then(|p| u32::try_from(p).ok())
                .expect("a pid"),
            &location_context(input.get("ctx")),
        ))),
        "redact_args" => Ok(to_value(&redact_args(
            &strings_of(input, "args").expect("args"),
        ))),
        "redact_url" => Ok(to_value(&redact_url(str_of(input, "url").expect("a url")))),
        "string_record" => Ok(to_value(&string_record(
            input.get("value"),
            bool_of(input, "redact").expect("redact"),
        ))),
        "parse_json_mcp" => Ok(to_value(&parse_json_mcp(
            input.get("value"),
            &origin_of(input),
            bool_of(input, "redact").unwrap_or(true),
        ))),
        "parse_codex_mcp" => Ok(to_value(&parse_codex_mcp(
            input.get("value"),
            &origin_of(input),
            bool_of(input, "redact").unwrap_or(true),
        ))),
        "mark_active" => {
            let servers = input["servers"]
                .as_array()
                .expect("servers")
                .iter()
                .map(stub_server)
                .collect();
            let out = mark_active(
                servers,
                |s| s.scope.rank(),
                bool_of(input, "inactiveClaims").unwrap_or(true),
            );
            Ok(to_value(&out.iter().map(|s| s.active).collect::<Vec<_>>()))
        }
        "parse_nested_hooks" => {
            let from = origin_of(input);
            let codex = input.get("codex").and_then(Value::as_object);
            let trust = codex.map(|c| {
                let state = c["state"].as_object().expect("a state").clone();
                let paths = strings_of(c, "paths").expect("paths");
                move |event: &str, g: usize, h: usize, group: &Json, hook: &Json| {
                    let keys: Vec<String> = paths
                        .iter()
                        .map(|p| format!("{p}:{}:{g}:{h}", snake_event(event)))
                        .collect();
                    codex_trust(&state, &keys, &codex_hook_hash(event, group, hook))
                }
            });
            Ok(to_value(&parse_nested_hooks(
                input.get("value"),
                &from,
                trust
                    .as_ref()
                    .map(|f| f as detect_harness::read::hooks::TrustOf<'_>),
            )))
        }
        "parse_flat_hooks" => Ok(to_value(&parse_flat_hooks(
            input.get("value"),
            &origin_of(input),
        ))),
        "snake_event" => Ok(to_value(&snake_event(
            str_of(input, "event").expect("an event"),
        ))),
        "codex_hook_hash" => Ok(to_value(&codex_hook_hash(
            str_of(input, "event").expect("an event"),
            input["group"].as_object().expect("a group"),
            input["hook"].as_object().expect("a hook"),
        ))),
        "codex_trust" => Ok(to_value(&codex_trust(
            input["state"].as_object().expect("a state"),
            &strings_of(input, "keys").expect("keys"),
            str_of(input, "hash").expect("a hash"),
        ))),
        "parse_frontmatter" => Ok(to_value(&parse_frontmatter(
            str_of(input, "text").expect("a text"),
        ))),
        "split_frontmatter" => {
            let (yaml, body) = split_frontmatter(str_of(input, "text").expect("a text"));
            Ok(json!([yaml, body]))
        }
        "argument_hint_of" => Ok(to_value(&argument_hint_of(
            input["fm"].as_object().expect("a front matter object"),
        ))),
        "frontmatter_string" => Ok(to_value(&frontmatter_string(input.get("value")))),
        "read_plugin" => in_tree(input, |root| {
            let opts = input
                .get("options")
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default();
            let options = ReadPluginOptions {
                include_values: bool_of(&opts, "includeValues").unwrap_or(false),
                documents_dir: str_of(&opts, "documentsDir").map(str::to_owned),
            };
            read_plugin(root, &options)
                .map(|m| to_value(&m))
                .map_err(|e| e.kind().to_owned())
        }),
        "control_plane" => in_tree(input, |root| {
            let options = ControlPlaneOptions {
                include_values: bool_of(input, "includeValues").unwrap_or(false),
            };
            Ok(match input.get("manifest").and_then(Value::as_object) {
                None => to_value(&read_claude_control_plane(root, options)),
                Some(manifest) => to_value(&read_plugin_control_plane(root, manifest, options)),
            })
        }),
        "model_parse" => serde_json::from_value::<HarnessModel>(input["model"].clone())
            .map_err(|_| "invalid_model".to_owned())
            .and_then(|m| {
                m.validate()
                    .map(|()| to_value(&m))
                    .map_err(|_| "invalid_model".to_owned())
            }),
        other => panic!("unknown section {other}"),
    }
}

/// The sections this implementation runs.
const SECTIONS: [&str; 33] = [
    "detect",
    "which",
    "current",
    "harness_id",
    "select_providers",
    "parse_version",
    "locations",
    "default_system_root",
    "resolve_base",
    "resolve_bases",
    "resolve_config_dir",
    "resolve_template",
    "resolve_locations",
    "harness_of_command",
    "process_record_path",
    "redact_args",
    "redact_url",
    "string_record",
    "parse_json_mcp",
    "parse_codex_mcp",
    "mark_active",
    "parse_nested_hooks",
    "parse_flat_hooks",
    "snake_event",
    "codex_hook_hash",
    "codex_trust",
    "parse_frontmatter",
    "split_frontmatter",
    "argument_hint_of",
    "frontmatter_string",
    "read_plugin",
    "control_plane",
    "model_parse",
];

/// Whether this crate runs `case` here: it names this host's platform or
/// none, and it has no `skip` for `rust`. A skip must give its reason.
fn runs_here(case: &Json) -> bool {
    if let Some(reason) = case.get("skip").and_then(|s| s.get("rust")) {
        let reason = reason.as_str().unwrap_or_default();
        assert!(!reason.trim().is_empty(), "a skip needs a reason");
        return false;
    }
    match case.get("platforms").and_then(Value::as_array) {
        None => true,
        Some(list) => list
            .iter()
            .any(|p| p.as_str() == Some(if cfg!(windows) { "windows" } else { "unix" })),
    }
}

#[test]
fn conformance_suite() {
    let suite: Value = serde_json::from_str(SUITE).expect("the suite is JSON");
    assert_eq!(suite["family"], "detect-harness");
    assert_eq!(suite["reference"], "ts");
    let sections = suite["sections"].as_object().expect("sections");
    let known: BTreeSet<&str> = SECTIONS.into_iter().collect();
    let given: BTreeSet<&str> = sections.keys().map(String::as_str).collect();
    assert_eq!(
        given, known,
        "the suite's sections are the ones this runner knows"
    );

    let mut failures = Vec::new();
    let mut ran = 0;
    for (name, section) in sections {
        for case in section["cases"].as_array().expect("cases") {
            let case = case.as_object().expect("a case");
            for key in case.keys() {
                assert!(
                    ["name", "input", "platforms", "skip", "expect", "error"]
                        .contains(&key.as_str()),
                    "unknown case key {key}"
                );
            }
            if !runs_here(case) {
                continue;
            }
            let label = format!("{name}: {}", case["name"].as_str().unwrap_or("?"));
            let input = case["input"].as_object().expect("an input");
            let got = run(name, input);
            let want = match case.get("error") {
                Some(e) => Err(e["kind"].as_str().expect("a kind").to_owned()),
                None => Ok(case.get("expect").cloned().unwrap_or(Value::Null)),
            };
            if got != want {
                failures.push(format!(
                    "{label}\n  want: {}\n  got:  {}",
                    serde_json::to_string(&want.map_err(|e| json!({ "error": e })))
                        .unwrap_or_default(),
                    serde_json::to_string(&got.map_err(|e| json!({ "error": e })))
                        .unwrap_or_default(),
                ));
            }
            ran += 1;
        }
    }
    assert!(ran > 0, "no case ran");
    assert!(
        failures.is_empty(),
        "{} of {ran} cases failed:\n{}",
        failures.len(),
        failures.join("\n")
    );
}
