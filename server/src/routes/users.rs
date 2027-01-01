use crate::{
    HitsterConfig,
    login_limiter::{Attempt, ClientAddress, LoginLimiter},
    responses::{
        GetUserError, MessageResponse, RegisterUserError, UserLoginError, UserLogoutError,
        UserStatsResponse, UsersResponse,
    },
    routes::captcha::{captcha_enabled, verify_captcha},
    services::ServiceStore,
    users::{
        UserAuthenticator, UserCookie, UserLoginPayload, UserPayload, UserRegistrationPayload,
    },
};
use argon2::{
    Argon2,
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString, rand_core::OsRng},
};
use hitster_core::{Permissions, Token, User};
use petname::{Generator, Petnames};
use rand::{SeedableRng, Rng, rng};
use rand_chacha::ChaCha8Rng;
use rocket::{
    State,
    http::{Cookie, CookieJar},
    serde::json::Json,
};
use rocket_db_pools::{Connection, sqlx};
use rocket_okapi::openapi;
use serde_json;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

// internals

fn generate_token() -> String {
    let mut rng = rng();
    let mut token_gen = ChaCha8Rng::seed_from_u64(rng.next_u64());
    let mut b = [0u8; 16];
    token_gen.fill_bytes(&mut b);

    u128::from_le_bytes(b).to_string()
}

/// a fresh token of the given session
fn new_token(session: Uuid) -> Token {
    Token {
        token: generate_token(),
        expiration_time: OffsetDateTime::now_utc() + Duration::hours(1),
        refresh_time: OffsetDateTime::now_utc() + Duration::days(7),
        session: Some(session),
    }
}

fn generate_virtual_user(svc: &ServiceStore) -> (User, Token) {
    let mut u = User {
        id: Uuid::new_v4(),
        name: Petnames::default().generate_one(3, "-").unwrap(),
        r#virtual: true,
        tokens: vec![],
        password: "".into(),
        permissions: Permissions::default(),
    };

    let t = new_token(Uuid::new_v4());

    u.tokens.push(t.clone());

    svc.user_service().lock().add(u.clone());

    (u, t)
}

/// Guests have no password, and a stored hash that cannot be read counts as a wrong password.
fn password_matches(user: &User, password: &str) -> bool {
    !user.r#virtual
        && PasswordHash::new(&user.password).is_ok_and(|hash| {
            Argon2::default()
                .verify_password(password.as_bytes(), &hash)
                .is_ok()
        })
}

/// Replace an expired token that can still be refreshed.
///
/// Every login on every device is a session of its own. Only the tokens of the session the
/// given token belongs to are touched, so other devices stay logged in and a logout can end
/// exactly one session. Returns the token to hand out and whether the tokens of the user changed.
fn continue_session(user: &mut User, token: &str) -> (Token, bool) {
    let now = OffsetDateTime::now_utc();
    let known = user
        .tokens
        .iter()
        .find(|t| t.token == token)
        .and_then(|t| t.session);

    if let Some(newest) = user
        .tokens
        .iter()
        .filter(|t| known.is_some() && t.session == known && t.expiration_time > now)
        .max_by_key(|t| t.expiration_time)
    {
        // another request of this session already got a new token
        return (newest.clone(), false);
    }

    // a token from before sessions were introduced starts its session here
    let session = known.unwrap_or_else(Uuid::new_v4);
    let new = new_token(session);

    user.tokens.retain_mut(|t| {
        if t.token == token {
            // stays for requests that were sent before the new token arrived
            t.session = Some(session);
            true
        } else {
            t.refresh_time >= now && t.session != Some(session)
        }
    });
    user.tokens.push(new.clone());

    (new, true)
}

/// The tokens of a user as they are right now, for whoever holds `token_changes`.
///
/// A copy from before waiting for the turn might be outdated: another device of the account
/// may have logged in or out or renewed its token in the meantime.
async fn current_tokens(
    user: &User,
    svc: &ServiceStore,
    db: &mut Connection<HitsterConfig>,
) -> Option<Vec<Token>> {
    let cached = svc.user_service().lock().get_by_id(user.id);

    if let Some(cached) = cached {
        return Some(cached.tokens);
    }

    if user.r#virtual {
        // guests only exist in memory
        return None;
    }

    sqlx::query_as::<_, User>("SELECT * FROM users WHERE id = ?")
        .bind(user.id)
        .fetch_optional(&mut ***db)
        .await
        .ok()
        .flatten()
        .map(|stored| stored.tokens)
}

fn set_cookies(user: &User, token: &Token, cookies: &CookieJar<'_>) {
    let mut uc = UserCookie::from(user);

    uc.valid_until = token.expiration_time;

    cookies.add_private(Cookie::build(("id", token.token.clone())).expires(token.refresh_time));
    cookies.add(
        Cookie::build(("user", serde_json::to_string(&uc).unwrap()))
            .http_only(false)
            .expires(token.refresh_time),
    );
}

async fn handle_existing_token(
    token: &str,
    user: &UserCookie,
    svc: &ServiceStore,
    cookies: &CookieJar<'_>,
    mut db: Connection<HitsterConfig>,
) -> User {
    // Also makes requests with the same expired token wait for each other, so the second one
    // finds the token the first one created instead of creating another one.
    let _token_changes = svc.token_changes().await;

    let u = svc
        .user_service()
        .lock()
        .get_by_username(user.name.as_str());

    rocket::debug!(
        "user {} ({}) is trying to authorize with token {}",
        user.id,
        user.name,
        token
    );

    if let Some(mut u) = u {
        // the user already exists within the user service

        rocket::debug!("user found within the user service");

        if let Some(t) = u.tokens.iter().find(|t| t.token == token) {
            // the token exists for the user

            rocket::debug!("token found: {}", serde_json::to_string(&t).unwrap());

            if t.expiration_time < OffsetDateTime::now_utc()
                && t.refresh_time > OffsetDateTime::now_utc()
            {
                // token expired, but can still be refreshed
                let (t, changed) = continue_session(&mut u, token);

                if changed {
                    svc.user_service().lock().add(u.clone());

                    if !u.r#virtual {
                        let _ = sqlx::query("UPDATE users SET tokens = ? WHERE id = ?")
                            .bind(serde_json::to_string(&u.tokens).unwrap())
                            .bind(u.id)
                            .execute(&mut **db)
                            .await;
                    }

                    rocket::debug!("new token {} generated", t.token);
                }

                set_cookies(&u, &t, cookies);
                return u;
            }

            if t.refresh_time < OffsetDateTime::now_utc() {
                // token refresh time is up and you're not logged in anymore
                let (u, t) = generate_virtual_user(svc);

                rocket::debug!(
                    "token cannot be refreshed anymore, new user {} ({}) with token {} generated",
                    u.id,
                    u.name,
                    t.token
                );

                set_cookies(&u, &t, cookies);
                return u;
            }

            // token didn't expire yet, so just return the user as-is
            rocket::debug!("token is still valid");

            return u;
        }

        // user exists, but token doesn't exist anymore
        // we'll generate a new virtual user for you

        let (u, t) = generate_virtual_user(svc);

        rocket::debug!("user exists, but token is unknown");
        rocket::debug!(
            "new user {} ({}) with token {} generated",
            u.id,
            u.name,
            t.token
        );

        set_cookies(&u, &t, cookies);
        return u;
    }
    // user doesn't exist within the user service, but might still exist within the db
    if user.r#virtual {
        // nope, its a virtual one
        let (u, t) = generate_virtual_user(svc);

        rocket::debug!(
            "new virtual user {} ({}) with token {} generated to replace unknown virtual user",
            u.id,
            u.name,
            t.token
        );

        set_cookies(&u, &t, cookies);
        return u;
    }

    let name = user.name.as_str();

    if let Some(mut u) = sqlx::query_as::<_, User>("SELECT * FROM users WHERE name = ?")
        .bind(name)
        .fetch_optional(&mut **db)
        .await
        .unwrap()
    {
        // user exists within the db

        rocket::debug!("user found within the database");

        if let Some(t) = u.tokens.iter().find(|t| t.token == token) {
            // we found the token

            rocket::debug!("token found: {}", serde_json::to_string(&t).unwrap());

            if t.expiration_time < OffsetDateTime::now_utc()
                && t.refresh_time > OffsetDateTime::now_utc()
            {
                // token expired, but can still be refreshed
                let (t, changed) = continue_session(&mut u, token);

                // into memory first, that is where the next request looks for the new token
                svc.user_service().lock().add(u.clone());

                if changed {
                    let _ = sqlx::query("UPDATE users SET tokens = ? WHERE id = ?")
                        .bind(serde_json::to_string(&u.tokens).unwrap())
                        .bind(u.id)
                        .execute(&mut **db)
                        .await;

                    rocket::debug!("new token {} generated", t.token);
                }

                set_cookies(&u, &t, cookies);
                return u;
            }

            if t.refresh_time < OffsetDateTime::now_utc() {
                // token refresh time is up and you're not logged in anymore
                let (u, t) = generate_virtual_user(svc);

                rocket::debug!(
                    "token cannot be refreshed anymore, new user {} ({}) with token {} generated",
                    u.id,
                    u.name,
                    t.token
                );

                set_cookies(&u, &t, cookies);
                return u;
            }

            // token didn't expire yet, so just return the user as-is
            svc.user_service().lock().add(u.clone());

            rocket::debug!("token is still valid");

            return u;
        }

        // user exists, but token doesn't exist anymore
        // we'll generate a new virtual user for you

        let (u, t) = generate_virtual_user(svc);

        rocket::debug!("user exists, but token is unknown");
        rocket::debug!(
            "new user {} ({}) with token {} generated",
            u.id,
            u.name,
            t.token
        );

        set_cookies(&u, &t, cookies);
        return u;
    }
    // user doesn't even exist within the db
    let (u, t) = generate_virtual_user(svc);

    set_cookies(&u, &t, cookies);

    rocket::debug!("user doesn't exist");
    rocket::debug!(
        "new user {} ({}) with token {} generated",
        u.id,
        u.name,
        t.token
    );

    u
}

/// # Retrieve a list of all users
///
/// The object returned contains all users currently known by the server.

#[openapi(tag = "Users")]
#[get("/users")]
pub fn get_all(serv: &State<ServiceStore>) -> Json<UsersResponse> {
    Json(UsersResponse {
        users: serv
            .user_service()
            .lock()
            .get_all()
            .iter()
            .map(|u| u.into())
            .collect::<Vec<_>>(),
    })
}

/// # Get all info about a certain user
///
/// Retrieve all known info about a specific user. user_id must be identical to a user's id, either returned by POST /users, or by GET /users.
/// The info here is currently identical with what you get with GET /users, but that might change later.

#[openapi(tag = "Users")]
#[get("/users/<user_id>")]
pub fn get(user_id: &str, serv: &State<ServiceStore>) -> Result<Json<UserPayload>, GetUserError> {
    if let Ok(u) = Uuid::parse_str(user_id) {
        match serv.user_service().lock().get_by_id(u) {
            Some(u) => Ok(Json((&u).into())),
            None => Err(GetUserError {
                message: "user id not found".into(),
                http_status_code: 404,
            }),
        }
    } else {
        Err(GetUserError {
            message: "user id is not valid".into(),
            http_status_code: 404,
        })
    }
}

/// # Get statistics for a user
///
/// Returns lifetime counters for the given user. 404s if no user with that id exists,
/// matching the behavior of GET /users/<user_id>.

#[openapi(tag = "Users")]
#[get("/users/<user_id>/stats")]
pub async fn get_stats(
    user_id: &str,
    serv: &State<ServiceStore>,
) -> Result<Json<UserStatsResponse>, GetUserError> {
    let user_id = Uuid::parse_str(user_id).map_err(|_| GetUserError {
        message: "user id is not valid".into(),
        http_status_code: 404,
    })?;

    if serv.user_service().lock().get_by_id(user_id).is_none() {
        return Err(GetUserError {
            message: "user id not found".into(),
            http_status_code: 404,
        });
    }

    Ok(Json(serv.stats_service().get_user_stats(user_id).await))
}

/// # User login
///
/// The user will log in with the provided username and password
/// If successful, two cookies will be created/refreshed:
///
/// * a private one that contains the token used to authenticate against the server
///
/// * a public one that contains user id, validity information and the user's permissions
///
/// After 10 failed logins for an account within 15 minutes, the address they came from has to wait.
/// The same goes for 100 failed logins from one address, no matter for which accounts.
/// After 100 failed logins for an account within 15 minutes, no matter where they came from,
/// logging in takes the solution of a captcha, provided that the server is configured to offer captchas.

#[openapi(tag = "Users")]
#[post("/users/login", format = "json", data = "<credentials>")]
pub async fn login(
    credentials: Json<UserLoginPayload>,
    user: Option<UserAuthenticator>,
    mut db: Connection<HitsterConfig>,
    cookies: &CookieJar<'_>,
    serv: &State<ServiceStore>,
    limiter: &State<LoginLimiter>,
    address: ClientAddress,
) -> Result<Json<UserPayload>, UserLoginError> {
    // before looking at the account, so the answer doesn't tell whether it exists
    match limiter.try_attempt(address.0, &credentials.username, || {
        // without a key there are no captchas, and nobody must be locked out because of that
        !captcha_enabled()
            || credentials
                .altcha_token
                .as_deref()
                .is_some_and(verify_captcha)
    }) {
        Attempt::Allowed => {}
        Attempt::Blocked(wait) => {
            return Err(UserLoginError {
                message: "too many failed logins, please try again later".into(),
                // rounded up, the attempt right after would still be too early otherwise
                retry_after: Some((wait.as_secs() + u64::from(wait.subsec_nanos() > 0)).max(1)),
                captcha_required: false,
                http_status_code: 429,
            });
        }
        Attempt::CaptchaRequired => {
            return Err(UserLoginError {
                message: "too many failed logins for this account, a captcha is required".into(),
                retry_after: None,
                captcha_required: true,
                http_status_code: 403,
            });
        }
    }

    let u = serv
        .user_service()
        .lock()
        .get_by_username(credentials.username.as_str());

    if let Some(mut u) = u {
        if password_matches(&u, &credentials.password) {
            limiter.succeeded(address.0, &credentials.username);

            // only now, checking a password takes long
            let _token_changes = serv.token_changes().await;

            if let Some(tokens) = current_tokens(&u, serv, &mut db).await {
                u.tokens = tokens;
            }

            // every login is a session of its own
            let t = new_token(Uuid::new_v4());

            set_cookies(&u, &t, cookies);

            if let Some(cu) = user {
                serv.user_service().lock().remove(cu.0.id);
            }

            u.tokens.push(t);

            u.tokens = u
                .tokens
                .into_iter()
                .filter(|t| t.refresh_time >= OffsetDateTime::now_utc())
                .collect::<_>();

            let _ = sqlx::query("UPDATE users SET tokens = ? WHERE id = ?")
                .bind(serde_json::to_string(&u.tokens).unwrap())
                .bind(u.id)
                .execute(&mut **db)
                .await;

            serv.user_service().lock().add(u.clone());

            return Ok(Json((&u).into()));
        } else {
            return Err(UserLoginError {
                message: "incorrect user credentials".into(),
                retry_after: None,
                captcha_required: false,
                http_status_code: 401,
            });
        }
    }

    let name = credentials.username.as_str();

    if let Some(mut u) = sqlx::query_as::<_, User>("SELECT * FROM users WHERE name = ?")
        .bind(name)
        .fetch_optional(&mut **db)
        .await
        .unwrap()
    {
        if password_matches(&u, &credentials.password) {
            limiter.succeeded(address.0, &credentials.username);

            // only now, checking a password takes long
            let _token_changes = serv.token_changes().await;

            if let Some(tokens) = current_tokens(&u, serv, &mut db).await {
                u.tokens = tokens;
            }

            // every login is a session of its own
            let t = new_token(Uuid::new_v4());

            set_cookies(&u, &t, cookies);

            u.tokens.push(t);

            u.tokens = u
                .tokens
                .into_iter()
                .filter(|t| t.refresh_time >= OffsetDateTime::now_utc())
                .collect::<_>();

            let _ = sqlx::query("UPDATE users SET tokens = ? WHERE id = ?")
                .bind(serde_json::to_string(&u.tokens).unwrap())
                .bind(u.id)
                .execute(&mut **db)
                .await;

            serv.user_service().lock().add(u.clone());

            return Ok(Json((&u).into()));
        } else {
            return Err(UserLoginError {
                message: "incorrect user credentials".into(),
                retry_after: None,
                captcha_required: false,
                http_status_code: 401,
            });
        }
    }

    Err(UserLoginError {
        message: "incorrect user credentials".into(),
        retry_after: None,
        captcha_required: false,
        http_status_code: 401,
    })
}

/// # Register a new user
///
/// Register a new user with a given username and password

#[openapi(tag = "Users")]
#[post("/users/register", format = "json", data = "<credentials>")]
pub async fn register(
    mut credentials: Json<UserRegistrationPayload>,
    mut user: UserAuthenticator,
    mut db: Connection<HitsterConfig>,
    cookies: &CookieJar<'_>,
    svc: &State<ServiceStore>,
) -> Result<Json<MessageResponse>, RegisterUserError> {
    if !verify_captcha(&credentials.altcha_token) {
        return Err(RegisterUserError {
            message: "altcha solution incorrect".into(),
            http_status_code: 403,
        });
    }

    let salt = SaltString::generate(&mut OsRng);
    let argon2 = Argon2::default();
    credentials.password = argon2
        .hash_password(credentials.password.as_bytes(), &salt)
        .unwrap()
        .to_string();

    let name = credentials.username.as_str();

    if sqlx::query_as::<_, User>("SELECT * FROM users WHERE name = ?")
        .bind(name)
        .fetch_optional(&mut **db)
        .await
        .unwrap()
        .is_some()
    {
        Err(RegisterUserError {
            message: "username is already in use".into(),
            http_status_code: 409,
        })
    } else if !user.0.r#virtual {
        Err(RegisterUserError {
            message: "A user is already authenticated and registered.".into(),
            http_status_code: 405,
        })
    } else if sqlx::query(
        "INSERT INTO users (id, name, password, tokens, permissions) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(user.0.id)
    .bind(credentials.username.as_str())
    .bind(credentials.password.as_str())
    .bind(serde_json::to_string(&user.0.tokens).unwrap())
    .bind(Permissions::default().bits())
    .execute(&mut **db)
    .await
    .is_ok()
    {
        user.0.name.clone_from(&credentials.username);
        user.0.password.clone_from(&credentials.password);
        user.0.r#virtual = false;
        user.0.permissions = Permissions::default();

        let token = cookies
            .get_private("id")
            .map(|c| c.value().to_string())
            .and_then(|t| user.0.tokens.iter().find(|ti| ti.token == t))
            .unwrap();

        set_cookies(&user.0, token, cookies);

        svc.user_service().lock().add(user.0);

        Ok(Json(MessageResponse {
            message: "user registered".into(),
            r#type: "success".into(),
        }))
    } else {
        Err(RegisterUserError {
            message: "error while creating a database entry.".into(),
            http_status_code: 500,
        })
    }
}

/// the tokens that remain when the session the given token belongs to ends
fn without_session(tokens: Vec<Token>, token: &str) -> Vec<Token> {
    let session = tokens
        .iter()
        .find(|t| t.token == token)
        .and_then(|t| t.session);

    tokens
        .into_iter()
        // Tokens from before sessions were introduced cannot be told apart, and the older ones
        // of this device would still be accepted, also after the one in use got its session
        // by being renewed. So all of them have to go with every logout.
        .filter(|t| t.session.is_some() && t.session != session)
        .collect::<_>()
}

/// # Logout user
///
/// Ends the session of the device that sends the request and clears its cookies.
/// Other devices of the same account stay logged in.

#[openapi(tag = "Users")]
#[post("/users/logout")]
pub async fn logout(
    user: UserAuthenticator,
    serv: &State<ServiceStore>,
    mut db: Connection<HitsterConfig>,
    cookies: &CookieJar<'_>,
) -> Result<Json<MessageResponse>, UserLogoutError> {
    let mut user = user.0;
    // the authenticator only succeeds with that cookie
    let token = cookies
        .get_private("id")
        .map(|c| c.value().to_string())
        .unwrap_or_default();

    let _token_changes = serv.token_changes().await;

    // the tokens were looked up before it was the turn of this request
    match current_tokens(&user, serv, &mut db).await {
        Some(tokens) => user.tokens = tokens,
        None if user.r#virtual => {}
        None => {
            rocket::warn!(
                "Failed to end a session of user {}: its tokens cannot be read",
                user.id
            );

            return Err(UserLogoutError {
                message: "error while ending the session".into(),
                http_status_code: 500,
            });
        }
    }

    user.tokens = without_session(user.tokens, &token);

    // the tokens in the database are what counts after a restart or a break, so don't
    // pretend to be logged out as long as they are still in there
    if !user.r#virtual
        && let Err(err) = sqlx::query("UPDATE users SET tokens = ? WHERE id = ?")
            .bind(serde_json::to_string(&user.tokens).unwrap())
            .bind(user.id)
            .execute(&mut **db)
            .await
    {
        rocket::warn!("Failed to end a session of user {}: {err}", user.id);

        return Err(UserLogoutError {
            message: "error while ending the session".into(),
            http_status_code: 500,
        });
    }

    let games = serv.game_service();

    for game in games.get_all(Some(&user)).iter() {
        let _ = games.leave(&game.id, &user, None);
    }

    cookies.remove_private("id");
    cookies.remove("user");
    // another device gets the user back from the database with its next request
    serv.user_service().lock().remove(user.id);

    Ok(Json(MessageResponse {
        message: "logged out".into(),
        r#type: "success".into(),
    }))
}

/// # (re)authorize user
///
/// This endpoint is necessary to update a user's token.
/// The current token of the user is always just valid for a certain amount of time.
/// The user however also got a second token that can be used to refresh the first token.
/// This endpoint will check that the first token is either valid, or refreshes the first token with the refresh token.
/// Cookies will be updated accordingly.
/// If tokens are invalid or no token exists at all, a virtual user will be created and authorized instead.

#[openapi(tag = "Users")]
#[get("/users/auth")]
pub async fn authorize(
    db: Connection<HitsterConfig>,
    cookies: &CookieJar<'_>,
    serv: &State<ServiceStore>,
) -> Json<MessageResponse> {
    let token = cookies
        .get_private("id")
        .map(|cookie| cookie.value().to_string());

    let user = cookies
        .get("user")
        .and_then(|cookie| serde_json::from_str::<UserCookie>(cookie.value()).ok());

    if let Some(user) = user.as_ref()
        && let Some(token) = token.as_ref()
    {
        handle_existing_token(token, user, serv, cookies, db).await;

        Json(MessageResponse {
            message: "success".into(),
            r#type: "success".into(),
        })
    } else {
        let (u, t) = generate_virtual_user(serv);

        rocket::debug!(
            "new user {} ({}) authorized with token {}",
            u.id,
            u.name,
            t.token
        );

        set_cookies(&u, &t, cookies);

        Json(MessageResponse {
            message: "success".into(),
            r#type: "success".into(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn token(name: &str, session: Option<Uuid>, expires_in: Duration) -> Token {
        Token {
            token: name.into(),
            expiration_time: OffsetDateTime::now_utc() + expires_in,
            refresh_time: OffsetDateTime::now_utc() + Duration::days(7),
            session,
        }
    }

    fn user(tokens: Vec<Token>) -> User {
        User {
            id: Uuid::new_v4(),
            name: "somebody".into(),
            password: "".into(),
            tokens,
            r#virtual: false,
            permissions: Permissions::default(),
        }
    }

    fn names(tokens: &[Token]) -> Vec<&str> {
        tokens.iter().map(|t| t.token.as_str()).collect::<_>()
    }

    #[test]
    fn refreshing_keeps_other_devices_logged_in() {
        let (here, there) = (Uuid::new_v4(), Uuid::new_v4());
        let mut u = user(vec![
            token("here-old", Some(here), Duration::hours(-3)),
            token("here", Some(here), Duration::hours(-1)),
            token("there", Some(there), Duration::hours(-2)),
            token("legacy", None, Duration::hours(-2)),
        ]);

        let (new, changed) = continue_session(&mut u, "here");

        assert!(changed);
        assert_eq!(new.session, Some(here));
        assert_eq!(
            names(&u.tokens),
            vec!["here", "there", "legacy", new.token.as_str()]
        );
    }

    #[test]
    fn requests_of_one_session_share_the_new_token() {
        let here = Uuid::new_v4();
        let mut u = user(vec![
            token("here", Some(here), Duration::hours(-1)),
            token("there", Some(Uuid::new_v4()), Duration::minutes(30)),
        ]);

        let (first, _) = continue_session(&mut u, "here");
        let (second, changed) = continue_session(&mut u, "here");

        assert!(!changed);
        assert_eq!(first, second);
        // the valid token of the other device is none of our business
        assert_ne!(first.token, "there");
    }

    #[test]
    fn old_tokens_start_a_session_when_they_get_refreshed() {
        let mut u = user(vec![
            token("mine", None, Duration::hours(-1)),
            token("other", None, Duration::minutes(30)),
        ]);

        let (first, changed) = continue_session(&mut u, "mine");

        assert!(changed);
        assert!(first.session.is_some());
        assert_eq!(u.tokens[0].session, first.session);
        assert_eq!(u.tokens[1].session, None);

        // a request that still carries the old token ends up in the same session
        let (second, changed) = continue_session(&mut u, "mine");

        assert!(!changed);
        assert_eq!(first, second);
    }

    #[test]
    fn logout_ends_one_session() {
        let (here, there) = (Uuid::new_v4(), Uuid::new_v4());
        let tokens = vec![
            token("here-old", Some(here), Duration::hours(-1)),
            token("here", Some(here), Duration::minutes(30)),
            token("there", Some(there), Duration::minutes(30)),
            token("legacy", None, Duration::minutes(30)),
        ];

        assert_eq!(names(&without_session(tokens, "here")), vec!["there"]);
    }

    #[test]
    fn logout_drops_the_old_tokens_a_renewal_left_behind() {
        // what the server stored before sessions were introduced: the token before the
        // current one, and the current one
        let mut u = user(vec![
            token("before", None, Duration::hours(-2)),
            token("current", None, Duration::hours(-1)),
        ]);

        let (new, _) = continue_session(&mut u, "current");

        assert_eq!(
            names(&u.tokens),
            vec!["before", "current", new.token.as_str()]
        );
        // "before" could still be renewed by whoever has a copy of it
        assert!(without_session(u.tokens, &new.token).is_empty());
    }

    #[test]
    fn logout_with_an_old_token_drops_all_old_tokens() {
        let tokens = vec![
            token("mine-old", None, Duration::hours(-1)),
            token("mine", None, Duration::minutes(30)),
            token("there", Some(Uuid::new_v4()), Duration::minutes(30)),
        ];

        assert_eq!(names(&without_session(tokens, "mine")), vec!["there"]);
    }

    #[test]
    fn stored_tokens_without_a_session_are_still_readable() {
        let stored = r#"[{"token":"1","expiration_time":"2026-01-01T00:00:00Z","refresh_time":"2026-01-08T00:00:00Z"}]"#;
        let tokens = serde_json::from_str::<Vec<Token>>(stored).unwrap();

        assert_eq!(tokens[0].session, None);
        // and they are written the way they were
        assert!(!serde_json::to_string(&tokens).unwrap().contains("session"));
    }

    #[test]
    fn guests_and_broken_hashes_never_match() {
        let mut u = user(vec![]);

        u.password = "not a hash".into();
        assert!(!password_matches(&u, "not a hash"));

        u.password = "".into();
        u.r#virtual = true;
        assert!(!password_matches(&u, ""));
    }
}
