use altcha_lib_rs::{Challenge, ChallengeOptions, Payload};
use base64::{Engine, prelude::BASE64_STANDARD};
use chrono::Utc;
use parking_lot::Mutex;
use rocket::{http::Status, serde::json::Json};
use std::{env, sync::OnceLock, time::Duration};
use timed_set::TimedSet;

/// whether the server is able to create and verify captchas at all
pub fn captcha_enabled() -> bool {
    env::var("ALTCHA_KEY").is_ok_and(|key| !key.is_empty())
}

/// A solution is a few hundred bytes long. Looking into one takes longer the longer it is,
/// and the login does that while all other logins wait for it.
const MAX_SOLUTION_LENGTH: usize = 2048;

/// The challenge the given solution belongs to, if the solution is correct and still in time.
fn solved_challenge(payload: &str, hmac: &str) -> Option<String> {
    if payload.len() > MAX_SOLUTION_LENGTH {
        return None;
    }

    let solution = BASE64_STANDARD
        .decode(payload)
        .ok()
        .and_then(|json| serde_json::from_slice::<Payload>(&json).ok())?;

    altcha_lib_rs::verify_solution(&solution, hmac, true)
        .is_ok()
        .then_some(solution.challenge)
}

/// Whether the given solution is correct and shows up for the first time.
fn verify_once(used: &Mutex<TimedSet<String>>, payload: &str, hmac: &str) -> bool {
    let Some(challenge) = solved_challenge(payload, hmac) else {
        return false;
    };

    // Looking it up and remembering it under one lock lets only one of two requests win.
    let mut used = used.lock();

    // The challenge is what got solved. The text around it can be written down in many
    // ways, so remembering the text would accept the same solution over and over again.
    if used.contains(&challenge) {
        return false;
    }

    used.add(challenge);

    true
}

/// Whether the given text is the solution of a captcha. Every solution is only accepted once.
pub fn verify_captcha(payload: &str) -> bool {
    static USED: OnceLock<Mutex<TimedSet<String>>> = OnceLock::new();

    let hmac = env::var("ALTCHA_KEY").unwrap_or_default();

    !hmac.is_empty()
        && verify_once(
            // remembered for longer than a challenge can be solved
            USED.get_or_init(|| Mutex::new(TimedSet::new(Duration::from_mins(15)))),
            payload,
            &hmac,
        )
}

#[get("/altcha")]
pub async fn get_altcha_challenge() -> Result<Json<Challenge>, (Status, String)> {
    let hmac = env::var("ALTCHA_KEY").unwrap_or("".to_string());

    if hmac.is_empty() {
        return Err((Status::NoContent, "altcha not enabled".to_string()));
    }

    let res = altcha_lib_rs::create_challenge(ChallengeOptions {
        hmac_key: &hmac,
        expires: Some(Utc::now() + chrono::TimeDelta::minutes(5)),
        ..Default::default()
    });
    res.map(Json)
        .map_err(|e| (Status::Conflict, format!("{:?}", e)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "a key for tests";

    /// A challenge together with the number that solves it. Nothing gets solved here,
    /// whoever has the key can choose the number.
    fn challenge(number: u64, minutes: i64) -> Challenge {
        altcha_lib_rs::create_challenge(ChallengeOptions {
            hmac_key: KEY,
            number: Some(number),
            expires: Some(Utc::now() + chrono::TimeDelta::minutes(minutes)),
            ..Default::default()
        })
        .unwrap()
    }

    /// the solution the way a client sends it
    fn solution(challenge: &Challenge, number: u64, rest: &str) -> String {
        BASE64_STANDARD.encode(format!(
            r#"{{"algorithm":"SHA-256","challenge":"{}","number":{number},"salt":"{}","signature":"{}"{rest}}}"#,
            challenge.challenge, challenge.salt, challenge.signature
        ))
    }

    fn used() -> Mutex<TimedSet<String>> {
        Mutex::new(TimedSet::new(Duration::from_mins(15)))
    }

    #[test]
    fn accepts_a_solution_once() {
        let used = used();
        let first = challenge(1234, 5);
        let second = challenge(99, 5);

        assert!(verify_once(&used, &solution(&first, 1234, ""), KEY));
        assert!(!verify_once(&used, &solution(&first, 1234, ""), KEY));
        // another challenge is another solution
        assert!(verify_once(&used, &solution(&second, 99, ""), KEY));
    }

    #[test]
    fn recognizes_a_solution_that_is_written_down_differently() {
        let seen = used();
        let first = challenge(1234, 5);
        // the part of the salt behind its parameters doesn't count
        let mut longer_salt = challenge(1234, 5);

        longer_salt.salt = format!("{}x", first.salt);
        longer_salt.challenge.clone_from(&first.challenge);
        longer_salt.signature.clone_from(&first.signature);

        assert!(verify_once(&seen, &solution(&first, 1234, ""), KEY));

        for other in [
            solution(&first, 1234, r#","took":1"#),
            solution(&first, 1234, r#","took":2 "#),
            solution(&first, 1234, r#","something":"else""#),
            solution(&longer_salt, 1234, ""),
        ] {
            // correct on its own, but the same solution as the one before
            assert!(verify_once(&used(), &other, KEY));
            assert!(!verify_once(&seen, &other, KEY));
        }
    }

    #[test]
    fn refuses_what_is_not_a_solution() {
        let used = used();
        let first = challenge(1234, 5);
        let outdated = challenge(1234, -1);

        assert!(!verify_once(&used, &solution(&first, 1235, ""), KEY));
        assert!(!verify_once(
            &used,
            &solution(&first, 1234, ""),
            "another key"
        ));
        assert!(!verify_once(&used, &solution(&outdated, 1234, ""), KEY));
        assert!(!verify_once(&used, "", KEY));
        assert!(!verify_once(&used, "not base64", KEY));
        assert!(!verify_once(
            &used,
            &BASE64_STANDARD.encode("not json"),
            KEY
        ));
        // none of that used the solution up
        assert!(verify_once(&used, &solution(&first, 1234, ""), KEY));
    }

    #[test]
    fn refuses_a_solution_that_is_far_too_long() {
        let first = challenge(1234, 5);
        let padded = |length: usize| {
            solution(
                &first,
                1234,
                &format!(r#","something":"{}""#, "a".repeat(length)),
            )
        };
        let short = padded(100);

        // what a client sends is far shorter than the limit
        assert!(solution(&first, 1234, r#","took":12345"#).len() < MAX_SOLUTION_LENGTH / 4);
        // something more doesn't hurt, so it is the length that refuses the last one
        assert!(short.len() <= MAX_SOLUTION_LENGTH);
        assert!(verify_once(&used(), &short, KEY));
        assert!(!verify_once(&used(), &padded(MAX_SOLUTION_LENGTH), KEY));
    }
}
