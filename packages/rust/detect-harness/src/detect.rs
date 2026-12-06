//! [`detect`]: run the providers and assemble the [`HarnessCatalog`].
//!
//! Every call reads afresh; nothing is cached between calls. A provider that
//! fails becomes an `error` report without losing the others.
//!
//! The install probe is done here, not by the provider: the declared binary
//! is looked up on `PATH` (no subprocess), then the app bundles are checked.
//! Only with `allow_exec` does it run `<binary> --version`, for at most 3
//! seconds.

use std::collections::HashSet;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use command_seam::{CommandRunner, RunOptions, SpawnRunner, ran};
use regex::Regex;

use crate::contract::{
    ContextArgs, DetectOptions, HarnessProvider, ProviderContext, ProviderKind, RunnerFactory,
    WhichFn,
};
use crate::current::process_env;
use crate::harnesses::harness_id;
use crate::locations::{default_system_root, resolve_template};
use crate::path;
use crate::platform::Platform;
use crate::providers::builtin_providers;
use crate::read::auth::unknown_auth;
use crate::read::sources::location_context;
use crate::report::{
    DetectMode, Diagnostic, HarnessCatalog, HarnessReport, Install, InstallHow, Permissions,
    ReportStatus, Severity, SourceStatus,
};

/// How long `--version` may take before the install is reported without a version.
const VERSION_TIMEOUT: Duration = Duration::from_secs(3);

/// The first semver-shaped token in `text` (`2.1.283`, `0.156.1-beta.2`), or `None`.
pub fn parse_version(text: &str) -> Option<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?").expect("the pattern compiles")
    });
    re.find(text).map(|m| m.as_str().to_owned())
}

/// The providers one call runs, after `only` and `exclude`.
pub fn select_providers(options: &DetectOptions) -> Vec<Arc<dyn HarnessProvider>> {
    let mut providers = options.providers.clone().unwrap_or_else(builtin_providers);
    if let Some(only) = &options.only {
        let wanted: HashSet<&str> = only.iter().map(String::as_str).collect();
        providers.retain(|p| wanted.contains(p.id()));
    }
    if let Some(exclude) = &options.exclude {
        let unwanted: HashSet<&str> = exclude.iter().map(String::as_str).collect();
        providers.retain(|p| !unwanted.contains(p.id()));
    }
    providers
}

fn not_probed(binary: Option<&str>) -> Install {
    Install {
        binary: binary.map(str::to_owned),
        probed: false,
        found: false,
        path: None,
        how: None,
        version: None,
    }
}

fn probe_install(
    ctx: &ProviderContext,
    provider: &dyn HarnessProvider,
    binary: Option<&str>,
) -> Result<Install, String> {
    if ctx.mode == DetectMode::Project {
        return Ok(not_probed(binary));
    }
    let none = Install {
        probed: true,
        ..not_probed(binary)
    };
    let on_path = match binary {
        Some(b) => ctx.which(b)?,
        None => None,
    };
    if let Some(on_path) = on_path {
        let found = Install {
            found: true,
            path: Some(on_path.clone()),
            how: Some(InstallHow::Path),
            ..none
        };
        if !ctx.allow_exec {
            return Ok(found);
        }
        let runner = ctx.runner(&on_path).map_err(|e| e.to_string())?;
        let opts = RunOptions::default()
            .cwd(&ctx.project_root)
            .timeout(VERSION_TIMEOUT)
            .process_group(&ctx.process_groups);
        let res = runner.run(&["--version".into()], &opts);
        let version = if ran(&res) {
            let out = res.stdout_lossy();
            let text = if out.is_empty() {
                res.stderr_lossy()
            } else {
                out
            };
            parse_version(&text)
        } else {
            None
        };
        return Ok(Install { version, ..found });
    }
    // A custom provider's templates may use `~`, `{system}` and `{project}`, not a harness base.
    let id = harness_id(provider.id());
    let lctx = location_context(ctx);
    for t in provider.app_bundles() {
        let p = resolve_template(id, t, &lctx).map_err(|e| e.to_string())?;
        if let Some(p) = p
            && ctx.is_directory(&p)
        {
            return Ok(Install {
                found: true,
                path: Some(p),
                how: Some(InstallHow::AppBundle),
                ..none
            });
        }
    }
    Ok(none)
}

fn empty_report(provider: &dyn HarnessProvider, install: Install) -> HarnessReport {
    HarnessReport {
        harness: provider.id().to_owned(),
        label: provider.label().to_owned(),
        status: ReportStatus::Absent,
        install,
        config_dirs: Vec::new(),
        sources: Vec::new(),
        plugins: Vec::new(),
        marketplaces: Vec::new(),
        skills: Vec::new(),
        commands: Vec::new(),
        agents: Vec::new(),
        hooks: Vec::new(),
        mcp_servers: Vec::new(),
        permissions: Permissions::default(),
        instructions: Vec::new(),
        auth: unknown_auth(),
        diagnostics: Vec::new(),
        skipped_for_exec: false,
    }
}

fn run_provider(
    shared: &ProviderContext,
    provider: &dyn HarnessProvider,
    options: &DetectOptions,
) -> HarnessReport {
    let ctx = shared.for_harness(provider.id());
    let binary = options
        .binaries
        .get(provider.id())
        .map(String::as_str)
        .or_else(|| provider.binary());
    // A failed probe is reported, and the files are still read.
    let mut probe_notes = Vec::new();
    let install = match probe_install(&ctx, provider, binary) {
        Ok(install) => install,
        Err(e) => {
            probe_notes.push(Diagnostic::warning(
                format!("install probe failed: {e}"),
                None,
            ));
            Install {
                probed: true,
                ..not_probed(binary)
            }
        }
    };
    let mut report = empty_report(provider, install);
    report.diagnostics.clone_from(&probe_notes);

    if provider.kind() == ProviderKind::Exec && !ctx.allow_exec {
        report.skipped_for_exec = true;
        report.diagnostics.push(Diagnostic {
            severity: Severity::Info,
            message: format!(
                "{} needs to run a program; run with allowExec to include it",
                provider.id()
            ),
            source: None,
        });
        return report;
    }

    match provider.collect(&ctx) {
        Ok(result) => {
            macro_rules! take {
                ($($field:ident),*) => {
                    $(if let Some(v) = result.$field { report.$field = v; })*
                };
            }
            take!(
                config_dirs,
                sources,
                plugins,
                marketplaces,
                skills,
                commands,
                agents,
                hooks,
                mcp_servers,
                permissions,
                instructions,
                auth
            );
            report
                .diagnostics
                .extend(result.diagnostics.unwrap_or_default());
            report.status = match result.status {
                Some(status) => status,
                None => {
                    let found = report.install.found
                        || report.config_dirs.iter().any(|d| d.exists)
                        || report
                            .sources
                            .iter()
                            .any(|s| s.status == SourceStatus::Parsed);
                    if found {
                        ReportStatus::Ok
                    } else {
                        ReportStatus::Absent
                    }
                }
            };
            report
        }
        Err(e) => {
            report.status = ReportStatus::Error;
            report.diagnostics.push(Diagnostic {
                severity: Severity::Error,
                message: e.to_string(),
                source: None,
            });
            report
        }
    }
}

/// `given`, made absolute, else the host's home folder:
/// `tiered_dirs::home_dir`, `HOME` (`USERPROFILE` on Windows) when it is
/// absolute, else the OS account's home. `None` when there is none, which
/// leaves home-based paths unresolved.
fn home_folder(given: Option<&str>) -> Option<String> {
    match given {
        Some(g) => Some(path::resolve(g)),
        None => tiered_dirs::home_dir().map(|h| h.to_string_lossy().into_owned()),
    }
}

/// Milliseconds since the epoch as an ISO 8601 UTC time, as JavaScript's
/// `Date.prototype.toISOString` writes it.
pub(crate) fn iso_time(time: SystemTime) -> String {
    let ms = time.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis());
    let ms = i64::try_from(ms).unwrap_or(i64::MAX);
    let days = ms.div_euclid(86_400_000);
    let rem = ms.rem_euclid(86_400_000);
    // Howard Hinnant's civil-from-days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3_600_000,
        rem / 60_000 % 60,
        rem / 1000 % 60,
        rem % 1000
    )
}

/// Detect the harnesses on this machine and in this project.
///
/// Read-only: nothing is written, and nothing is run unless `allow_exec` is
/// set. MCP secret values (`env`, headers, URL credentials, secret-looking
/// `args`) are redacted unless `include_values` is set.
///
/// Synchronous: the providers run one after the other, and the
/// `--version` probe blocks for at most 3 seconds per harness.
pub fn detect(options: &DetectOptions) -> HarnessCatalog {
    let mode = options.mode;
    let env = options.env.clone().unwrap_or_else(process_env);
    let platform = options.platform.clone().unwrap_or_else(Platform::current);
    let project_root = path::resolve(options.project_root.as_deref().unwrap_or("."));
    let home = match mode {
        DetectMode::Project => None,
        DetectMode::Full => home_folder(options.home.as_deref()),
    };
    let which: WhichFn = options.which.clone().unwrap_or_else(|| {
        let env = env.clone();
        let platform = platform.clone();
        Arc::new(move |binary: &str| Ok(crate::which::which(binary, &env, &platform)))
    });
    // `--version` runs in the project, so the binary is the absolute path `which` found.
    let make_runner: RunnerFactory = options.make_runner.clone().unwrap_or_else(|| {
        Arc::new(|binary: &str| Box::new(SpawnRunner::new(binary)) as Box<dyn CommandRunner>)
    });
    let ctx = ProviderContext::new(ContextArgs {
        project_root: project_root.clone(),
        home: home.clone(),
        system_root: options
            .system_root
            .clone()
            .unwrap_or_else(|| default_system_root(&platform, &env)),
        env,
        platform,
        mode,
        allow_exec: options.allow_exec,
        read_contents: options.read_contents,
        include_values: options.include_values,
        which,
        make_runner,
        process_groups: options.process_groups.clone().unwrap_or_default(),
    });

    let reports = select_providers(options)
        .iter()
        .map(|p| run_provider(&ctx, p.as_ref(), options))
        .collect();
    HarnessCatalog {
        generated_at: iso_time(SystemTime::now()),
        project_root,
        home,
        mode,
        allow_exec: options.allow_exec,
        reports,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn iso_time_matches_javascript() {
        let t = UNIX_EPOCH + Duration::from_millis(1_767_225_600_123);
        assert_eq!(iso_time(t), "2026-01-01T00:00:00.123Z");
        assert_eq!(iso_time(UNIX_EPOCH), "1970-01-01T00:00:00.000Z");
        let leap = UNIX_EPOCH + Duration::from_millis(951_782_400_000);
        assert_eq!(iso_time(leap), "2000-02-29T00:00:00.000Z");
    }
}
