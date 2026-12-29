use std::net::IpAddr;

use serde::{Deserialize, Serialize};

/// Which addresses the server listens on.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub enum Listen {
    /// 127.0.0.1 only.
    #[default]
    Loopback,
    /// 0.0.0.0: every interface. The share links and the `Host` check cover
    /// the addresses the machine has now, on the bound port, including one
    /// it gains after the server started. A new address shows up within about
    /// two seconds, because `serve` rereads the interface list at most that
    /// often.
    AllInterfaces,
    /// Exactly these addresses.
    Interfaces(Vec<IpAddr>),
}

impl Listen {
    /// True when every address this listens on is loopback.
    pub fn is_loopback_only(&self) -> bool {
        match self {
            Listen::Loopback => true,
            Listen::AllInterfaces => false,
            Listen::Interfaces(ips) => ips.iter().all(IpAddr::is_loopback),
        }
    }
}

/// The user-facing web-access settings. The default is disabled, loopback.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WebAccessConfig {
    /// Whether the server runs at all. [`crate::serve`] refuses a disabled
    /// config.
    pub enabled: bool,
    /// Which addresses to listen on.
    pub listen: Listen,
    /// 0 asks the OS for a free port.
    pub port: u16,
    /// Whether a device may have the admin grant at all, by pairing or by the
    /// admin link. Off: no code can be opened for it, every admin device is
    /// forgotten, and [`Self::admin_link`] has no effect.
    pub admin: bool,
    /// Whether there is an admin link too. It needs [`Self::admin`]. Off: the
    /// admin token is not minted or loaded, so presenting it grants nothing,
    /// and no admin links are published.
    ///
    /// Pairing is the safer way in, so this is off by default. Everyone who
    /// sees the link has the admin grant until it is rotated, and a link can
    /// leak through a chat, the history or a photo. Say so where a person turns
    /// this on.
    pub admin_link: bool,
}

impl WebAccessConfig {
    /// True when a server started for `self` can serve `other` as it is:
    /// they differ at most in `enabled`, `admin` and `admin_link`, which only
    /// change the tokens. Any other field, including one added later, needs a restart.
    pub(crate) fn same_bind(&self, other: &Self) -> bool {
        let rebased = Self {
            enabled: other.enabled,
            admin: other.admin,
            admin_link: other.admin_link,
            ..self.clone()
        };
        rebased == *other
    }
}

impl Default for WebAccessConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            listen: Listen::Loopback,
            port: 0,
            admin: false,
            admin_link: false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_bind_ignores_only_the_token_switches() {
        let on = WebAccessConfig {
            enabled: true,
            port: 20015,
            ..WebAccessConfig::default()
        };
        let admin_off = WebAccessConfig {
            enabled: false,
            admin: true,
            admin_link: true,
            ..on.clone()
        };
        assert!(on.same_bind(&admin_off));
        let moved = WebAccessConfig {
            port: 20016,
            ..on.clone()
        };
        assert!(!on.same_bind(&moved));
        let wider = WebAccessConfig {
            listen: Listen::AllInterfaces,
            ..on.clone()
        };
        assert!(!on.same_bind(&wider));
    }

    #[test]
    fn default_is_disabled_loopback() {
        let c = WebAccessConfig::default();
        assert!(!c.enabled);
        assert_eq!(c.listen, Listen::Loopback);
        assert!(!c.admin && !c.admin_link);
    }

    #[test]
    fn admin_and_its_link_default_off_when_absent_from_stored_config() {
        let c: WebAccessConfig = serde_json::from_str(r#"{"enabled":true}"#).unwrap();
        assert!(!c.admin && !c.admin_link);
        // A config stored before `admin_link` existed.
        let c: WebAccessConfig = serde_json::from_str(r#"{"admin":true}"#).unwrap();
        assert!(c.admin && !c.admin_link);
    }

    #[test]
    fn serde_is_camel_case_and_round_trips() {
        let c = WebAccessConfig {
            enabled: true,
            listen: Listen::AllInterfaces,
            port: 8080,
            admin: true,
            admin_link: true,
        };
        let json = serde_json::to_string(&c).unwrap();
        assert_eq!(
            json,
            r#"{"enabled":true,"listen":"allInterfaces","port":8080,"admin":true,"adminLink":true}"#
        );
        assert_eq!(serde_json::from_str::<WebAccessConfig>(&json).unwrap(), c);
        let ips = serde_json::json!({"listen": {"interfaces": ["192.168.1.5"]}});
        let c: WebAccessConfig = serde_json::from_value(ips).unwrap();
        assert_eq!(
            c.listen,
            Listen::Interfaces(vec!["192.168.1.5".parse().unwrap()])
        );
    }
}
