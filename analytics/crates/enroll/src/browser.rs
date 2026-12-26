//! Short-lived broker logins for the portal's live view (ADR-0005), and the API the portal
//! gets them from (`--portal-listen`, compose network only, shared secret).
//!
//! One login per open page: it can only read, is pinned to its own client ID, and ends unless
//! the page renews it. Mosquitto's plugin knows no expiry, so this module keeps it, in memory.
//! After a restart nothing is known about older logins, so [`clear_unknown`] removes them all
//! and the open pages ask for new ones.
//!
//! The same API tells the portal which version of this service runs.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use anyhow::{Result, bail};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, Request, State},
    http::{StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use enroll_proto::BROWSER_PREFIX;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tracing::{info, warn};

use crate::{
    dynsec::{Dynsec, is_not_found},
    store::random_hex,
};

pub const BROWSER_ROLE: &str = "browser";

/// Browsers slow down the timers of background tabs to one per minute, so a page that renews
/// every minute needs a login that outlasts a few of them.
const TTL: Duration = Duration::from_secs(300);
const SWEEP_EVERY: Duration = Duration::from_secs(15);
/// Open pages per user. One more ends the user's oldest login.
const MAX_PER_OWNER: usize = 20;
/// The shared secret has to be a generated one.
pub const MIN_SECRET_LEN: usize = 32;

struct Login {
    /// The portal's user ID.
    owner: String,
    expires_at: Instant,
}

/// Which logins exist and until when. Knows nothing about the broker.
#[derive(Default)]
struct Book(Mutex<HashMap<String, Login>>);

impl Book {
    /// Adds a login. Returns the ones the owner loses for it.
    fn add(&self, username: &str, owner: &str, now: Instant) -> Vec<String> {
        let mut logins = self.0.lock().expect("logins");
        let mut owned: Vec<_> = logins
            .iter()
            .filter(|(_, l)| l.owner == owner)
            .map(|(name, l)| (l.expires_at, name.clone()))
            .collect();
        owned.sort();
        let excess = (owned.len() + 1).saturating_sub(MAX_PER_OWNER);
        let evicted: Vec<String> = owned.into_iter().take(excess).map(|(_, n)| n).collect();
        for name in &evicted {
            logins.remove(name);
        }
        logins.insert(
            username.to_owned(),
            Login {
                owner: owner.to_owned(),
                expires_at: now + TTL,
            },
        );
        evicted
    }

    /// False when the login is gone, has expired or belongs to someone else.
    fn renew(&self, username: &str, owner: &str, now: Instant) -> bool {
        match self.0.lock().expect("logins").get_mut(username) {
            Some(l) if l.owner == owner && l.expires_at > now => {
                l.expires_at = now + TTL;
                true
            }
            _ => false,
        }
    }

    fn contains(&self, username: &str) -> bool {
        self.0.lock().expect("logins").contains_key(username)
    }

    fn take_expired(&self, now: Instant) -> Vec<String> {
        self.take(|l| l.expires_at <= now)
    }

    fn take_owned(&self, owner: &str) -> Vec<String> {
        self.take(|l| l.owner == owner)
    }

    fn take(&self, which: impl Fn(&Login) -> bool) -> Vec<String> {
        self.0
            .lock()
            .expect("logins")
            .extract_if(|_, l| which(l))
            .map(|(name, _)| name)
            .collect()
    }

    /// Puts a login back that the broker did not delete, so the next sweep tries again.
    fn retry(&self, username: String, now: Instant) {
        self.0.lock().expect("logins").insert(
            username,
            Login {
                owner: String::new(),
                expires_at: now,
            },
        );
    }
}

pub struct Browsers {
    book: Book,
    dynsec: Dynsec,
}

impl Browsers {
    pub fn new(dynsec: Dynsec) -> Self {
        Self {
            book: Book::default(),
            dynsec,
        }
    }

    /// Deletes logins from the broker, which also disconnects them. True when all are gone.
    async fn delete(&self, usernames: Vec<String>) -> bool {
        let mut all = true;
        for username in usernames {
            match self.dynsec.delete_client(&username).await {
                Ok(()) => {}
                Err(e) if is_not_found(&e) => {}
                Err(e) => {
                    warn!("removing browser login {username}: {e:#}");
                    self.book.retry(username, Instant::now());
                    all = false;
                }
            }
        }
        all
    }

    /// Removes logins from before a restart. Runs once the broker is reachable.
    pub async fn clear_unknown(&self) -> Result<()> {
        let old = self
            .dynsec
            .list_clients()
            .await?
            .into_iter()
            .filter(|c| c.roles.iter().any(|r| r.rolename == BROWSER_ROLE))
            .map(|c| c.username)
            .filter(|name| !self.book.contains(name))
            .collect();
        self.delete(old).await;
        Ok(())
    }

    pub async fn sweep_forever(&self) {
        loop {
            tokio::time::sleep(SWEEP_EVERY).await;
            self.delete(self.book.take_expired(Instant::now())).await;
        }
    }
}

struct PortalApi {
    browsers: Arc<Browsers>,
    secret: String,
}

/// `secret`: at least [`MIN_SECRET_LEN`] characters, checked by the caller.
pub fn portal_router(browsers: Arc<Browsers>, secret: String) -> Router {
    let api = Arc::new(PortalApi { browsers, secret });
    Router::new()
        .route("/portal/v1/version", get(version))
        .route("/portal/v1/browser-logins", post(create))
        .route("/portal/v1/browser-logins/{username}/renew", post(renew))
        .route("/portal/v1/browser-logins/revoke", post(revoke))
        .layer(DefaultBodyLimit::max(4 * 1024))
        // Outermost, so nothing is parsed for a caller without the secret.
        .layer(middleware::from_fn_with_state(api.clone(), require_secret))
        .with_state(api)
}

async fn require_secret(State(api): State<Arc<PortalApi>>, req: Request, next: Next) -> Response {
    let given = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.as_bytes().strip_prefix(b"Bearer "));
    match given {
        Some(given) if same_secret(given, api.secret.as_bytes()) => next.run(req).await,
        _ => StatusCode::UNAUTHORIZED.into_response(),
    }
}

/// Compares in constant time, so the response time says nothing about the secret.
fn same_secret(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0, |diff, (x, y)| diff | (x ^ y)) == 0
}

#[derive(Deserialize)]
struct Owner {
    /// The portal's user ID.
    owner: String,
}

#[derive(Serialize)]
struct Credentials {
    username: String,
    password: String,
    client_id: String,
}

async fn create(State(api): State<Arc<PortalApi>>, Json(body): Json<Owner>) -> Response {
    match create_login(&api.browsers, &body.owner).await {
        Ok(credentials) => {
            info!(username = %credentials.username, owner = %body.owner, "browser login created");
            (StatusCode::CREATED, Json(credentials)).into_response()
        }
        Err(e) => {
            warn!("creating a browser login: {e:#}");
            unavailable()
        }
    }
}

async fn create_login(browsers: &Browsers, owner: &str) -> Result<Credentials> {
    let username = format!("{BROWSER_PREFIX}{}", random_hex(8)?);
    let password = random_hex(20)?;
    // Noted before it exists: if creating it fails halfway, the sweep still removes it.
    let evicted = browsers.book.add(&username, owner, Instant::now());
    browsers.delete(evicted).await;
    browsers
        .dynsec
        .ensure_client(
            &username,
            &password,
            Some(&username),
            &[BROWSER_ROLE],
            "portal: live view",
        )
        .await?;
    // Revoked while the broker was still creating it, so that delete found nothing.
    if !browsers.book.contains(&username) {
        browsers.delete(vec![username]).await;
        bail!("revoked meanwhile");
    }
    Ok(Credentials {
        client_id: username.clone(),
        username,
        password,
    })
}

/// `404` tells the page to ask for a new login.
async fn renew(
    State(api): State<Arc<PortalApi>>,
    Path(username): Path<String>,
    Json(body): Json<Owner>,
) -> StatusCode {
    if api
        .browsers
        .book
        .renew(&username, &body.owner, Instant::now())
    {
        StatusCode::NO_CONTENT
    } else {
        StatusCode::NOT_FOUND
    }
}

/// Ends all logins of a user, when they sign out or are deactivated.
async fn revoke(State(api): State<Arc<PortalApi>>, Json(body): Json<Owner>) -> Response {
    let logins = api.browsers.book.take_owned(&body.owner);
    info!(owner = %body.owner, count = logins.len(), "browser logins revoked");
    if api.browsers.delete(logins).await {
        StatusCode::NO_CONTENT.into_response()
    } else {
        unavailable()
    }
}

/// What the image was built from (its Dockerfile); `null` in a local build.
async fn version() -> Json<serde_json::Value> {
    let var = |name| std::env::var(name).ok().filter(|v| !v.is_empty());
    Json(json!({ "version": var("APP_VERSION"), "commit": var("APP_COMMIT") }))
}

fn unavailable() -> Response {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(json!({ "error": "the broker did not answer" })),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use tower::ServiceExt;

    use super::*;

    const SECRET: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn logins_end_unless_renewed() {
        let book = Book::default();
        let start = Instant::now();
        book.add("web-1", "ada", start);
        book.add("web-2", "ada", start);

        let later = start + TTL / 2;
        assert!(book.renew("web-1", "ada", later));
        assert!(!book.renew("web-1", "emil", later), "someone else's login");
        assert!(!book.renew("web-3", "ada", later), "unknown login");

        let expired = start + TTL;
        assert!(
            !book.renew("web-2", "ada", expired),
            "expired, not yet swept"
        );
        assert_eq!(book.take_expired(expired), ["web-2"]);
        assert!(book.contains("web-1"));
        assert_eq!(book.take_expired(later + TTL), ["web-1"]);
    }

    #[test]
    fn revoking_only_hits_the_owner() {
        let book = Book::default();
        let now = Instant::now();
        book.add("web-1", "ada", now);
        book.add("web-2", "emil", now);
        assert_eq!(book.take_owned("ada"), ["web-1"]);
        assert!(!book.renew("web-1", "ada", now));
        assert!(book.renew("web-2", "emil", now));
    }

    #[test]
    fn oldest_login_makes_room() {
        let book = Book::default();
        let start = Instant::now();
        for i in 0..MAX_PER_OWNER {
            let at = start + Duration::from_secs(i as u64);
            assert!(book.add(&format!("web-{i}"), "ada", at).is_empty());
        }
        assert!(book.add("web-other", "emil", start).is_empty());
        assert_eq!(book.add("web-new", "ada", start), ["web-0"]);
    }

    #[test]
    fn failed_deletes_are_tried_again() {
        let book = Book::default();
        let now = Instant::now();
        book.add("web-1", "ada", now);
        book.take_owned("ada");
        book.retry("web-1".into(), now);
        assert!(!book.renew("web-1", "ada", now), "revoked stays revoked");
        assert!(!book.renew("web-1", "", now));
        assert_eq!(book.take_expired(now), ["web-1"]);
    }

    #[tokio::test]
    async fn tells_the_portal_its_version() {
        let dynsec = Dynsec::connect("mqtt://127.0.0.1:9", "test", "u", "p").unwrap();
        let app = portal_router(Arc::new(Browsers::new(dynsec)), SECRET.into());
        let get = async |auth: &str| {
            let req = Request::get("/portal/v1/version")
                .header(header::AUTHORIZATION, auth)
                .body(Body::empty())
                .unwrap();
            app.clone().oneshot(req).await.unwrap()
        };
        assert_eq!(get("Bearer no").await.status(), StatusCode::UNAUTHORIZED);
        let response = get(&format!("Bearer {SECRET}")).await;
        assert_eq!(response.status(), StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), 1024)
            .await
            .unwrap();
        let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
        // A test build has neither.
        assert_eq!(body, json!({ "version": null, "commit": null }));
    }

    #[tokio::test]
    async fn needs_the_secret() {
        // Port 9 (discard): nothing answers, and nothing has to.
        let dynsec = Dynsec::connect("mqtt://127.0.0.1:9", "test", "u", "p").unwrap();
        let app = portal_router(Arc::new(Browsers::new(dynsec)), SECRET.into());
        let status = async |auth: Option<&str>| {
            let mut req = Request::post("/portal/v1/browser-logins/revoke")
                .header(header::CONTENT_TYPE, "application/json");
            if let Some(auth) = auth {
                req = req.header(header::AUTHORIZATION, auth);
            }
            let req = req.body(Body::from(r#"{"owner":"ada"}"#)).unwrap();
            app.clone().oneshot(req).await.unwrap().status()
        };
        assert_eq!(status(None).await, StatusCode::UNAUTHORIZED);
        assert_eq!(status(Some("Bearer ")).await, StatusCode::UNAUTHORIZED);
        assert_eq!(status(Some(SECRET)).await, StatusCode::UNAUTHORIZED);
        let wrong = format!("Bearer {}", SECRET.replace('0', "1"));
        assert_eq!(status(Some(&wrong)).await, StatusCode::UNAUTHORIZED);
        let right = format!("Bearer {SECRET}");
        assert_eq!(status(Some(&right)).await, StatusCode::NO_CONTENT);
    }
}
