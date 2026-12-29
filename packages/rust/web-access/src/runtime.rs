//! The sharing runtime an app embeds: load the stored config, start, stop or
//! rebind the server to match it, hold its tokens (read, full, and admin while
//! the config's `admin` and `admin_link` are on), pair devices, close the connections of a token it withdraws,
//! and report a status for the settings UI. The app supplies where the config lives
//! ([`ConfigStore`]) and its router; nothing here knows Tauri. The host's
//! interfaces, for a listen picker, are [`crate::interfaces`].

use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, OnceLock, PoisonError, RwLock, Weak};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use axum::Router;
use serde::Serialize;
use tokio::runtime::Handle;
use tokio::sync::Mutex;

use crate::config::{Listen, WebAccessConfig};
use crate::context::Grant;
use crate::devices::{Device, Devices, DevicesError, unix_now};
use crate::guard::{Tokens, TokensError};
use crate::pairing::{self, Pairing, PairingCode, PairingDesk};
use crate::serve::{ServeError, ServeOptions, ServerHandle, serve_with_pairing};
use crate::token::{self, Token, TokenError};

/// Where an app keeps its [`WebAccessConfig`].
pub trait ConfigStore: Send + Sync {
    /// The stored config; disabled when nothing is stored.
    ///
    /// # Errors
    ///
    /// A message for the status when the store cannot be read.
    fn load(&self) -> Result<WebAccessConfig, String>;
    /// Persist `cfg`.
    ///
    /// # Errors
    ///
    /// A message for the caller when the store cannot be written.
    fn save(&self, cfg: &WebAccessConfig) -> Result<(), String>;
}

/// Why a [`SharingRuntime`] call failed.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum RuntimeError {
    /// [`ConfigStore::load`] failed.
    #[error("web access config: {0}")]
    Config(String),
    /// [`ConfigStore::save`] failed.
    #[error("saving web access config: {0}")]
    Save(String),
    /// A token file could not be read or written, or holds something other
    /// than a token ([`TokenError::BadFile`]), so the server was not started.
    #[error("web-access token: {0}")]
    Token(#[from] TokenError),
    /// The same token is set for two grants, so the server was not started.
    /// Two token files, or a file and the override, hold the same text.
    #[error("web-access tokens: {0}")]
    Tokens(#[from] TokensError),
    /// The full token comes from an override, so it cannot be rotated.
    #[error("the full token is set by the environment and cannot be rotated")]
    TokenPinned,
    /// Admin access is off, so there is no admin token and no admin device.
    #[error("admin access is off")]
    AdminOff,
    /// [`WebAccessConfig::admin_link`] is off, so there is no admin token to
    /// rotate.
    #[error("the admin link is off, so there is no admin token to rotate")]
    AdminLinkOff,
    /// The server is not running, so no device can reach the pairing page.
    #[error("web access is not running, so no device can be paired by code")]
    NotRunning,
    /// The operating system's random source failed, so no code was made.
    #[error("making a pairing code: {0}")]
    Code(std::io::Error),
    /// The overriding full token is shorter than
    /// [`SharingRuntime::with_min_override_len`] allows beyond loopback.
    #[error(
        "the full token set by the environment is {len} characters; listening beyond loopback needs at least {min}"
    )]
    WeakToken {
        /// The override's length.
        len: usize,
        /// The shortest length allowed.
        min: usize,
    },
    /// The paired devices could not be read or changed.
    #[error(transparent)]
    Devices(#[from] DevicesError),
    /// The server did not start.
    #[error(transparent)]
    Serve(#[from] ServeError),
}

/// Share links by what they grant. Each carries its token in `?token=`.
#[derive(Clone, Default, PartialEq, Eq, Serialize)]
#[non_exhaustive]
pub struct ShareUrls {
    /// Links with the view-only token, one per reachable address.
    pub read: Vec<String>,
    /// Links with the full token, one per reachable address.
    pub full: Vec<String>,
    /// Empty unless [`WebAccessConfig::admin`] and
    /// [`WebAccessConfig::admin_link`] are both on. Under
    /// [`ServeOptions::admin_public_only`], one `https://` link per public
    /// name instead of one per reachable address.
    pub admin: Vec<String>,
}

/// The settings UI's view: the stored config plus the server's state.
/// `listen` keeps the crate's wire shape (`"loopback"`, `"allInterfaces"`,
/// `{"interfaces": [...]}`).
#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct WebAccessStatus {
    /// The stored `enabled` switch.
    pub enabled: bool,
    /// The stored listen setting.
    pub listen: Listen,
    /// The stored port (0 for any free port).
    pub port: u16,
    /// The stored `admin` switch, so the settings UI can show it while the
    /// server is off (the admin links exist only while it is running).
    pub admin: bool,
    /// The stored `admin_link` switch.
    pub admin_link: bool,
    /// Whether the server is running.
    pub running: bool,
    /// The share links of the running server; empty while it is not running.
    pub share_urls: ShareUrls,
    /// Why the server is not running, when it failed to start.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// `Debug` hides the token value in each link, so `{:?}` never prints a
/// credential.
impl std::fmt::Debug for ShareUrls {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let redact = |urls: &[String]| urls.iter().map(|u| redact_token(u)).collect::<Vec<_>>();
        f.debug_struct("ShareUrls")
            .field("read", &redact(&self.read))
            .field("full", &redact(&self.full))
            .field("admin", &redact(&self.admin))
            .finish()
    }
}

/// `Debug` shows every field. The links inside `share_urls` hide their token,
/// as in [`ShareUrls`].
impl std::fmt::Debug for WebAccessStatus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WebAccessStatus")
            .field("enabled", &self.enabled)
            .field("listen", &self.listen)
            .field("port", &self.port)
            .field("admin", &self.admin)
            .field("admin_link", &self.admin_link)
            .field("running", &self.running)
            .field("share_urls", &self.share_urls)
            .field("error", &self.error)
            .finish()
    }
}

impl WebAccessStatus {
    /// The status of `cfg` with no server running: no links and no error.
    /// For a settings surface to show before the runtime has reported, or in
    /// a test. The fields are public, so set any that differ.
    pub fn stopped(cfg: &WebAccessConfig) -> Self {
        Self {
            enabled: cfg.enabled,
            listen: cfg.listen.clone(),
            port: cfg.port,
            admin: cfg.admin,
            admin_link: cfg.admin_link,
            running: false,
            share_urls: ShareUrls::default(),
            error: None,
        }
    }

    /// This status with the token removed from every link, for a surface a
    /// remote peer can read: `read` and `full` hold the same plain links. A
    /// remote peer cannot manage sharing, so it is not told whether admin
    /// access is on (`admin` and `admin_link` false, no admin links).
    pub fn without_tokens(&self) -> Self {
        let plain: Vec<String> = self
            .share_urls
            .full
            .iter()
            .map(|u| strip_token(u))
            .collect();
        Self {
            admin: false,
            admin_link: false,
            share_urls: ShareUrls {
                read: plain.clone(),
                full: plain,
                admin: Vec::new(),
            },
            ..self.clone()
        }
    }
}

/// The running server; touched only under [`SharingRuntime::live`].
#[derive(Default)]
struct Live {
    server: Option<Running>,
}

/// A server and the config it was started for.
struct Running {
    handle: ServerHandle,
    cfg: WebAccessConfig,
}

/// How long a device that typed the right code waits for a change in flight.
/// Shorter than the grace period of [`ServerHandle::stop`].
const PAIR_WAIT: Duration = Duration::from_secs(1);

/// The tokens a config calls for; `admin` only while the config's `admin` and
/// `admin_link` are on.
struct ConfigTokens {
    full: Token,
    read: Token,
    admin: Option<Token>,
    set: Tokens,
}

/// What the last apply left behind, readable without the apply lock.
#[derive(Default)]
struct Snapshot {
    running: bool,
    share_urls: ShareUrls,
    error: Option<String>,
}

/// Owns the config store, the token files, the router factory and the running
/// server. `set`, `rotate` and `start_from_store` hold one lock from loading or
/// saving the config to finishing the apply, so the store and the server cannot
/// diverge. If the caller drops one partway on a Tokio runtime, the rest runs in
/// a task of its own. A handler of the shared app may call them: when that closes its own
/// connection, the change still happens. `status` never takes the lock: it reads
/// the config from the store and the rest from what the last apply left, so it
/// does not wait out a rebind.
pub struct SharingRuntime {
    store: Arc<dyn ConfigStore>,
    /// Holds the full token file (`web-access-token` unless renamed),
    /// `web-access-read-token` and, while the admin link is on,
    /// `web-access-admin-token`.
    token_dir: PathBuf,
    full_token_file: String,
    /// A full token set outside the files; wins over the file and is not rotatable.
    full_token_override: Option<Token>,
    /// Shortest `full_token_override` accepted on a bind beyond loopback.
    min_override_len: usize,
    /// Called once per start: a rebind builds a fresh router.
    build_router: Arc<dyn Fn() -> Router + Send + Sync>,
    options: ServeOptions,
    /// Read from `token_dir` when first needed.
    devices: Arc<OnceLock<Devices>>,
    /// The open pairing code.
    desk: Arc<PairingDesk>,
    live: Arc<Mutex<Live>>,
    snapshot: Arc<RwLock<Snapshot>>,
}

impl SharingRuntime {
    /// A runtime that reads and writes its config through `store`, keeps its
    /// token files in `token_dir`, and calls `build_router` for each start.
    /// Nothing runs until [`Self::start_from_store`] or [`Self::set`].
    pub fn new(
        store: impl ConfigStore + 'static,
        token_dir: PathBuf,
        build_router: impl Fn() -> Router + Send + Sync + 'static,
    ) -> Self {
        Self {
            store: Arc::new(store),
            token_dir,
            full_token_file: token::TOKEN_FILE.to_owned(),
            full_token_override: None,
            min_override_len: 0,
            build_router: Arc::new(build_router),
            options: ServeOptions::default(),
            devices: Arc::default(),
            desk: Arc::default(),
            live: Arc::default(),
            snapshot: Arc::default(),
        }
    }

    /// Keep the full token in `file_name` inside the token dir, for an app
    /// whose install already has a token file of its own name.
    #[must_use]
    pub fn with_full_token_file(mut self, file_name: impl Into<String>) -> Self {
        self.full_token_file = file_name.into();
        self
    }

    /// Use `token` as the full token when it is set. This is an env override,
    /// read with [`token::override_from_env`]. Nothing is written for it, and
    /// [`Self::rotate`] refuses `Grant::Full`.
    #[must_use]
    pub fn with_full_token_override(mut self, token: Option<Token>) -> Self {
        self.full_token_override = token;
        self
    }

    /// Refuse to listen beyond loopback while the overriding full token is
    /// shorter than `len`. Use it to require a longer override than
    /// [`token::MIN_TOKEN_LEN`].
    #[must_use]
    pub fn with_min_override_len(mut self, len: usize) -> Self {
        self.min_override_len = len;
        self
    }

    /// The guard inputs every start uses.
    #[must_use]
    pub fn with_options(mut self, options: ServeOptions) -> Self {
        self.options = options;
        self
    }

    /// Startup: apply the stored config. A failed start is reported in the
    /// status's `error`; only an unreadable config is an `Err`.
    ///
    /// # Errors
    ///
    /// [`RuntimeError::Config`] when the stored config cannot be read. A server that fails to
    /// start is reported in the status, not as an error.
    pub async fn start_from_store(&self) -> Result<WebAccessStatus, RuntimeError> {
        let this = self.share();
        to_the_end(async move {
            let mut live = this.live.lock().await;
            let cfg = this.load()?;
            this.apply(&mut live, &cfg).await;
            Ok(this.status_of(&cfg))
        })
        .await
    }

    /// The stored config and the last apply's outcome. Never waits for an
    /// apply in flight: the config may already be the new one while the
    /// server fields still describe the old.
    ///
    /// # Errors
    ///
    /// [`RuntimeError::Config`] when the stored config cannot be read.
    pub fn status(&self) -> Result<WebAccessStatus, RuntimeError> {
        Ok(self.status_of(&self.load()?))
    }

    /// Persist `cfg`, then make the server match it. A changed listen setting
    /// or port restarts the server. Otherwise it keeps running and takes the
    /// tokens `cfg` calls for in place: turning admin off closes the
    /// connections opened with the admin grant at once and leaves the others
    /// open. Turning sharing off closes every connection opened with a token at
    /// once, then stops the server. A failed start leaves the setting saved and
    /// nothing running, with the reason in `error`.
    ///
    /// # Errors
    ///
    /// [`RuntimeError::Save`] when the config cannot be stored. A server that fails to start is
    /// reported in the status, not as an error.
    pub async fn set(&self, cfg: WebAccessConfig) -> Result<WebAccessStatus, RuntimeError> {
        let this = self.share();
        to_the_end(async move {
            let mut live = this.live.lock().await;
            this.store.save(&cfg).map_err(RuntimeError::Save)?;
            this.apply(&mut live, &cfg).await;
            Ok(this.status_of(&cfg))
        })
        .await
    }

    /// Mint a new token for `grant` and hand it to the running server. The old
    /// token's links and cookies stop working, and the connections opened with
    /// it close at once; the other grants' keep working, and so do their open
    /// connections. A no-op while web access is disabled. [`Grant::Admin`] works
    /// only while the config's `admin` and `admin_link` are on, else
    /// [`RuntimeError::AdminOff`] or [`RuntimeError::AdminLinkOff`].
    ///
    /// # Errors
    ///
    /// [`RuntimeError::TokenPinned`] for the full token while an override is set,
    /// [`RuntimeError::AdminOff`] or [`RuntimeError::AdminLinkOff`] for the
    /// admin token while there is none,
    /// [`RuntimeError::Config`] when the stored config cannot be read, and
    /// [`RuntimeError::Token`] when the new token cannot be written.
    pub async fn rotate(&self, grant: Grant) -> Result<WebAccessStatus, RuntimeError> {
        if grant == Grant::Full && self.full_token_override.is_some() {
            return Err(RuntimeError::TokenPinned);
        }
        let this = self.share();
        to_the_end(async move {
            let mut live = this.live.lock().await;
            let cfg = this.load()?;
            if grant == Grant::Admin && !cfg.admin {
                return Err(RuntimeError::AdminOff);
            }
            if grant == Grant::Admin && !cfg.admin_link {
                return Err(RuntimeError::AdminLinkOff);
            }
            if cfg.enabled {
                match grant {
                    Grant::Full => token::rotate_named(&this.token_dir, &this.full_token_file)?,
                    Grant::Read => token::rotate_read(&this.token_dir)?,
                    Grant::Admin => token::rotate_admin(&this.token_dir)?,
                };
                this.apply(&mut live, &cfg).await;
            }
            Ok(this.status_of(&cfg))
        })
        .await
    }

    /// Open a one-time code that pairs a device with `grant`, in place of a code
    /// opened before. The person types it at one of [`PairingCode::urls`], or on
    /// the page any address of the server shows a browser that is not signed
    /// in. The device then gets a token of its own in a cookie, as with
    /// [`Self::pair_device`], and is in [`Self::devices`].
    ///
    /// The code works once, for five minutes. Five wrong codes, from all
    /// addresses together, cancel it, and so does stopping or restarting the
    /// server. Turning admin off cancels a code for [`Grant::Admin`]. To see
    /// that a code was used, watch [`Self::pairing`] and [`Self::devices`].
    ///
    /// Show the code only to someone who may have `grant`, and never send it to
    /// a remote peer.
    ///
    /// **Experimental.**
    ///
    /// # Errors
    ///
    /// [`RuntimeError::AdminOff`] for [`Grant::Admin`] while admin is off,
    /// [`RuntimeError::NotRunning`] while the server is not running,
    /// [`RuntimeError::Config`] when the stored config cannot be read, and
    /// [`RuntimeError::Code`] when the system's random source fails.
    pub async fn open_pairing(&self, grant: Grant) -> Result<PairingCode, RuntimeError> {
        let live = self.live.lock().await;
        if grant == Grant::Admin && !self.load()?.admin {
            return Err(RuntimeError::AdminOff);
        }
        let Some(running) = &live.server else {
            return Err(RuntimeError::NotRunning);
        };
        let public_only = grant == Grant::Admin && self.options.admin_public_only;
        let code = PairingCode {
            code: pairing::mint_code().map_err(RuntimeError::Code)?,
            grant,
            expires_at: unix_now() + pairing::LIFETIME.as_secs(),
            urls: running.handle.pair_urls(public_only),
        };
        self.desk.open(code.clone(), Instant::now());
        Ok(code)
    }

    /// The code that can be used now. `None` once it was used, cancelled or
    /// ran out. Never waits for an apply in flight.
    ///
    /// **Experimental.**
    pub fn pairing(&self) -> Option<PairingCode> {
        self.desk.current(Instant::now())
    }

    /// Cancel the open code, if there is one.
    ///
    /// **Experimental.**
    pub fn close_pairing(&self) {
        self.desk.close();
    }

    /// What the guard calls to pair the device that typed the right code. It
    /// holds the server weakly: the server holds it, and would never end.
    fn pairing_for_guard(&self) -> Pairing {
        let live: Weak<Mutex<Live>> = Arc::downgrade(&self.live);
        let parts = Self {
            live: Arc::default(),
            ..self.share()
        };
        Pairing {
            desk: self.desk.clone(),
            pair: Arc::new(move |name, grant| {
                let runtime = live.upgrade().map(|live| Self {
                    live,
                    ..parts.share()
                });
                Box::pin(async move {
                    let paired = runtime?.pair_running(name, grant).await;
                    paired.ok().map(|(_, token)| token)
                })
            }),
        }
    }

    /// Pair a device: mint a token of its own with `grant`, and have the
    /// running server accept it. The token is returned here once and is not
    /// kept; only its hash is. Hand it to the device in a cookie or a header,
    /// never in a URL: the guard refuses it in a `?token=` link. `name` is what
    /// [`Self::devices`] lists, cut to 64 characters.
    ///
    /// The pairing stays until [`Self::revoke_device`], over restarts and while
    /// sharing is off. [`Self::rotate`] does not end it. Turning admin off
    /// forgets every device paired with [`Grant::Admin`].
    ///
    /// **Experimental.**
    ///
    /// # Errors
    ///
    /// [`RuntimeError::AdminOff`] for [`Grant::Admin`] while admin is off,
    /// [`RuntimeError::Config`] when the stored config cannot be read, and
    /// [`RuntimeError::Devices`] when the device file cannot be read or written.
    pub async fn pair_device(
        &self,
        name: &str,
        grant: Grant,
    ) -> Result<(Device, Token), RuntimeError> {
        let this = self.share();
        let name = name.to_owned();
        to_the_end(async move {
            let mut live = this.live.lock().await;
            this.pair_locked(&mut live, &name, grant).await
        })
        .await
    }

    /// [`Self::pair_device`] for a request the server is answering, so only
    /// while it runs: a code typed just before sharing went off must not leave
    /// a new device behind. It gives up on a change that takes long, because
    /// stopping the server waits for this request in turn.
    async fn pair_running(
        &self,
        name: String,
        grant: Grant,
    ) -> Result<(Device, Token), RuntimeError> {
        let this = self.share();
        let lock = self.live.clone().lock_owned();
        let Ok(mut live) = tokio::time::timeout(PAIR_WAIT, lock).await else {
            return Err(RuntimeError::NotRunning);
        };
        if live.server.is_none() {
            return Err(RuntimeError::NotRunning);
        }
        to_the_end(async move { this.pair_locked(&mut live, &name, grant).await }).await
    }

    async fn pair_locked(
        &self,
        live: &mut Live,
        name: &str,
        grant: Grant,
    ) -> Result<(Device, Token), RuntimeError> {
        let cfg = self.load()?;
        if grant == Grant::Admin && !cfg.admin {
            return Err(RuntimeError::AdminOff);
        }
        let paired = self.paired()?.pair(name, grant)?;
        self.apply(live, &cfg).await;
        Ok(paired)
    }

    /// Forget the device `id`. Its next request gets 401 and its open
    /// connections close at once; every other device and link keeps working.
    /// False when no device has that id.
    ///
    /// **Experimental.**
    ///
    /// # Errors
    ///
    /// [`RuntimeError::Devices`] when the device file cannot be read or written.
    /// If only writing failed, the running server refuses the device, but the
    /// file still lists it, so it is accepted again after a restart of the app
    /// unless the file is written before. Every later change of the config,
    /// the tokens or the devices tries that, and so does calling this again.
    /// [`RuntimeError::Config`] when only the stored config cannot be read; the
    /// device is forgotten all the same.
    pub async fn revoke_device(&self, id: &str) -> Result<bool, RuntimeError> {
        let this = self.share();
        let id = id.to_owned();
        to_the_end(async move {
            let mut live = this.live.lock().await;
            let forgotten = this.paired()?.forget(|d| d.id == id);
            // The device goes even when the config cannot be read: the server
            // then keeps the config it runs with.
            let loaded = this.load();
            let running = live.server.as_ref().map(|r| r.cfg.clone());
            if let Some(cfg) = loaded.as_ref().ok().cloned().or(running) {
                this.apply(&mut live, &cfg).await;
            }
            // A device the file still lists matters more than the config.
            let forgotten = forgotten?;
            loaded?;
            Ok(forgotten > 0)
        })
        .await
    }

    /// The paired devices, oldest first. `last_seen` is current for this
    /// process. It is written to the file only when a device is paired or
    /// forgotten, so after a restart it can be older.
    ///
    /// **Experimental.**
    ///
    /// # Errors
    ///
    /// [`RuntimeError::Devices`] when the device file cannot be read.
    pub fn devices(&self) -> Result<Vec<Device>, RuntimeError> {
        Ok(self.paired()?.list())
    }

    fn paired(&self) -> Result<&Devices, DevicesError> {
        if let Some(d) = self.devices.get() {
            return Ok(d);
        }
        let opened = Devices::open(&self.token_dir)?;
        // Another call may have been first; then its list is the one in use.
        Ok(self.devices.get_or_init(|| opened))
    }

    /// This runtime again, for [`to_the_end`]: the store, the router factory
    /// and the server are shared, the settings copied.
    fn share(&self) -> Self {
        Self {
            store: self.store.clone(),
            token_dir: self.token_dir.clone(),
            full_token_file: self.full_token_file.clone(),
            full_token_override: self.full_token_override.clone(),
            min_override_len: self.min_override_len,
            build_router: self.build_router.clone(),
            options: self.options.clone(),
            devices: self.devices.clone(),
            desk: self.desk.clone(),
            live: self.live.clone(),
            snapshot: self.snapshot.clone(),
        }
    }

    fn load(&self) -> Result<WebAccessConfig, RuntimeError> {
        self.store.load().map_err(RuntimeError::Config)
    }

    /// Make the server match `cfg` and publish the outcome to the snapshot.
    async fn apply(&self, live: &mut Live, cfg: &WebAccessConfig) {
        let snap = match self.reconcile(live, cfg).await {
            Ok(Some(share_urls)) => Snapshot {
                running: true,
                share_urls,
                error: None,
            },
            Ok(None) => Snapshot::default(),
            Err(error) => Snapshot {
                error: Some(error),
                ..Snapshot::default()
            },
        };
        *self
            .snapshot
            .write()
            .unwrap_or_else(PoisonError::into_inner) = snap;
    }

    /// A running server that can serve `cfg` as it is
    /// ([`WebAccessConfig::same_bind`]) takes the tokens `cfg` calls for, which
    /// closes the connections of every withdrawn token at once. Any other is
    /// stopped, with every connection cut at once. Returns the share links
    /// while a server runs.
    async fn reconcile(
        &self,
        live: &mut Live,
        cfg: &WebAccessConfig,
    ) -> Result<Option<ShareUrls>, String> {
        if !cfg.admin {
            self.desk.close_admin();
        }
        let tokens = self.tokens_for(cfg);
        if let Some(running) = live.server.take() {
            match &tokens {
                Ok(Some(t)) if running.cfg.same_bind(cfg) => {
                    running.handle.replace_tokens(t.set.clone());
                    live.server = Some(running);
                }
                // Cutting first closes every connection at once, rather than
                // after the stop's grace period.
                _ => {
                    // Its code names addresses that end here.
                    self.desk.close();
                    running.handle.cut_all();
                    running.handle.stop().await;
                }
            }
        }
        let Some(tokens) = tokens? else {
            return Ok(None);
        };
        let running = match live.server.take() {
            Some(running) => running,
            None => {
                let router = (self.build_router)();
                let options = self.options.clone();
                let pairing = Some(self.pairing_for_guard());
                let handle = serve_with_pairing(router, cfg, tokens.set.clone(), options, pairing)
                    .await
                    .map_err(|e| RuntimeError::from(e).to_string())?;
                Running {
                    handle,
                    cfg: cfg.clone(),
                }
            }
        };
        let urls = self.share_urls(&running.handle, &tokens);
        live.server = Some(running);
        Ok(Some(urls))
    }

    fn share_urls(&self, handle: &ServerHandle, tokens: &ConfigTokens) -> ShareUrls {
        ShareUrls {
            read: handle.share_urls_for(&tokens.read),
            full: handle.share_urls_for(&tokens.full),
            admin: tokens
                .admin
                .as_ref()
                .map(|t| {
                    // Off a public name the admin link is refused.
                    if self.options.admin_public_only {
                        handle.public_share_urls_for(t)
                    } else {
                        handle.share_urls_for(t)
                    }
                })
                .unwrap_or_default(),
        }
    }

    /// Load (or mint) the tokens `cfg` calls for; `None` while sharing is off.
    ///
    /// Admin off, or its link off, forgets the admin token first, whether or not
    /// sharing runs, so turning the link on again (now or after sharing
    /// restarts) mints a fresh one rather than reviving links an earlier session
    /// handed out. With admin off the admin devices go too, for the same reason.
    /// A device revoked while its file could not be written is taken out of the
    /// file here.
    fn tokens_for(&self, cfg: &WebAccessConfig) -> Result<Option<ConfigTokens>, String> {
        if !(cfg.admin && cfg.admin_link) {
            token::forget_admin(&self.token_dir).map_err(|e| e.to_string())?;
        }
        if !cfg.admin {
            self.paired()
                .and_then(Devices::forget_admin)
                .map_err(|e| e.to_string())?;
        }
        if let Some(devices) = self.devices.get() {
            devices.retry_save();
        }
        if !cfg.enabled {
            return Ok(None);
        }
        self.load_tokens(cfg).map(Some).map_err(|e| e.to_string())
    }

    fn load_tokens(&self, cfg: &WebAccessConfig) -> Result<ConfigTokens, RuntimeError> {
        if let Some(t) = self.full_token_override.as_ref().map(Token::as_str)
            && !cfg.listen.is_loopback_only()
            && t.len() < self.min_override_len
        {
            return Err(RuntimeError::WeakToken {
                len: t.len(),
                min: self.min_override_len,
            });
        }
        let full = token::resolve_named(
            &self.token_dir,
            &self.full_token_file,
            self.full_token_override.clone(),
        )?;
        let read = token::load_or_mint_read(&self.token_dir)?;
        // Loaded only while the admin link is on: off, the guard never holds it, so
        // presenting it grants nothing (`tokens_for` has removed the file).
        let admin = if cfg.admin && cfg.admin_link {
            Some(token::load_or_mint_admin(&self.token_dir)?)
        } else {
            None
        };
        let mut set = Tokens::full_only(full.clone()).with(read.clone(), Grant::Read)?;
        if let Some(a) = &admin {
            set = set.with(a.clone(), Grant::Admin)?;
        }
        let set = set.with_devices(self.paired()?);
        Ok(ConfigTokens {
            full,
            read,
            admin,
            set,
        })
    }

    fn status_of(&self, cfg: &WebAccessConfig) -> WebAccessStatus {
        let snap = self.snapshot.read().unwrap_or_else(PoisonError::into_inner);
        let mut status = WebAccessStatus::stopped(cfg);
        status.running = snap.running;
        status.share_urls = snap.share_urls.clone();
        status.error = snap.error.clone();
        status
    }
}

/// `work`, run in place by whoever awaits it. If the caller drops it partway,
/// the rest runs in a task of its own. Stopping a server cuts its connections,
/// and hyper then drops the handler that asked for the stop.
struct ToTheEnd<T: Send + 'static>(Option<Pin<Box<dyn Future<Output = T> + Send>>>);

fn to_the_end<T: Send + 'static>(work: impl Future<Output = T> + Send + 'static) -> ToTheEnd<T> {
    ToTheEnd(Some(Box::pin(work)))
}

impl<T: Send + 'static> Future for ToTheEnd<T> {
    type Output = T;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<T> {
        // Taken out while it is polled, so work that panics is not run on.
        let mut work = self.0.take().expect("polled after it finished");
        let polled = work.as_mut().poll(cx);
        if polled.is_pending() {
            self.0 = Some(work);
        }
        polled
    }
}

impl<T: Send + 'static> Drop for ToTheEnd<T> {
    fn drop(&mut self) {
        // Outside a Tokio runtime nothing can be spawned, and the work ends here.
        if let (Some(work), Ok(rt)) = (self.0.take(), Handle::try_current()) {
            rt.spawn(work);
        }
    }
}

/// `url` without its `token` query parameter.
fn strip_token(url: &str) -> String {
    let Some((base, query)) = url.split_once('?') else {
        return url.to_owned();
    };
    match crate::guard::split_token_param(query) {
        Some((_, rest)) if rest.is_empty() => base.to_owned(),
        Some((_, rest)) => format!("{base}?{rest}"),
        None => url.to_owned(),
    }
}

/// `url` with the value of its `token` query parameter replaced by
/// `<redacted>`.
fn redact_token(url: &str) -> String {
    let Some((base, query)) = url.split_once('?') else {
        return url.to_owned();
    };
    match crate::guard::split_token_param(query) {
        Some((_, rest)) if rest.is_empty() => format!("{base}?token=<redacted>"),
        Some((_, rest)) => format!("{base}?token=<redacted>&{rest}"),
        None => url.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::Mutex as StdMutex;

    use tokio::net::TcpStream;

    use super::*;
    use crate::test_support::{
        STAYS_OPEN, closes_within, echoes, long_lived_router, open_stream, open_upgrade,
    };

    #[derive(Clone, Default)]
    struct MemStore(Arc<StdMutex<Option<WebAccessConfig>>>);

    impl ConfigStore for MemStore {
        fn load(&self) -> Result<WebAccessConfig, String> {
            Ok(self.0.lock().unwrap().clone().unwrap_or_default())
        }
        fn save(&self, cfg: &WebAccessConfig) -> Result<(), String> {
            *self.0.lock().unwrap() = Some(cfg.clone());
            Ok(())
        }
    }

    fn cfg(enabled: bool) -> WebAccessConfig {
        WebAccessConfig {
            enabled,
            listen: Listen::Loopback,
            port: 0,
            admin: false,
            admin_link: false,
        }
    }

    fn cfg_admin() -> WebAccessConfig {
        WebAccessConfig {
            admin: true,
            admin_link: true,
            ..cfg(true)
        }
    }

    fn runtime(dir: &tempfile::TempDir, store: MemStore) -> SharingRuntime {
        SharingRuntime::new(store, dir.path().to_path_buf(), long_lived_router)
    }

    /// The address and token a share link carries.
    fn link(url: &str) -> (std::net::SocketAddr, String) {
        let (base, token) = url.split_once("/?token=").unwrap();
        let addr = base.strip_prefix("http://").unwrap();
        (addr.parse().unwrap(), token.to_owned())
    }

    /// An upgraded socket and a stream opened with the first link in `urls`.
    async fn open_both(urls: &[String]) -> (TcpStream, TcpStream) {
        let (addr, token) = link(&urls[0]);
        (
            open_upgrade(addr, "/up", &token).await,
            open_stream(addr, &token).await,
        )
    }

    fn token_of(url: &str) -> &str {
        url.split_once("/?token=").unwrap().1
    }

    #[tokio::test]
    async fn set_starts_rebinds_and_stops_and_persists() {
        let dir = tempfile::tempdir().unwrap();
        let store = MemStore::default();
        let rt = runtime(&dir, store.clone());

        let up = rt.set(cfg(true)).await.unwrap();
        assert!(up.running, "{up:?}");
        assert!(store.load().unwrap().enabled);
        let first = up.share_urls.full[0].clone();

        // Same config again keeps the server, and its links.
        let again = rt.set(cfg(true)).await.unwrap();
        assert!(again.running);
        assert_eq!(again.share_urls.full[0], first);

        // A new listen setting or port moves it, with the same tokens.
        let moved = rt
            .set(WebAccessConfig {
                listen: Listen::Interfaces(vec!["127.0.0.1".parse().unwrap()]),
                ..cfg(true)
            })
            .await
            .unwrap();
        assert!(moved.running);
        assert_ne!(moved.share_urls.full[0], first);
        assert_eq!(token_of(&moved.share_urls.full[0]), token_of(&first));

        let down = rt.set(cfg(false)).await.unwrap();
        assert!(!down.enabled && !down.running);
        assert_eq!(down.share_urls, ShareUrls::default());
        assert!(!store.load().unwrap().enabled);
    }

    #[tokio::test]
    async fn revoking_one_device_leaves_the_others_and_the_links_working() {
        let dir = tempfile::tempdir().unwrap();
        let rt = runtime(&dir, MemStore::default());
        let up = rt.set(cfg_admin()).await.unwrap();
        let (addr, _) = link(&up.share_urls.full[0]);
        let (ipad, ipad_token) = rt.pair_device("iPad", Grant::Admin).await.unwrap();
        let (laptop, laptop_token) = rt.pair_device("Laptop", Grant::Full).await.unwrap();
        // Pairing kept the server and its links.
        assert_eq!(rt.status().unwrap().share_urls, up.share_urls);
        assert_eq!(rt.devices().unwrap(), [ipad.clone(), laptop.clone()]);
        assert_eq!(ipad.last_seen, None);

        let mut by_link = open_both(&up.share_urls.full).await;
        let mut by_ipad = open_upgrade(addr, "/up", ipad_token.as_str()).await;
        let mut by_laptop = open_upgrade(addr, "/up", laptop_token.as_str()).await;
        assert!(rt.devices().unwrap().iter().all(|d| d.last_seen.is_some()));
        // Never in a URL, not even the right one.
        let host = addr.to_string();
        let req = format!(
            "GET /?token={ipad_token} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n"
        );
        let res = crate::test_support::raw_request(addr, &req).await;
        assert!(res.starts_with("HTTP/1.1 401"), "{res}");
        assert!(!res.contains("set-cookie"), "{res}");

        assert!(rt.revoke_device(&ipad.id).await.unwrap());
        assert!(!rt.revoke_device(&ipad.id).await.unwrap());
        assert!(closes_within(&mut by_ipad, Duration::from_secs(1)).await);
        let get = async |token: &Token| {
            let header = format!("x-web-access-token: {token}\r\n");
            crate::test_support::raw_get(addr, &host, &header).await
        };
        assert!(get(&ipad_token).await.starts_with("HTTP/1.1 401"));
        assert!(get(&laptop_token).await.starts_with("HTTP/1.1 200"));
        assert!(echoes(&mut by_laptop).await);
        assert!(echoes(&mut by_link.0).await);

        // The laptop stays paired in a new process, and rotating the shared
        // token does not touch it.
        rt.set(cfg(false)).await.unwrap();
        let rt = runtime(&dir, MemStore::default());
        rt.set(cfg(true)).await.unwrap();
        let up = rt.rotate(Grant::Full).await.unwrap();
        let (addr, _) = link(&up.share_urls.full[0]);
        assert_eq!(rt.devices().unwrap()[0].id, laptop.id);
        let header = format!("x-web-access-token: {laptop_token}\r\n");
        let res = crate::test_support::raw_get(addr, &addr.to_string(), &header).await;
        assert!(res.starts_with("HTTP/1.1 200"), "{res}");
        rt.set(cfg(false)).await.unwrap();
    }

    /// A store whose config can be made unreadable.
    #[derive(Clone, Default)]
    struct FlakyStore(MemStore, Arc<std::sync::atomic::AtomicBool>);

    impl ConfigStore for FlakyStore {
        fn load(&self) -> Result<WebAccessConfig, String> {
            if self.1.load(std::sync::atomic::Ordering::SeqCst) {
                return Err("unreadable".into());
            }
            self.0.load()
        }
        fn save(&self, cfg: &WebAccessConfig) -> Result<(), String> {
            self.0.save(cfg)
        }
    }

    /// Neither an unwritable device file nor an unreadable config keeps a
    /// revoked device in, or takes the others down.
    #[tokio::test]
    async fn a_revoke_that_fails_still_withdraws_only_that_device() {
        for (unreadable_config, unwritable_file) in [(true, false), (false, true), (true, true)] {
            let dir = tempfile::tempdir().unwrap();
            let store = FlakyStore::default();
            let rt =
                SharingRuntime::new(store.clone(), dir.path().to_path_buf(), long_lived_router);
            let up = rt.set(cfg(true)).await.unwrap();
            let (addr, _) = link(&up.share_urls.full[0]);
            let (lost, lost_token) = rt.pair_device("Lost", Grant::Full).await.unwrap();
            let (_, kept_token) = rt.pair_device("Kept", Grant::Full).await.unwrap();
            let mut lost_socket = open_upgrade(addr, "/up", lost_token.as_str()).await;
            let mut kept_socket = open_upgrade(addr, "/up", kept_token.as_str()).await;

            let path = dir.path().join(crate::devices::DEVICES_FILE);
            let listed = std::fs::read(&path).unwrap();
            if unwritable_file {
                std::fs::remove_file(&path).unwrap();
                std::fs::create_dir(&path).unwrap();
            }
            store
                .1
                .store(unreadable_config, std::sync::atomic::Ordering::SeqCst);
            let e = rt.revoke_device(&lost.id).await.unwrap_err();
            // The write failure is the one the caller must hear about.
            if unwritable_file {
                assert!(matches!(e, RuntimeError::Devices(_)), "{e}");
            } else {
                assert!(matches!(e, RuntimeError::Config(_)), "{e}");
            }
            store.1.store(false, std::sync::atomic::Ordering::SeqCst);
            assert!(rt.status().unwrap().running);
            assert!(closes_within(&mut lost_socket, Duration::from_secs(1)).await);
            assert!(echoes(&mut kept_socket).await);

            // Any later change takes the device out of the file.
            if unwritable_file {
                std::fs::remove_dir(&path).unwrap();
                std::fs::write(&path, listed).unwrap();
            }
            rt.set(cfg(false)).await.unwrap();
            let left = runtime(&dir, MemStore::default()).devices().unwrap();
            assert_eq!(left.len(), 1);
            assert_eq!(left[0].name, "Kept");
        }
    }

    /// A right code whose pairing meets a settings change leaves no device.
    #[tokio::test]
    async fn a_redeemed_code_pairs_nothing_once_its_access_is_off() {
        let dir = tempfile::tempdir().unwrap();
        let rt = runtime(&dir, MemStore::default());
        rt.set(cfg_admin()).await.unwrap();
        let pair = rt.pairing_for_guard().pair;
        let try_pair = |grant| pair("iPad".to_owned(), grant);
        assert!(try_pair(Grant::Admin).await.is_some());

        rt.set(cfg(true)).await.unwrap();
        assert!(try_pair(Grant::Admin).await.is_none(), "admin is off");
        assert!(rt.devices().unwrap().is_empty());

        // Stopping the server waits for the request, so the request gives up.
        let change = rt.live.lock().await;
        let waited = tokio::time::timeout(PAIR_WAIT * 3, try_pair(Grant::Full)).await;
        assert!(waited.expect("it gave up").is_none());
        drop(change);
        assert!(try_pair(Grant::Full).await.is_some());

        rt.set(cfg(false)).await.unwrap();
        assert!(try_pair(Grant::Full).await.is_none(), "sharing is off");
        assert_eq!(rt.devices().unwrap().len(), 1);
        drop(rt);
        assert!(try_pair(Grant::Full).await.is_none(), "the runtime is gone");
    }

    /// While the file may still list a forgotten admin device, nothing runs.
    #[tokio::test]
    async fn turning_admin_off_with_an_unwritable_device_file_stops_the_server() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(crate::devices::DEVICES_FILE);
        let rt = runtime(&dir, MemStore::default());
        rt.set(cfg_admin()).await.unwrap();
        rt.pair_device("iPad", Grant::Admin).await.unwrap();
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        for _ in 0..2 {
            let status = rt.set(cfg(true)).await.unwrap();
            assert!(!status.running && status.error.is_some());
        }
        std::fs::remove_dir(&path).unwrap();
        assert!(rt.set(cfg(true)).await.unwrap().running);
        assert!(rt.devices().unwrap().is_empty());
        rt.set(cfg(false)).await.unwrap();
    }

    #[tokio::test]
    async fn turning_admin_off_forgets_the_admin_devices_for_good() {
        let dir = tempfile::tempdir().unwrap();
        let rt = runtime(&dir, MemStore::default());
        rt.set(cfg(true)).await.unwrap();
        let refused = rt.pair_device("iPad", Grant::Admin).await;
        assert!(matches!(refused, Err(RuntimeError::AdminOff)));

        let up = rt.set(cfg_admin()).await.unwrap();
        let (addr, _) = link(&up.share_urls.full[0]);
        let (_, token) = rt.pair_device("iPad", Grant::Admin).await.unwrap();
        rt.pair_device("Phone", Grant::Read).await.unwrap();
        let mut open = open_upgrade(addr, "/up", token.as_str()).await;
        rt.set(cfg(true)).await.unwrap();
        assert!(closes_within(&mut open, Duration::from_secs(1)).await);
        rt.set(cfg_admin()).await.unwrap();
        let header = format!("x-web-access-token: {token}\r\n");
        let res = crate::test_support::raw_get(addr, &addr.to_string(), &header).await;
        assert!(res.starts_with("HTTP/1.1 401"), "{res}");
        let left = rt.devices().unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].name, "Phone");
        rt.set(cfg(false)).await.unwrap();
    }

    #[tokio::test]
    async fn a_damaged_device_file_stops_the_start_and_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(crate::devices::DEVICES_FILE);
        std::fs::write(&path, "oops").unwrap();
        let rt = runtime(&dir, MemStore::default());
        let status = rt.set(cfg(true)).await.unwrap();
        assert!(!status.running);
        assert!(status.error.unwrap().contains("web-access-devices.json"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "oops");
        // Deleting it is enough; no restart of the app.
        std::fs::remove_file(&path).unwrap();
        assert!(rt.set(cfg(true)).await.unwrap().running);
        rt.set(cfg(false)).await.unwrap();
    }

    #[tokio::test]
    async fn start_from_store_applies_the_stored_config() {
        let dir = tempfile::tempdir().unwrap();
        let store = MemStore::default();
        let rt = runtime(&dir, store.clone());
        assert!(!rt.start_from_store().await.unwrap().running);

        store.save(&cfg(true)).unwrap();
        let up = rt.start_from_store().await.unwrap();
        assert!(up.running);
        rt.set(cfg(false)).await.unwrap();
    }

    #[tokio::test]
    async fn status_carries_a_link_per_grant_with_different_tokens() {
        let dir = tempfile::tempdir().unwrap();
        let rt = runtime(&dir, MemStore::default());
        let up = rt.set(cfg(true)).await.unwrap();
        let full = token::load_or_mint(dir.path()).unwrap();
        let read = token::load_or_mint_read(dir.path()).unwrap();
        assert!(
            up.share_urls
                .full
                .iter()
                .all(|u| token_of(u) == full.as_str())
        );
        assert!(
            up.share_urls
                .read
                .iter()
                .all(|u| token_of(u) == read.as_str())
        );
        assert!(!up.share_urls.read.is_empty());
        rt.set(cfg(false)).await.unwrap();
    }

    #[tokio::test]
    async fn rotate_read_changes_only_the_read_token() {
        let dir = tempfile::tempdir().unwrap();
        let rt = runtime(&dir, MemStore::default());
        let before = rt.set(cfg(true)).await.unwrap();
        let tokens = |s: &WebAccessStatus| {
            (
                token_of(&s.share_urls.full[0]).to_owned(),
                token_of(&s.share_urls.read[0]).to_owned(),
            )
        };
        let (full, read) = tokens(&before);

        let after = rt.rotate(Grant::Read).await.unwrap();
        assert!(after.running);
        let (full2, read2) = tokens(&after);
        assert_eq!(full2, full);
        assert_ne!(read2, read);

        let rotated = rt.rotate(Grant::Full).await.unwrap();
        let (full3, read3) = tokens(&rotated);
        assert_ne!(full3, full);
        assert_eq!(read3, read2);
        rt.set(cfg(false)).await.unwrap();
    }

    #[tokio::test]
    async fn a_renamed_or_overridden_full_token_is_what_the_links_carry() {
        let dir = tempfile::tempdir().unwrap();
        let rt = runtime(&dir, MemStore::default()).with_full_token_file("token");
        let up = rt.set(cfg(true)).await.unwrap();
        let on_disk = token::load_or_mint_named(dir.path(), "token").unwrap();
        assert!(
            up.share_urls
                .full
                .iter()
                .all(|u| token_of(u) == on_disk.as_str())
        );
        assert!(!dir.path().join(token::TOKEN_FILE).exists());

        let env_tok = Token::mint().unwrap();
        let pinned =
            runtime(&dir, MemStore::default()).with_full_token_override(Some(env_tok.clone()));
        let up = pinned.set(cfg(true)).await.unwrap();
        assert!(
            up.share_urls
                .full
                .iter()
                .all(|u| token_of(u) == env_tok.as_str())
        );
        assert!(matches!(
            pinned.rotate(Grant::Full).await,
            Err(RuntimeError::TokenPinned)
        ));
        assert!(pinned.rotate(Grant::Read).await.is_ok());
        pinned.set(cfg(false)).await.unwrap();
    }

    #[tokio::test]
    async fn an_override_shorter_than_the_minimum_is_refused_beyond_loopback() {
        let dir = tempfile::tempdir().unwrap();
        let short = Token::parse(&"a".repeat(token::MIN_TOKEN_LEN)).unwrap();
        let weak = runtime(&dir, MemStore::default())
            .with_full_token_override(Some(short))
            .with_min_override_len(40);
        assert!(
            weak.set(cfg(true)).await.unwrap().running,
            "loopback accepts it"
        );
        let mut lan = cfg(true);
        lan.listen = Listen::AllInterfaces;
        let status = weak.set(lan).await.unwrap();
        assert!(!status.running);
        assert!(status.error.unwrap().contains("at least 40"));
        weak.set(cfg(false)).await.unwrap();
    }

    #[tokio::test]
    async fn admin_off_publishes_no_admin_links_and_mints_no_token() {
        let dir = tempfile::tempdir().unwrap();
        let rt = runtime(&dir, MemStore::default());
        let up = rt.set(cfg(true)).await.unwrap();
        assert!(up.share_urls.admin.is_empty());
        assert!(!dir.path().join(token::ADMIN_TOKEN_FILE).exists());
        assert!(matches!(
            rt.rotate(Grant::Admin).await,
            Err(RuntimeError::AdminOff)
        ));
        rt.set(cfg(false)).await.unwrap();
    }

    #[tokio::test]
    async fn admin_over_public_only_publishes_admin_links_on_the_public_names() {
        let dir = tempfile::tempdir().unwrap();
        let rt = runtime(&dir, MemStore::default()).with_options(ServeOptions {
            public_hosts: vec!["x.example.com".to_owned()],
            admin_public_only: true,
            ..ServeOptions::default()
        });
        let up = rt.set(cfg_admin()).await.unwrap();
        let admin = token::load_or_mint_admin(dir.path()).unwrap();
        assert_eq!(
            up.share_urls.admin,
            [format!("https://x.example.com/?token={}", admin.as_str())]
        );
        assert!(up.share_urls.full.iter().all(|u| u.starts_with("http://")));
        rt.set(cfg(false)).await.unwrap();
    }

    #[tokio::test]
    async fn admin_on_publishes_links_rotates_and_off_forgets_the_token() {
        let dir = tempfile::tempdir().unwrap();
        let rt = runtime(&dir, MemStore::default());
        let up = rt.set(cfg_admin()).await.unwrap();
        let admin = token::load_or_mint_admin(dir.path()).unwrap();
        assert!(!up.share_urls.admin.is_empty());
        assert!(
            up.share_urls
                .admin
                .iter()
                .all(|u| token_of(u) == admin.as_str())
        );
        let full = token::load_or_mint(dir.path()).unwrap();
        assert_ne!(admin, full);

        let rotated = rt.rotate(Grant::Admin).await.unwrap();
        let admin2 = token_of(&rotated.share_urls.admin[0]).to_owned();
        assert_ne!(admin2, admin.as_str());
        assert_eq!(token_of(&rotated.share_urls.full[0]), full.as_str());

        let plain = rotated.without_tokens();
        assert!(plain.share_urls.admin.is_empty() && !plain.admin);
        assert!(!serde_json::to_string(&plain).unwrap().contains("token"));

        // Off removes the file; on again mints a different token.
        let off = rt.set(cfg(true)).await.unwrap();
        assert!(off.share_urls.admin.is_empty());
        assert!(!dir.path().join(token::ADMIN_TOKEN_FILE).exists());
        let back = rt.set(cfg_admin()).await.unwrap();
        assert_ne!(token_of(&back.share_urls.admin[0]), admin2);
        rt.set(cfg(false)).await.unwrap();
    }

    #[tokio::test]
    async fn admin_off_while_sharing_is_off_still_forgets_the_token() {
        let dir = tempfile::tempdir().unwrap();
        let rt = runtime(&dir, MemStore::default());
        let up = rt.set(cfg_admin()).await.unwrap();
        let old = token_of(&up.share_urls.admin[0]).to_owned();
        // Sharing off with admin still on keeps the token for the next start...
        let paused = WebAccessConfig {
            enabled: false,
            ..cfg_admin()
        };
        rt.set(paused).await.unwrap();
        assert!(dir.path().join(token::ADMIN_TOKEN_FILE).exists());
        // ...but admin off, even with sharing off, forgets it.
        rt.set(cfg(false)).await.unwrap();
        assert!(!dir.path().join(token::ADMIN_TOKEN_FILE).exists());
        let back = rt.set(cfg_admin()).await.unwrap();
        assert_ne!(token_of(&back.share_urls.admin[0]), old);
        rt.set(cfg(false)).await.unwrap();
    }

    /// Turning admin off closes the admin token's socket and stream within a
    /// second, on the same server: the full and read grants' stay open.
    #[tokio::test]
    async fn admin_off_closes_the_admin_connections_and_only_those() {
        let dir = tempfile::tempdir().unwrap();
        let rt = runtime(&dir, MemStore::default());
        let up = rt.set(cfg_admin()).await.unwrap();
        let (mut admin_up, mut admin_stream) = open_both(&up.share_urls.admin).await;
        let (mut full_up, mut full_stream) = open_both(&up.share_urls.full).await;
        let (addr, read) = link(&up.share_urls.read[0]);
        let mut read_stream = open_stream(addr, &read).await;

        let off = rt.set(cfg(true)).await.unwrap();
        assert!(closes_within(&mut admin_up, Duration::from_secs(1)).await);
        assert!(closes_within(&mut admin_stream, Duration::from_secs(1)).await);
        assert!(echoes(&mut full_up).await, "the full socket was closed");
        assert!(!closes_within(&mut full_stream, STAYS_OPEN).await);
        assert!(!closes_within(&mut read_stream, STAYS_OPEN).await);
        assert_eq!(off.share_urls.full, up.share_urls.full, "the server moved");
        rt.set(cfg(false)).await.unwrap();
    }

    /// Rotating a token closes what it opened within a second and leaves the
    /// other grants' connections open.
    #[tokio::test]
    async fn rotate_closes_the_old_tokens_connections_and_only_those() {
        let dir = tempfile::tempdir().unwrap();
        let rt = runtime(&dir, MemStore::default());
        let up = rt.set(cfg_admin()).await.unwrap();
        let (mut admin_up, _admin_stream) = open_both(&up.share_urls.admin).await;
        let (mut full_up, mut full_stream) = open_both(&up.share_urls.full).await;

        let rotated = rt.rotate(Grant::Admin).await.unwrap();
        assert!(closes_within(&mut admin_up, Duration::from_secs(1)).await);
        assert!(echoes(&mut full_up).await, "the full socket was closed");
        assert!(!closes_within(&mut full_stream, STAYS_OPEN).await);
        // The new admin link works on the same server.
        let (mut new_admin, _) = open_both(&rotated.share_urls.admin).await;
        assert!(echoes(&mut new_admin).await);

        rt.rotate(Grant::Full).await.unwrap();
        assert!(closes_within(&mut full_up, Duration::from_secs(1)).await);
        assert!(closes_within(&mut full_stream, Duration::from_secs(1)).await);
        assert!(echoes(&mut new_admin).await, "the admin socket was closed");
        rt.set(cfg(false)).await.unwrap();
    }

    /// Turning sharing off closes every connection opened with a token within
    /// a second, without waiting out the stop's grace period.
    #[tokio::test]
    async fn sharing_off_closes_every_connection_at_once() {
        let dir = tempfile::tempdir().unwrap();
        let rt = Arc::new(runtime(&dir, MemStore::default()));
        let up = rt.set(cfg_admin()).await.unwrap();
        let (mut admin_up, mut admin_stream) = open_both(&up.share_urls.admin).await;
        let (mut full_up, mut full_stream) = open_both(&up.share_urls.full).await;

        let off = tokio::spawn({
            let rt = rt.clone();
            async move { rt.set(cfg(false)).await }
        });
        for s in [
            &mut admin_up,
            &mut admin_stream,
            &mut full_up,
            &mut full_stream,
        ] {
            assert!(closes_within(s, Duration::from_secs(1)).await);
        }
        assert!(!off.await.unwrap().unwrap().running);
    }

    /// A new port moves the server without waiting out the old one's grace
    /// period for its open streams.
    #[tokio::test]
    async fn a_port_change_closes_the_old_servers_connections_at_once() {
        let dir = tempfile::tempdir().unwrap();
        let rt = runtime(&dir, MemStore::default());
        let up = rt.set(cfg(true)).await.unwrap();
        let (_, mut stream) = open_both(&up.share_urls.full).await;
        let started = std::time::Instant::now();
        let moved = rt
            .set(WebAccessConfig {
                listen: Listen::Interfaces(vec!["127.0.0.1".parse().unwrap()]),
                ..cfg(true)
            })
            .await
            .unwrap();
        assert!(moved.running);
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "{:?}",
            started.elapsed()
        );
        assert!(closes_within(&mut stream, Duration::from_millis(100)).await);
        rt.set(cfg(false)).await.unwrap();
    }

    /// `/set` hands the runtime the config in `next`, as a settings page that
    /// the shared server itself serves would.
    fn runtime_with_settings_page(
        dir: &tempfile::TempDir,
        store: MemStore,
        next: WebAccessConfig,
    ) -> Arc<SharingRuntime> {
        Arc::new_cyclic(|rt: &std::sync::Weak<SharingRuntime>| {
            let rt = rt.clone();
            SharingRuntime::new(store, dir.path().to_path_buf(), move || {
                let (rt, next) = (rt.clone(), next.clone());
                let set = move || async move {
                    let _ = rt.upgrade().unwrap().set(next).await;
                };
                long_lived_router().route("/set", axum::routing::post(set))
            })
        })
    }

    async fn post_set(urls: &[String]) -> TcpStream {
        use tokio::io::AsyncWriteExt as _;
        let (addr, token) = link(&urls[0]);
        let mut s = TcpStream::connect(addr).await.unwrap();
        let req = format!(
            "POST /set HTTP/1.1\r\nHost: {addr}\r\nx-web-access-token: {token}\r\n\
             Content-Length: 0\r\n\r\n"
        );
        s.write_all(req.as_bytes()).await.unwrap();
        s
    }

    /// Turning sharing off, or moving the server, from a page the server
    /// itself serves cuts that request's own connection, which drops the
    /// handler and its `set` call. The apply still finishes.
    #[tokio::test]
    async fn a_set_whose_caller_is_dropped_still_finishes() {
        let moved = WebAccessConfig {
            listen: Listen::Interfaces(vec!["127.0.0.1".parse().unwrap()]),
            ..cfg(true)
        };
        for next in [cfg(false), moved] {
            let dir = tempfile::tempdir().unwrap();
            let rt = runtime_with_settings_page(&dir, MemStore::default(), next.clone());
            let up = rt.set(cfg(true)).await.unwrap();
            let mut s = post_set(&up.share_urls.full).await;
            assert!(closes_within(&mut s, Duration::from_secs(1)).await);

            // The status comes to match the stored config: no links, or links
            // of a new server that answers.
            let settled = async {
                loop {
                    let now = rt.status().unwrap();
                    assert_eq!(now.enabled, next.enabled);
                    if now.running == next.enabled && now.share_urls != up.share_urls {
                        return now;
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            };
            let now = tokio::time::timeout(Duration::from_secs(2), settled)
                .await
                .unwrap_or_else(|_| panic!("never settled: {:?}", rt.status()));
            if now.running {
                open_both(&now.share_urls.full).await;
            }
            rt.set(cfg(false)).await.unwrap();
        }
    }

    /// The work runs where it is awaited, so an executor that never runs a
    /// second task still finishes it, and work that panics is not started again.
    #[test]
    fn to_the_end_runs_in_place_and_hands_over_only_unfinished_work() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let mut cx = Context::from_waker(std::task::Waker::noop());
        let rt = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        let _in = rt.enter();
        let mut ready = to_the_end(async { 7 });
        assert_eq!(Pin::new(&mut ready).poll(&mut cx), Poll::Ready(7));
        drop(ready);

        let steps = Arc::new(AtomicUsize::new(0));
        let n = steps.clone();
        let mut panics = to_the_end(async move {
            n.fetch_add(1, Ordering::SeqCst);
            panic!("in the work");
        });
        let caught = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _: Poll<()> = Pin::new(&mut panics).poll(&mut cx);
        }));
        assert!(caught.is_err());
        drop(panics);

        let n = steps.clone();
        let mut dropped = to_the_end(async move {
            tokio::task::yield_now().await;
            n.fetch_add(10, Ordering::SeqCst);
        });
        assert!(Pin::new(&mut dropped).poll(&mut cx).is_pending());
        drop(dropped);
        rt.block_on(async {
            for _ in 0..10 {
                tokio::task::yield_now().await;
            }
        });
        assert_eq!(steps.load(Ordering::SeqCst), 11);
    }

    #[tokio::test]
    async fn rotate_while_disabled_mints_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let rt = runtime(&dir, MemStore::default());
        let status = rt.rotate(Grant::Read).await.unwrap();
        assert!(!status.enabled && !status.running);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    /// A hand-edited token file stops the server from starting, names the
    /// file, never shows its text, and is left as it was.
    #[tokio::test]
    async fn a_hand_edited_token_file_stops_the_server_from_starting() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(token::READ_TOKEN_FILE);
        std::fs::write(&path, "my password\n").unwrap();
        let rt = runtime(&dir, MemStore::default());
        let status = rt.set(cfg(true)).await.unwrap();
        assert!(status.enabled && !status.running);
        assert!(status.share_urls.read.is_empty() && status.share_urls.full.is_empty());
        let error = status.error.unwrap();
        assert!(error.contains(&path.display().to_string()), "{error}");
        assert!(!error.contains("my password"), "{error}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "my password\n");
        assert!(matches!(
            rt.load_tokens(&cfg(true)).err(),
            Some(RuntimeError::Token(TokenError::BadFile { .. }))
        ));
    }

    /// Matching hand-set read and admin files would make the Read link an
    /// Admin credential, so the set is refused.
    #[tokio::test]
    async fn the_same_hand_set_token_for_read_and_admin_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let same = Token::mint().unwrap().to_string();
        std::fs::write(dir.path().join(token::READ_TOKEN_FILE), &same).unwrap();
        std::fs::write(dir.path().join(token::ADMIN_TOKEN_FILE), &same).unwrap();
        let rt = runtime(&dir, MemStore::default());
        let status = rt.set(cfg_admin()).await.unwrap();
        assert!(status.enabled && !status.running);
        assert!(status.share_urls.read.is_empty() && status.share_urls.admin.is_empty());
        let error = status.error.unwrap();
        assert!(error.contains("Read") && error.contains("Admin"), "{error}");
        assert!(!error.contains(&same), "{error}");
    }

    #[tokio::test]
    async fn a_failed_bind_is_reported_and_leaves_nothing_running() {
        let dir = tempfile::tempdir().unwrap();
        let rt = runtime(&dir, MemStore::default());
        let taken = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let mut busy = cfg(true);
        busy.port = taken.local_addr().unwrap().port();
        let status = rt.set(busy).await.unwrap();
        assert!(status.enabled && !status.running);
        assert!(status.error.is_some());

        // A corrected config recovers and clears the error.
        let fixed = rt.set(cfg(true)).await.unwrap();
        assert!(fixed.running && fixed.error.is_none(), "{fixed:?}");
        let off = rt.set(cfg(false)).await.unwrap();
        assert!(off.error.is_none());
    }

    #[tokio::test]
    async fn status_serialises_camel_case_and_without_tokens_strips_them() {
        let dir = tempfile::tempdir().unwrap();
        let rt = runtime(&dir, MemStore::default());
        let up = rt.set(cfg(true)).await.unwrap();
        let v = serde_json::to_value(&up).unwrap();
        assert!(
            v["shareUrls"]["read"][0]
                .as_str()
                .unwrap()
                .contains("?token=")
        );
        assert!(v["shareUrls"]["full"].is_array());
        assert_eq!(v["admin"], false);
        assert!(v.get("error").is_none());

        let public = serde_json::to_string(&up.without_tokens()).unwrap();
        assert!(!public.contains("token"), "{public}");
        let plain = up.without_tokens();
        assert!(!plain.share_urls.full.is_empty());
        assert_eq!(plain.share_urls.read, plain.share_urls.full);
        rt.set(cfg(false)).await.unwrap();
    }

    #[tokio::test]
    async fn concurrent_set_and_rotate_leave_store_and_server_in_agreement() {
        let dir = tempfile::tempdir().unwrap();
        let store = MemStore::default();
        let rt = runtime(&dir, store.clone());
        rt.set(cfg(true)).await.unwrap();

        let (a, b, c) = tokio::join!(
            rt.set(cfg(false)),
            rt.rotate(Grant::Read),
            rt.set(cfg(true)),
        );
        a.unwrap();
        b.unwrap();
        c.unwrap();

        // Whatever order they ran in, the server matches the stored config.
        let stored = store.load().unwrap();
        let status = rt.status().unwrap();
        assert_eq!(status.enabled, stored.enabled);
        assert_eq!(status.running, stored.enabled, "{status:?}");
        assert_eq!(status.share_urls.full.is_empty(), !stored.enabled);
        rt.set(cfg(false)).await.unwrap();
    }

    #[test]
    fn strip_token_drops_only_the_token() {
        assert_eq!(
            strip_token("http://192.168.1.2:20001/?token=abc"),
            "http://192.168.1.2:20001/"
        );
        assert_eq!(strip_token("http://h/?a=1&token=abc"), "http://h/?a=1");
        assert_eq!(strip_token("http://h/"), "http://h/");
    }

    #[test]
    fn debug_output_holds_no_token() {
        let urls = ShareUrls {
            read: vec!["http://h:1/?token=readsecret".into()],
            full: vec!["http://h:1/?a=1&token=fullsecret".into()],
            admin: vec!["http://h:1/?token=adminsecret".into()],
        };
        let mut status = WebAccessStatus::stopped(&WebAccessConfig::default());
        status.share_urls = urls.clone();
        for out in [format!("{urls:?}"), format!("{status:?}")] {
            for secret in ["readsecret", "fullsecret", "adminsecret"] {
                assert!(!out.contains(secret), "{out}");
            }
            assert!(out.contains("<redacted>"), "{out}");
        }
    }
}
