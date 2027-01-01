//! slows down guessing passwords

use parking_lot::Mutex;
use rocket::request::{FromRequest, Outcome, Request};
use rocket_okapi::{
    r#gen::OpenApiGenerator,
    request::{OpenApiFromRequest, RequestHeaderInput},
};
use std::{
    collections::{HashMap, VecDeque},
    convert::Infallible,
    hash::{BuildHasher, RandomState},
    net::{IpAddr, Ipv6Addr},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

/// failed logins are remembered for this long
const WINDOW: Duration = Duration::from_secs(15 * 60);
/// failed logins for the same account from the same address until that address has to wait
const MAX_PER_ADDRESS: usize = 10;
/// Failed logins for the same account from anywhere until logging in takes a solved captcha,
/// in case somebody uses lots of addresses. Locking the account instead would allow anybody
/// to keep its owner out.
const MAX_PER_ACCOUNT: usize = 100;
/// Made-up names and addresses must not fill the memory. Beyond this number of entries,
/// the ones that weren't used for the longest time are forgotten.
const MAX_ENTRIES: usize = 50_000;
/// how often entries that nobody asked for anymore are tidied up
const SWEEP_INTERVAL: Duration = Duration::from_secs(60);

/// The address is missing for the attempts from anywhere. Names are hashed to keep the entries small.
type Key = (Option<IpAddr>, u64);

#[derive(Debug, PartialEq, Eq)]
pub enum Attempt {
    /// the password may be checked
    Allowed,
    /// too many failed logins from this address, the next one is possible after this time
    Blocked(Duration),
    /// too many failed logins for this account, so the next one takes a solved captcha
    CaptchaRequired,
}

struct Attempts {
    /// the times of the attempts that count, the oldest first
    times: HashMap<Key, VecDeque<Instant>>,
    last_sweep: Instant,
}

impl Attempts {
    /// the number of attempts that still count
    fn count(&mut self, key: &Key, now: Instant) -> usize {
        let Some(times) = self.times.get_mut(key) else {
            return 0;
        };

        while times
            .front()
            .is_some_and(|time| now.duration_since(*time) >= WINDOW)
        {
            times.pop_front();
        }

        if times.is_empty() {
            self.times.remove(key);
            return 0;
        }

        times.len()
    }

    fn record(&mut self, key: Key, max: usize, now: Instant) {
        let times = self.times.entry(key).or_default();

        // more than the limit never matters, and the newest ones keep it in effect
        if times.len() >= max {
            times.pop_front();
        }

        times.push_back(now);
    }

    /// keeps the number of entries within bounds
    fn tidy_up(&mut self, now: Instant) {
        if now.duration_since(self.last_sweep) < SWEEP_INTERVAL && self.times.len() < MAX_ENTRIES {
            return;
        }

        self.last_sweep = now;
        self.times.retain(|_, times| {
            times
                .back()
                .is_some_and(|time| now.duration_since(*time) < WINDOW)
        });

        if self.times.len() >= MAX_ENTRIES {
            // Still full, so somebody is sending lots of names or owns lots of addresses.
            // Forgetting a tenth at once keeps this from happening with every single attempt.
            let mut newest = self
                .times
                .iter()
                .filter_map(|(key, times)| times.back().map(|time| (*time, *key)))
                .collect::<Vec<_>>();
            let forget = newest.len() / 10;

            newest.select_nth_unstable_by_key(forget, |(time, _)| *time);

            for (_, key) in &newest[..forget] {
                self.times.remove(key);
            }
        }
    }
}

/// Counts the failed logins per account and address, and per account from anywhere.
///
/// Attempts count before the password is checked, otherwise requests sent at the same time
/// could exceed the limits. A successful login takes them back.
pub struct LoginLimiter {
    hasher: RandomState,
    attempts: Mutex<Attempts>,
}

impl Default for LoginLimiter {
    fn default() -> Self {
        Self {
            hasher: RandomState::new(),
            attempts: Mutex::new(Attempts {
                times: HashMap::new(),
                last_sweep: Instant::now(),
            }),
        }
    }
}

impl LoginLimiter {
    /// the keys for the attempts from the address, if it is known, and from anywhere
    fn keys(&self, address: Option<IpAddr>, username: &str) -> (Option<Key>, Key) {
        // a single IPv6 user usually owns an entire /64 network
        let address = address.map(|address| match address.to_canonical() {
            IpAddr::V6(ip) => Ipv6Addr::from_bits(ip.to_bits() & (u128::MAX << 64)).into(),
            ip => ip,
        });
        let name = self.hasher.hash_one(username);

        (address.map(|address| (Some(address), name)), (None, name))
    }

    /// Register an attempt and tell whether the password may be checked.
    ///
    /// Without an address, the attempt only counts for the account. `captcha_solved` is only
    /// asked if the account takes a captcha, because a solution is used up by looking at it.
    pub fn try_attempt(
        &self,
        address: Option<IpAddr>,
        username: &str,
        captcha_solved: impl FnOnce() -> bool,
    ) -> Attempt {
        self.try_attempt_at(address, username, captcha_solved, Instant::now())
    }

    fn try_attempt_at(
        &self,
        address: Option<IpAddr>,
        username: &str,
        captcha_solved: impl FnOnce() -> bool,
        now: Instant,
    ) -> Attempt {
        let (from_address, from_anywhere) = self.keys(address, username);
        let mut attempts = self.attempts.lock();

        attempts.tidy_up(now);

        if let Some(key) = &from_address
            && attempts.count(key, now) >= MAX_PER_ADDRESS
        {
            // the oldest attempt is the next one to be forgotten
            let oldest = attempts.times[key][0];

            return Attempt::Blocked(WINDOW.saturating_sub(now.duration_since(oldest)));
        }

        if attempts.count(&from_anywhere, now) >= MAX_PER_ACCOUNT && !captcha_solved() {
            return Attempt::CaptchaRequired;
        }

        if let Some(key) = from_address {
            attempts.record(key, MAX_PER_ADDRESS, now);
        }

        attempts.record(from_anywhere, MAX_PER_ACCOUNT, now);

        Attempt::Allowed
    }

    /// the password was correct, so forget the attempts from this address
    pub fn succeeded(&self, address: Option<IpAddr>, username: &str) {
        let (from_address, from_anywhere) = self.keys(address, username);
        let mut attempts = self.attempts.lock();
        let own = from_address.map(|key| attempts.times.remove(&key).unwrap_or_default());

        let Some(times) = attempts.times.get_mut(&from_anywhere) else {
            return;
        };

        match own {
            Some(own) => {
                for time in own {
                    if let Some(i) = times.iter().position(|t| *t == time) {
                        times.remove(i);
                    }
                }
            }
            // without an address, the attempt that just succeeded is all there is to take back
            None => {
                times.pop_back();
            }
        }

        if times.is_empty() {
            attempts.times.remove(&from_anywhere);
        }
    }
}

/// Whether an address stands for a single client. An address from a private network or from
/// the machine itself rather belongs to a reverse proxy that doesn't pass on who is calling.
/// Counting attempts for it would let anybody lock everybody else out of an account.
fn identifies_a_client(address: IpAddr) -> bool {
    match address.to_canonical() {
        IpAddr::V4(ip) => {
            !(ip.is_unspecified()
                || ip.is_loopback()
                || ip.is_private()
                || ip.is_link_local()
                || ip.is_broadcast())
        }
        IpAddr::V6(ip) => {
            !(ip.is_unspecified()
                || ip.is_loopback()
                || ip.is_unique_local()
                || ip.is_unicast_link_local())
        }
    }
}

/// The address of whoever sent the request, if the server can tell.
///
/// That is the address in the header configured as `ip_header` (`X-Real-IP` by default), which
/// a reverse proxy is supposed to set, and the address of the connection otherwise.
pub struct ClientAddress(pub Option<IpAddr>);

#[rocket::async_trait]
impl<'r> FromRequest<'r> for ClientAddress {
    type Error = Infallible;

    async fn from_request(req: &'r Request<'_>) -> Outcome<Self, Self::Error> {
        static WARNED: AtomicBool = AtomicBool::new(false);

        let seen = req.client_ip();
        let address = seen.filter(|address| identifies_a_client(*address));

        if address.is_none() && !WARNED.swap(true, Ordering::Relaxed) {
            rocket::warn!(
                "Cannot tell who is calling (the address is {}), so failed logins aren't limited per address. \
                If the server runs behind a reverse proxy, let the proxy pass the address of the client in the X-Real-IP header.",
                seen.map_or("unknown".to_string(), |address| address.to_string())
            );
        }

        Outcome::Success(ClientAddress(address))
    }
}

impl OpenApiFromRequest<'_> for ClientAddress {
    fn from_request_input(
        _gen: &mut OpenApiGenerator,
        _name: String,
        _required: bool,
    ) -> rocket_okapi::Result<RequestHeaderInput> {
        Ok(RequestHeaderInput::None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(s: &str) -> Option<IpAddr> {
        Some(s.parse().unwrap())
    }

    fn entries(limiter: &LoginLimiter) -> usize {
        limiter.attempts.lock().times.len()
    }

    /// for attempts that must not take a captcha
    fn unasked() -> bool {
        panic!("nobody should ask for a captcha here")
    }

    #[test]
    fn blocks_an_address_until_the_window_is_over() {
        let limiter = LoginLimiter::default();
        let now = Instant::now();

        for _ in 0..MAX_PER_ADDRESS {
            assert_eq!(
                limiter.try_attempt_at(ip("203.0.113.1"), "admin", unasked, now),
                Attempt::Allowed
            );
        }

        assert_eq!(
            limiter.try_attempt_at(ip("203.0.113.1"), "admin", unasked, now),
            Attempt::Blocked(WINDOW)
        );
        // neither another address nor another account is affected
        assert_eq!(
            limiter.try_attempt_at(ip("203.0.113.2"), "admin", unasked, now),
            Attempt::Allowed
        );
        assert_eq!(
            limiter.try_attempt_at(ip("203.0.113.1"), "somebody", unasked, now),
            Attempt::Allowed
        );
        assert_eq!(
            limiter.try_attempt_at(ip("203.0.113.1"), "admin", unasked, now + WINDOW),
            Attempt::Allowed
        );
    }

    #[test]
    fn tells_how_long_to_wait() {
        let limiter = LoginLimiter::default();
        let now = Instant::now();
        let minute = Duration::from_secs(60);

        // one attempt per minute
        for i in 0..MAX_PER_ADDRESS as u32 {
            limiter.try_attempt_at(ip("203.0.113.1"), "admin", unasked, now + minute * i);
        }

        assert_eq!(
            limiter.try_attempt_at(ip("203.0.113.1"), "admin", unasked, now + minute * 10),
            Attempt::Blocked(minute * 5)
        );
        // trying again while being blocked doesn't make it any longer
        assert_eq!(
            limiter.try_attempt_at(ip("203.0.113.1"), "admin", unasked, now + minute * 14),
            Attempt::Blocked(minute)
        );
        // the oldest attempt is forgotten, which makes room for exactly one
        assert_eq!(
            limiter.try_attempt_at(ip("203.0.113.1"), "admin", unasked, now + minute * 15),
            Attempt::Allowed
        );
        assert_eq!(
            limiter.try_attempt_at(ip("203.0.113.1"), "admin", unasked, now + minute * 15),
            Attempt::Blocked(minute)
        );
    }

    #[test]
    fn treats_an_ipv6_network_as_one_address() {
        let limiter = LoginLimiter::default();
        let now = Instant::now();

        for i in 0..MAX_PER_ADDRESS {
            assert_eq!(
                limiter.try_attempt_at(ip(&format!("2001:db8::{i}")), "admin", unasked, now),
                Attempt::Allowed
            );
        }

        assert!(matches!(
            limiter.try_attempt_at(ip("2001:db8::ffff"), "admin", unasked, now),
            Attempt::Blocked(_)
        ));
        assert_eq!(
            limiter.try_attempt_at(ip("2001:db8:0:1::1"), "admin", unasked, now),
            Attempt::Allowed
        );
    }

    #[test]
    fn recognizes_an_ipv4_address_in_disguise() {
        let limiter = LoginLimiter::default();
        let now = Instant::now();

        for _ in 0..MAX_PER_ADDRESS {
            limiter.try_attempt_at(ip("::ffff:203.0.113.1"), "admin", unasked, now);
        }

        assert!(matches!(
            limiter.try_attempt_at(ip("203.0.113.1"), "admin", unasked, now),
            Attempt::Blocked(_)
        ));
        // and doesn't lump all of them together like the addresses of an IPv6 network
        assert_eq!(
            limiter.try_attempt_at(ip("::ffff:203.0.113.2"), "admin", unasked, now),
            Attempt::Allowed
        );
    }

    #[test]
    fn forgets_attempts_after_a_successful_login() {
        let limiter = LoginLimiter::default();
        let now = Instant::now();

        for _ in 0..MAX_PER_ADDRESS * 3 {
            assert_eq!(
                limiter.try_attempt_at(ip("203.0.113.1"), "admin", unasked, now),
                Attempt::Allowed
            );
            limiter.succeeded(ip("203.0.113.1"), "admin");
        }

        assert_eq!(entries(&limiter), 0);

        // somebody else doesn't benefit from it
        for _ in 0..MAX_PER_ADDRESS {
            limiter.try_attempt_at(ip("203.0.113.2"), "admin", unasked, now);
        }

        limiter.succeeded(ip("203.0.113.1"), "admin");

        assert!(matches!(
            limiter.try_attempt_at(ip("203.0.113.2"), "admin", unasked, now),
            Attempt::Blocked(_)
        ));
    }

    #[test]
    fn does_not_limit_without_an_address() {
        let limiter = LoginLimiter::default();
        let now = Instant::now();

        for _ in 0..MAX_PER_ADDRESS * 3 {
            assert_eq!(
                limiter.try_attempt_at(None, "admin", unasked, now),
                Attempt::Allowed
            );
        }

        // only the account knows about them
        assert_eq!(entries(&limiter), 1);

        for _ in 0..MAX_PER_ADDRESS * 3 {
            limiter.succeeded(None, "admin");
        }

        assert_eq!(entries(&limiter), 0);
    }

    #[test]
    fn asks_for_a_captcha_when_an_account_is_attacked_from_many_addresses() {
        let limiter = LoginLimiter::default();
        let now = Instant::now();

        for i in 0..MAX_PER_ACCOUNT {
            assert_eq!(
                limiter.try_attempt_at(ip(&format!("203.0.113.{i}")), "admin", unasked, now),
                Attempt::Allowed
            );
        }

        // even from an address that didn't show up before
        assert_eq!(
            limiter.try_attempt_at(ip("198.51.100.1"), "admin", || false, now),
            Attempt::CaptchaRequired
        );
        assert_eq!(
            limiter.try_attempt_at(None, "admin", || false, now),
            Attempt::CaptchaRequired
        );
        // other accounts aren't affected
        assert_eq!(
            limiter.try_attempt_at(ip("198.51.100.1"), "somebody", unasked, now),
            Attempt::Allowed
        );
        // nobody gets locked out, a solved captcha is enough
        assert_eq!(
            limiter.try_attempt_at(ip("198.51.100.1"), "admin", || true, now),
            Attempt::Allowed
        );
        // and it is over once the attempts are outdated
        assert_eq!(
            limiter.try_attempt_at(ip("198.51.100.1"), "admin", unasked, now + WINDOW),
            Attempt::Allowed
        );
    }

    #[test]
    fn refused_attempts_do_not_count() {
        let limiter = LoginLimiter::default();
        let now = Instant::now();

        for i in 0..MAX_PER_ACCOUNT {
            limiter.try_attempt_at(ip(&format!("203.0.113.{i}")), "admin", unasked, now);
        }

        // without a captcha, the address doesn't use up its own attempts
        for _ in 0..MAX_PER_ADDRESS * 2 {
            assert_eq!(
                limiter.try_attempt_at(ip("198.51.100.1"), "admin", || false, now),
                Attempt::CaptchaRequired
            );
        }

        for _ in 0..MAX_PER_ADDRESS {
            assert_eq!(
                limiter.try_attempt_at(ip("198.51.100.1"), "admin", || true, now),
                Attempt::Allowed
            );
        }

        // An address that has to wait isn't asked for a captcha, that would use up the solution.
        assert!(matches!(
            limiter.try_attempt_at(ip("198.51.100.1"), "admin", unasked, now),
            Attempt::Blocked(_)
        ));
    }

    #[test]
    fn keeps_asking_for_a_captcha_while_the_attack_goes_on() {
        let limiter = LoginLimiter::default();
        let now = Instant::now();
        let minute = Duration::from_secs(60);

        for i in 0..MAX_PER_ACCOUNT {
            limiter.try_attempt_at(ip(&format!("203.0.113.{i}")), "admin", unasked, now);
        }

        // attempts with a solved captcha count as well, only the newest ones are kept
        for i in 0..MAX_PER_ACCOUNT {
            assert_eq!(
                limiter.try_attempt_at(
                    ip(&format!("198.51.100.{i}")),
                    "admin",
                    || true,
                    now + minute * 10
                ),
                Attempt::Allowed
            );
        }

        let (_, account) = limiter.keys(None, "admin");

        assert_eq!(
            limiter.attempts.lock().times[&account].len(),
            MAX_PER_ACCOUNT
        );
        assert_eq!(
            limiter.try_attempt_at(ip("192.0.2.1"), "admin", || false, now + minute * 20),
            Attempt::CaptchaRequired
        );
        assert_eq!(
            limiter.try_attempt_at(ip("192.0.2.1"), "admin", unasked, now + minute * 25),
            Attempt::Allowed
        );
    }

    #[test]
    fn a_successful_login_does_not_count_for_the_account() {
        let limiter = LoginLimiter::default();
        let now = Instant::now();

        // the owner logs in over and over again, and mistypes the password now and then
        for _ in 0..MAX_PER_ACCOUNT {
            limiter.try_attempt_at(ip("203.0.113.1"), "admin", unasked, now);
            limiter.try_attempt_at(ip("203.0.113.1"), "admin", unasked, now);
            limiter.succeeded(ip("203.0.113.1"), "admin");
        }

        assert_eq!(entries(&limiter), 0);

        // the failed logins of somebody else stay
        for i in 0..MAX_PER_ACCOUNT - 1 {
            limiter.try_attempt_at(ip(&format!("198.51.100.{i}")), "admin", unasked, now);
        }

        limiter.try_attempt_at(ip("203.0.113.1"), "admin", unasked, now);
        limiter.succeeded(ip("203.0.113.1"), "admin");
        limiter.try_attempt_at(ip("203.0.113.1"), "admin", unasked, now);

        assert_eq!(
            limiter.try_attempt_at(ip("203.0.113.1"), "admin", || false, now),
            Attempt::CaptchaRequired
        );
    }

    #[test]
    fn stays_within_bounds() {
        let limiter = LoginLimiter::default();
        let now = Instant::now();
        let second = Duration::from_secs(1);

        // the victim, a moment before lots of made-up names arrive
        for _ in 0..MAX_PER_ADDRESS {
            limiter.try_attempt_at(ip("203.0.113.1"), "admin", unasked, now + second * 2);
        }

        for i in 0..MAX_ENTRIES + MAX_ENTRIES / 2 {
            limiter.try_attempt_at(ip("198.51.100.1"), &format!("name{i}"), unasked, now + second);
            // an attempt adds up to two entries
            assert!(entries(&limiter) <= MAX_ENTRIES + 1);
        }

        // the most recent entries are the ones that stay
        assert!(matches!(
            limiter.try_attempt_at(ip("203.0.113.1"), "admin", unasked, now + second * 3),
            Attempt::Blocked(_)
        ));
    }

    #[test]
    fn tidies_up_outdated_entries() {
        let limiter = LoginLimiter::default();
        let now = Instant::now();

        for i in 0..100 {
            limiter.try_attempt_at(ip("203.0.113.1"), &format!("name{i}"), unasked, now);
        }

        // one for the address and one for the account each
        assert_eq!(entries(&limiter), 200);

        limiter.try_attempt_at(ip("203.0.113.1"), "admin", unasked, now + WINDOW);

        assert_eq!(entries(&limiter), 2);
    }

    #[test]
    fn only_trusts_addresses_that_stand_for_a_client() {
        for address in ["203.0.113.1", "8.8.8.8", "100.64.0.1", "2001:db8::1"] {
            assert!(identifies_a_client(address.parse().unwrap()), "{address}");
        }

        for address in [
            "0.0.0.0",
            "127.0.0.1",
            "10.0.0.1",
            "172.17.0.1",
            "192.168.1.1",
            "169.254.1.1",
            "255.255.255.255",
            "::",
            "::1",
            "fd00::1",
            "fe80::1",
            "::ffff:127.0.0.1",
            "::ffff:192.168.1.1",
        ] {
            assert!(!identifies_a_client(address.parse().unwrap()), "{address}");
        }
    }
}
