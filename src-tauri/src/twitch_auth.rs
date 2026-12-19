//! Twitch Device Code (public client). No callback server, refresh token,
//! account cookie, webview credential or arbitrary OAuth/API URL.
use reqwest::{
    blocking::{Client, RequestBuilder, Response},
    header::{HeaderValue, AUTHORIZATION, RETRY_AFTER},
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::io::Read;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};
use zeroize::Zeroizing;

const DEVICE: &str = "https://id.twitch.tv/oauth2/device";
const TOKEN: &str = "https://id.twitch.tv/oauth2/token";
const VALIDATE: &str = "https://id.twitch.tv/oauth2/validate";
const STREAM_KEY: &str = "https://api.twitch.tv/helix/streams/key";
const SCOPE: &str = "channel:read:stream_key";
pub(crate) const CHAT_SCOPE: &str = "chat:read";
pub(crate) const FOLLOW_SCOPE: &str = "moderator:read:followers";
const EXTENDED_SCOPE: &str = "channel:read:stream_key chat:read moderator:read:followers";
fn scopes(extended: bool) -> &'static str { if extended { EXTENDED_SCOPE } else { SCOPE } }

const GRANT: &str = "urn:ietf:params:oauth:grant-type:device_code";
pub(crate) const ACTIVATE: &str = "https://www.twitch.tv/activate";
const DEVICE_LIMIT: Duration = Duration::from_secs(10 * 60);
const SESSION_LIMIT: Duration = Duration::from_secs(55 * 60);
const MAX_BODY_BYTES: u64 = 32 * 1024;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Problem { Offline, Setup, Denied, Expired, Revoked, Invalid, Forbidden, Remote }

impl Problem {
    fn message(self) -> &'static str {
        match self {
            Self::Offline => "Нет связи с Twitch. Проверьте интернет и повторите.",
            Self::Setup => "Twitch не принял Client ID. Проверьте регистрацию приложения типа Public.",
            Self::Denied => "Доступ не подтверждён в Twitch. Можно начать вход заново.",
            Self::Expired => "Код или сессия истекли. Войдите в Twitch ещё раз.",
            Self::Revoked => "Twitch отключил вход. Войдите снова или используйте ручной ключ.",
            Self::Invalid => "Ответ Twitch не совпал с этим приложением, аккаунтом или разрешением. Вход не завершён.",
            Self::Forbidden => "Twitch пока не разрешает получить ключ для этого канала. Проверьте настройки трансляций в Twitch.",
            Self::Remote => "Twitch временно не отвечает на запрос. Повторите или используйте ручной ключ.",
        }
    }
}

pub(crate) struct DeviceReply {
    device_code: Zeroizing<String>,
    user_code: String,
    expires_in: u64,
    interval: u64,
}
#[derive(Deserialize)]
struct DeviceWire { device_code: String, user_code: String, expires_in: u64, interval: u64 }
#[derive(Deserialize)]
struct TokenWire { access_token: String, token_type: String }
#[derive(Deserialize)]
struct ErrorWire { message: String }
#[derive(Deserialize)]
pub(crate) struct Identity { client_id: String, login: String, user_id: String, scopes: Vec<String>, expires_in: u64 }
#[derive(Deserialize)]
struct StreamWire { data: Vec<StreamKeyWire> }
#[derive(Deserialize)]
struct StreamKeyWire { stream_key: String }

impl Identity {
    fn valid(&self, id: &str, requested: &str) -> bool {
        self.client_id == id && (1..=25).contains(&self.user_id.len())
            && self.user_id.bytes().all(|b| b.is_ascii_digit())
            && (1..=25).contains(&self.login.len())
            && self.login.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
            && self.scopes.iter().any(|s| s == SCOPE)
            && self.scopes.iter().all(|s| requested.split_whitespace().any(|want| want == s))
            && self.expires_in > 0
    }
}
pub(crate) enum Poll { Pending, Slow(u64), Denied, Expired, Authorized(Zeroizing<String>) }
pub(crate) trait Api: Send + Sync + 'static {
    fn device(&self, id: &str, requested: &str) -> Result<DeviceReply, Problem>;
    fn exchange(&self, id: &str, code: &str, requested: &str) -> Result<Poll, Problem>;
    fn validate(&self, token: &str) -> Result<Identity, Problem>;
    fn stream_key(&self, id: &str, user: &str, token: &str) -> Result<Zeroizing<String>, Problem>;
}

pub(crate) struct TwitchHttp { client: Option<Client> }
impl TwitchHttp {
    fn new() -> Self {
        Self { client: Client::builder()
            .https_only(true).redirect(reqwest::redirect::Policy::none()).no_proxy()
            .timeout(Duration::from_secs(10)).connect_timeout(Duration::from_secs(5))
            .user_agent("Rassvet-Studio/0.3.1")
            .build().ok() }
    }
    fn client(&self) -> Result<&Client, Problem> { self.client.as_ref().ok_or(Problem::Offline) }
}
fn read_body<T: DeserializeOwned>(r: Response) -> Result<T, Problem> {
    if r.content_length().is_some_and(|n| n > MAX_BODY_BYTES) { return Err(Problem::Invalid); }
    let mut body = Zeroizing::new(Vec::new());
    r.take(MAX_BODY_BYTES + 1).read_to_end(&mut body).map_err(|_| Problem::Offline)?;
    if body.len() as u64 > MAX_BODY_BYTES { return Err(Problem::Invalid); }
    serde_json::from_slice(&body).map_err(|_| Problem::Invalid)
}
fn auth(request: RequestBuilder, scheme: &str, token: &str) -> Result<RequestBuilder, Problem> {
    let source = Zeroizing::new(format!("{scheme} {token}"));
    let mut value = HeaderValue::from_bytes(source.as_bytes()).map_err(|_| Problem::Invalid)?;
    value.set_sensitive(true);
    Ok(request.header(AUTHORIZATION, value))
}
fn valid_opaque(s: &str, min: usize, max: usize) -> bool {
    (min..=max).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}
fn valid_client(id: &str) -> bool {
    (12..=96).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

impl Api for TwitchHttp {
    fn device(&self, id: &str, requested: &str) -> Result<DeviceReply, Problem> {
        let response = self.client()?.post(DEVICE).form(&[("client_id", id), ("scopes", requested)])
            .send().map_err(|_| Problem::Offline)?;
        if !response.status().is_success() {
            return Err(if matches!(response.status().as_u16(), 400 | 401 | 403) { Problem::Setup } else { Problem::Remote });
        }
        let d: DeviceWire = read_body(response)?;
        // Ignore the remote verification_uri entirely: browser launch is fixed to Twitch below.
        Ok(DeviceReply { device_code: Zeroizing::new(d.device_code), user_code: d.user_code,
            expires_in: d.expires_in, interval: d.interval })
    }
    fn exchange(&self, id: &str, code: &str, requested: &str) -> Result<Poll, Problem> {
        let response = self.client()?.post(TOKEN).form(&[
            ("client_id", id), ("scopes", requested), ("device_code", code), ("grant_type", GRANT),
        ]).send().map_err(|_| Problem::Offline)?;
        let status = response.status().as_u16();
        match status {
            200 => {
                let wire: TokenWire = read_body(response)?;
                let token = Zeroizing::new(wire.access_token);
                if !wire.token_type.eq_ignore_ascii_case("bearer") || !valid_opaque(&token, 12, 512) {
                    return Err(Problem::Invalid);
                }
                Ok(Poll::Authorized(token))
            }
            429 => Ok(Poll::Slow(response.headers().get(RETRY_AFTER)
                .and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok()).unwrap_or(0))),
            400 | 401 | 403 => {
                let failure: ErrorWire = read_body(response).unwrap_or_else(|_| ErrorWire { message: String::new() });
                match failure.message.to_ascii_lowercase().as_str() {
                    "authorization_pending" => Ok(Poll::Pending),
                    "slow_down" => Ok(Poll::Slow(0)),
                    "access_denied" | "access denied" | "authorization_declined" => Ok(Poll::Denied),
                    "expired_token" | "invalid device code" | "expired device code" => Ok(Poll::Expired),
                    _ if status == 403 => Ok(Poll::Denied),
                    _ => Err(Problem::Setup),
                }
            }
            500..=599 => Err(Problem::Remote),
            _ => Err(Problem::Invalid),
        }
    }
    fn validate(&self, token: &str) -> Result<Identity, Problem> {
        let response = auth(self.client()?.get(VALIDATE), "OAuth", token)?
            .send().map_err(|_| Problem::Offline)?;
        match response.status().as_u16() {
            200 => read_body(response),
            401 | 403 => Err(Problem::Revoked),
            429 | 500..=599 => Err(Problem::Remote),
            _ => Err(Problem::Invalid),
        }
    }
    fn stream_key(&self, id: &str, user: &str, token: &str) -> Result<Zeroizing<String>, Problem> {
        let response = auth(self.client()?.get(STREAM_KEY).header("Client-Id", id)
            .query(&[("broadcaster_id", user)]), "Bearer", token)?
            .send().map_err(|_| Problem::Offline)?;
        match response.status().as_u16() {
            200 => {
                let mut wire: StreamWire = read_body(response)?;
                if wire.data.len() != 1 { return Err(Problem::Invalid); }
                let key = Zeroizing::new(wire.data.remove(0).stream_key);
                if !valid_opaque(&key, 16, 192) || key.contains('.') { return Err(Problem::Invalid); }
                Ok(key)
            }
            401 => Err(Problem::Revoked),
            403 => Err(Problem::Forbidden),
            429 | 500..=599 => Err(Problem::Remote),
            _ => Err(Problem::Invalid),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct View {
    phase: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    login: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    user_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    expires_in: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    poll_after_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    issue: Option<&'static str>,
    can_chat: bool,
    can_followers: bool,
}

struct Waiting {
    device_code: Zeroizing<String>, user_code: String, deadline: Instant, next: Instant,
    interval: Duration, busy: bool, failures: u8, issue: Option<Problem>, requested: &'static str,
}
struct Signed {
    token: Zeroizing<String>, login: String, user_id: String, deadline: Instant, key_busy: bool,
    requested: &'static str, can_chat: bool, can_followers: bool,
}
enum Phase { Idle, Starting, Waiting(Waiting), Signed(Signed), Error(Problem) }
struct Inner { generation: u64, phase: Phase }
pub(crate) struct Service<A> { client_id: Option<String>, api: A, inner: Mutex<Inner> }

pub(crate) type TwitchAuth = Service<TwitchHttp>;
pub(crate) struct OverlayCredential {
    pub(crate) generation: u64,
    pub(crate) client_id: String,
    pub(crate) login: String,
    pub(crate) user_id: String,
    pub(crate) token: Zeroizing<String>,
    pub(crate) deadline: Instant,
    pub(crate) can_chat: bool,
    pub(crate) can_followers: bool,
}
impl<A: Api> Service<A> {
    pub(crate) fn overlay_credentials(&self, now: Instant) -> Option<OverlayCredential> {
        let mut i = self.lock();
        expire(&mut i, now);
        let Phase::Signed(s) = &i.phase else { return None };
        Some(OverlayCredential { generation: i.generation, client_id: self.client_id.clone()?,
            login: s.login.clone(), user_id: s.user_id.clone(), token: s.token.clone(),
            deadline: s.deadline, can_chat: s.can_chat, can_followers: s.can_followers })
    }
    pub(crate) fn overlay_current(&self, generation: u64, now: Instant) -> bool {
        let mut i = self.lock();
        expire(&mut i, now);
        i.generation == generation && matches!(i.phase, Phase::Signed(_))
    }
    pub(crate) fn overlay_validate_failed(&self, generation: u64, token: &str) -> bool {
        if !self.overlay_current(generation, Instant::now()) { return false; }
        matches!(self.api.validate(token), Err(Problem::Revoked))
    }
    pub(crate) fn overlay_revoked(&self, generation: u64) {
        let mut i = self.lock();
        if i.generation == generation && matches!(i.phase, Phase::Signed(_)) {
            invalidate(&mut i, Phase::Error(Problem::Revoked));
        }
    }
}


impl TwitchAuth {
    pub(crate) fn from_env() -> Self {
        let id = std::env::var("RASSVET_TWITCH_CLIENT_ID").ok()
            .or_else(|| option_env!("RASSVET_TWITCH_CLIENT_ID").map(str::to_owned))
            .map(|s| s.trim().to_owned());
        Self::new(id, TwitchHttp::new())
    }
}
fn invalidate(inner: &mut Inner, phase: Phase) {
    inner.generation = inner.generation.wrapping_add(1);
    inner.phase = phase;
}
fn expire(inner: &mut Inner, now: Instant) {
    if match &inner.phase {
        Phase::Waiting(w) => now >= w.deadline,
        Phase::Signed(s) => now >= s.deadline,
        _ => false,
    } { invalidate(inner, Phase::Error(Problem::Expired)); }
}
fn render(inner: &Inner, now: Instant, configured: bool) -> View {
    let mut v = View { phase: if configured { "idle" } else { "unconfigured" },
        login: None, user_code: None, expires_in: None, poll_after_ms: None, issue: None, can_chat: false, can_followers: false };
    if !configured { return v; }
    match &inner.phase {
        Phase::Idle => (),
        Phase::Starting => v.phase = "starting",
        Phase::Waiting(w) => {
            v.phase = "waiting";
            v.user_code = Some(w.user_code.clone());
            v.expires_in = Some(w.deadline.saturating_duration_since(now).as_secs() + 1);
            v.poll_after_ms = Some(w.next.saturating_duration_since(now).as_millis() as u64);
            v.issue = w.issue.map(Problem::message);
        }
        Phase::Signed(s) => {
            v.phase = "signed";
            v.login = Some(s.login.clone());
            v.can_chat = s.can_chat; v.can_followers = s.can_followers;
            v.expires_in = Some(s.deadline.saturating_duration_since(now).as_secs() + 1);
        }
        Phase::Error(e) => { v.phase = "error"; v.issue = Some(e.message()); }
    }
    v
}

impl<A: Api> Service<A> {
    fn new(client_id: Option<String>, api: A) -> Self {
        Self { client_id: client_id.filter(|s| valid_client(s)), api,
            inner: Mutex::new(Inner { generation: 0, phase: Phase::Idle }) }
    }
    fn lock(&self) -> MutexGuard<'_, Inner> { self.inner.lock().unwrap_or_else(|p| p.into_inner()) }
    fn client(&self) -> Result<&str, String> {
        self.client_id.as_deref().ok_or_else(|| "Для входа нужен публичный Twitch Client ID.".into())
    }
    pub(crate) fn view(&self, now: Instant) -> View {
        let mut i = self.lock(); expire(&mut i, now); render(&i, now, self.client_id.is_some())
    }
    pub(crate) fn cancel(&self, disconnect: bool, now: Instant) -> View {
        let mut i = self.lock();
        if disconnect || !matches!(i.phase, Phase::Signed(_)) { invalidate(&mut i, Phase::Idle); }
        render(&i, now, self.client_id.is_some())
    }
    pub(crate) fn open_browser(&self) -> Result<(), String> {
        let now = Instant::now();
        if self.view(now).phase != "waiting" { return Err("Сначала запросите код входа.".into()); }
        open::that_detached(ACTIVATE).map_err(|_| "Откройте twitch.tv/activate в обычном браузере.".into())
    }
    #[cfg(test)]
    pub(crate) fn begin(&self, now: Instant) -> Result<View, String> { self.begin_with(false, now) }
    pub(crate) fn begin_with(&self, extended: bool, now: Instant) -> Result<View, String> {
        let requested = scopes(extended);
        let id = self.client()?;
        let generation = {
            let mut i = self.lock(); expire(&mut i, now);
            if matches!(i.phase, Phase::Starting | Phase::Waiting(_) | Phase::Signed(_)) {
                return Ok(render(&i, now, true));
            }
            invalidate(&mut i, Phase::Starting);
            i.generation
        };
        let request = self.api.device(id, requested);
        let completed = now.max(Instant::now());
        let mut i = self.lock();
        if i.generation != generation { return Ok(render(&i, completed, true)); }
        i.phase = match request {
            Ok(d) if valid_opaque(&d.device_code, 12, 512)
                && (4..=20).contains(&d.user_code.len())
                && d.user_code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                && d.expires_in > 0 && (1..=600).contains(&d.interval) => {
                let expires = DEVICE_LIMIT.min(Duration::from_secs(d.expires_in));
                let interval = Duration::from_secs(d.interval.max(5));
                Phase::Waiting(Waiting { device_code: d.device_code, user_code: d.user_code,
                    deadline: completed + expires, next: completed + interval, interval,
                    busy: false, failures: 0, issue: None, requested })
            }
            Ok(_) => Phase::Error(Problem::Invalid),
            Err(p) => Phase::Error(p),
        };
        Ok(render(&i, completed, true))
    }
    pub(crate) fn poll(&self, now: Instant) -> Result<View, String> {
        let id = self.client()?;
        let (generation, code, requested) = {
            let mut i = self.lock(); expire(&mut i, now);
            let generation = i.generation;
            if let Phase::Waiting(w) = &mut i.phase {
                if w.busy || now < w.next { return Ok(render(&i, now, true)); }
                w.busy = true; w.next = now + w.interval;
                (generation, w.device_code.clone(), w.requested)
            } else { return Ok(render(&i, now, true)); }
        };
        let result = self.api.exchange(id, &code, requested);
        let validated = if let Ok(Poll::Authorized(token)) = &result {
            // Validate once before signing in, even after a successful exchange.
            let i = self.lock();
            if i.generation != generation { return Ok(render(&i, now, true)); }
            drop(i);
            Some(self.api.validate(token).and_then(|info| {
                if info.valid(id, requested) { Ok(info) } else { Err(Problem::Invalid) }
            }))
        } else { None };
        let completed = now.max(Instant::now());
        let mut i = self.lock(); expire(&mut i, completed);
        if i.generation != generation { return Ok(render(&i, completed, true)); }
        let Phase::Waiting(w) = &mut i.phase else { return Ok(render(&i, completed, true)); };
        w.busy = false;
        match result {
            Ok(Poll::Pending) => { w.issue = None; w.failures = 0; },
            Ok(Poll::Slow(retry)) => {
                w.interval = (w.interval + Duration::from_secs(5)).max(Duration::from_secs(retry.min(600)));
                w.next = completed + w.interval;
                w.failures = 0;
            }
            Ok(Poll::Denied) => i.phase = Phase::Error(Problem::Denied),
            Ok(Poll::Expired) => i.phase = Phase::Error(Problem::Expired),
            Ok(Poll::Authorized(token)) => {
                i.phase = match validated.expect("validation runs for authorized token") {
                    Ok(info) => Phase::Signed(Signed { token, login: info.login, user_id: info.user_id,
                        deadline: completed + SESSION_LIMIT.min(Duration::from_secs(info.expires_in)),
                        key_busy: false, requested,
                        can_chat: info.scopes.iter().any(|s| s == CHAT_SCOPE),
                        can_followers: info.scopes.iter().any(|s| s == FOLLOW_SCOPE) }),
                    Err(p) => Phase::Error(p),
                };
            }
            Err(p @ (Problem::Offline | Problem::Remote)) if w.failures < 3 => {
                w.failures += 1; w.issue = Some(p);
                w.next = completed + w.interval.max(Duration::from_secs(5 * u64::from(w.failures)));
            }
            Err(p) => i.phase = Phase::Error(p),
        }
        Ok(render(&i, completed, true))
    }

    /// The caller can only consume a key on a verified, current session. It
    /// should start the explicitly confirmed local encoder without returning
    /// either the token or the derived key in IPC.
    pub(crate) fn with_key<R>(
        &self, expected_login: &str, now: Instant,
        consume: impl FnOnce(Zeroizing<String>, u64) -> Result<R, String>,
    ) -> Result<R, String> {
        let id = self.client()?;
        let (generation, expected_user, token, requested) = {
            let mut i = self.lock(); expire(&mut i, now);
            let generation = i.generation;
            let Phase::Signed(s) = &mut i.phase else { return Err("Сначала войдите в Twitch.".into()); };
            if s.login != expected_login { return Err("Аккаунт Twitch изменился. Подтвердите канал ещё раз.".into()); }
            if s.key_busy { return Err("Студия уже готовит подключение Twitch.".into()); }
            s.key_busy = true;
            (generation, s.user_id.clone(), s.token.clone(), s.requested)
        };
        let key = self.api.validate(&token).and_then(|info| {
            if !info.valid(id, requested) || info.user_id != expected_user || info.login != expected_login {
                return Err(Problem::Invalid);
            }
            let mut i = self.lock(); expire(&mut i, now.max(Instant::now()));
            if i.generation != generation { return Err(Problem::Denied); }
            drop(i);
            self.api.stream_key(id, &expected_user, &token)
        });
        let mut i = self.lock(); expire(&mut i, now.max(Instant::now()));
        if i.generation != generation { return Err("Вход в Twitch отменён или аккаунт изменился.".into()); }
        if let Phase::Signed(s) = &mut i.phase { s.key_busy = false; }
        match key {
            // Hold the generation guard through native start: a simultaneous
            // logout cannot authorize a different pending attempt.
            Ok(k) => consume(k, generation),
            Err(p) => {
                if matches!(p, Problem::Revoked | Problem::Invalid) { invalidate(&mut i, Phase::Error(p)); }
                Err(p.message().into())
            }
        }
    }
}

#[cfg(test)]
#[path = "twitch_auth_tests.rs"]
mod tests;

