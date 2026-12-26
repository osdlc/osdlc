//! The limit on wrong tokens from one address.
//!
//! A token cannot be guessed, so this is defence in depth: it tells a client
//! that keeps failing to wait, and it keeps one address from filling the
//! denial log. It counts wrong tokens only. The guard compares a presented
//! token first, so a valid one passes from a limited address too. Devices can
//! share an address (a TLS proxy, NAT, loopback), and one of them must not be
//! able to lock the others out.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv6Addr};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

/// Wrong tokens an address may present within [`WINDOW`] before it is limited.
pub(crate) const ALLOWED: u32 = 10;
pub(crate) const WINDOW: Duration = Duration::from_secs(60);

/// The first limit's length. Each later one is twice the one before, up to
/// [`MAX_BACKOFF`].
pub(crate) const FIRST_BACKOFF: Duration = Duration::from_secs(30);
pub(crate) const MAX_BACKOFF: Duration = Duration::from_secs(15 * 60);

/// An address with no counted failure for this long after its last limit ended
/// starts over.
pub(crate) const FORGET_AFTER: Duration = Duration::from_secs(60 * 60);

/// Addresses remembered at once. Past it, the one that failed longest ago is
/// dropped, so a flood from many addresses cannot grow the map.
const MAX_ADDRESSES: usize = 1024;

/// What is counted together: an IPv4 address, an IPv6 /64 (one device can use
/// every address in it), or every request with no known peer.
type Key = Option<IpAddr>;

fn key(peer: Option<IpAddr>) -> Key {
    peer.map(|ip| match ip.to_canonical() {
        IpAddr::V6(v6) => IpAddr::V6(Ipv6Addr::from_bits(v6.to_bits() & (u128::MAX << 64))),
        v4 => v4,
    })
}

struct Failures {
    /// Failures counted since `since`.
    count: u32,
    since: Instant,
    /// The latest counted failure.
    last: Instant,
    /// Limits imposed so far; sets the next one's length.
    limits: u32,
    /// The end of the latest limit.
    until: Option<Instant>,
}

impl Failures {
    fn new(now: Instant) -> Self {
        Self {
            count: 0,
            since: now,
            last: now,
            limits: 0,
            until: None,
        }
    }

    /// Whether nothing it holds matters at `now` any more.
    fn stale(&self, now: Instant) -> bool {
        let quiet_since = self.until.map_or(self.last, |u| u.max(self.last));
        now.saturating_duration_since(quiet_since) >= FORGET_AFTER
    }
}

/// Wrong tokens per address, in memory.
#[derive(Default)]
pub(crate) struct FailedAttempts(Mutex<HashMap<Key, Failures>>);

impl FailedAttempts {
    /// Count a wrong token from `peer`. `Err` holds the time left when the
    /// address is limited; such an attempt is not counted, so the limit ends
    /// on time however often the client retries.
    pub(crate) fn record(&self, peer: Option<IpAddr>, now: Instant) -> Result<(), Duration> {
        let mut map = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let key = key(peer);
        if !map.contains_key(&key) && map.len() >= MAX_ADDRESSES {
            map.retain(|_, f| !f.stale(now));
            if map.len() >= MAX_ADDRESSES
                && let Some(oldest) = map.iter().min_by_key(|(_, f)| f.last).map(|(k, _)| *k)
            {
                map.remove(&oldest);
            }
        }
        let f = map.entry(key).or_insert_with(|| Failures::new(now));
        if let Some(until) = f.until
            && now < until
        {
            return Err(until - now);
        }
        if f.stale(now) {
            *f = Failures::new(now);
        }
        if now.saturating_duration_since(f.since) >= WINDOW {
            f.since = now;
            f.count = 0;
        }
        f.last = now;
        f.count += 1;
        if f.count >= ALLOWED {
            // 2^5 * 30s is past the maximum already.
            let backoff = (FIRST_BACKOFF * 2u32.pow(f.limits.min(5))).min(MAX_BACKOFF);
            f.limits += 1;
            f.until = Some(now + backoff);
            f.count = 0;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(text: &str) -> Option<IpAddr> {
        Some(text.parse().unwrap())
    }

    /// Fail until limited, all at `now`.
    fn exhaust(a: &FailedAttempts, peer: Option<IpAddr>, now: Instant) {
        for i in 0..ALLOWED {
            assert_eq!(a.record(peer, now), Ok(()), "attempt {i}");
        }
    }

    #[test]
    fn an_address_is_limited_after_repeated_failures_and_recovers() {
        let a = FailedAttempts::default();
        let t0 = Instant::now();
        let peer = ip("192.168.1.9");
        exhaust(&a, peer, t0);
        assert_eq!(a.record(peer, t0), Err(FIRST_BACKOFF));
        // Trying during the limit does not extend it.
        let nearly = FIRST_BACKOFF - Duration::from_secs(1);
        assert_eq!(a.record(peer, t0 + nearly), Err(Duration::from_secs(1)));
        assert_eq!(a.record(peer, t0 + FIRST_BACKOFF), Ok(()));
        // Another address was never affected.
        assert_eq!(a.record(ip("192.168.1.10"), t0), Ok(()));
    }

    #[test]
    fn the_backoff_doubles_to_a_maximum_and_a_quiet_address_starts_over() {
        let a = FailedAttempts::default();
        let peer = ip("127.0.0.1");
        let mut now = Instant::now();
        for secs in [30, 60, 120, 240, 480, 900, 900] {
            exhaust(&a, peer, now);
            let left = a.record(peer, now).unwrap_err();
            assert_eq!(left, Duration::from_secs(secs));
            now += left;
        }
        now += FORGET_AFTER;
        exhaust(&a, peer, now);
        assert_eq!(a.record(peer, now), Err(FIRST_BACKOFF));
    }

    #[test]
    fn slow_failures_are_never_limited() {
        let a = FailedAttempts::default();
        let mut now = Instant::now();
        for _ in 0..100 {
            assert_eq!(a.record(ip("192.168.1.9"), now), Ok(()));
            now += WINDOW / (ALLOWED - 2);
        }
    }

    #[test]
    fn an_ipv6_64_counts_as_one_address_and_a_mapped_ipv4_as_ipv4() {
        assert_eq!(key(ip("2001:db8::1")), key(ip("2001:db8::ffff:2")));
        assert_ne!(key(ip("2001:db8::1")), key(ip("2001:db8:0:1::1")));
        assert_eq!(key(ip("::ffff:192.168.1.9")), ip("192.168.1.9"));
        assert_ne!(key(ip("192.168.1.9")), key(ip("192.168.1.10")));
    }

    #[test]
    fn the_map_stays_bounded_and_drops_the_oldest_failure() {
        let a = FailedAttempts::default();
        let t0 = Instant::now();
        let peers = (0..=MAX_ADDRESSES as u32).map(|n| Some(IpAddr::from((n + 1).to_be_bytes())));
        for (i, peer) in peers.enumerate() {
            a.record(peer, t0 + Duration::from_millis(i as u64))
                .unwrap();
        }
        let map = a.0.lock().unwrap();
        assert_eq!(map.len(), MAX_ADDRESSES);
        assert!(!map.contains_key(&ip("0.0.0.1")));
        assert!(map.contains_key(&ip("0.0.0.2")));
    }
}
