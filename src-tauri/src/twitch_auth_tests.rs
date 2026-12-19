
use super::*;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};

const CLIENT: &str = "qa_only_public_client";
const RAW_DEVICE: &str = "synthetic-native-device-code";
const RAW_TOKEN: &str = "synthetic-native-token-only";
const RAW_KEY: &str = "synthetic_native_key_only";
const OWNER: &str = "314159265";
const LOGIN: &str = "qa_studio_only";

struct Fake {
    exchange: Mutex<VecDeque<Result<Poll, Problem>>>,
    proof: Mutex<VecDeque<Result<Identity, Problem>>>,
    starts: AtomicUsize,
    polls: AtomicUsize,
    keys: AtomicUsize,
}
impl Default for Fake {
    fn default() -> Self {
        Self {
            exchange: Mutex::default(),
            proof: Mutex::default(),
            starts: AtomicUsize::default(),
            polls: AtomicUsize::default(),
            keys: AtomicUsize::default(),
        }
    }
}
fn proof() -> Identity {
    Identity {
        client_id: CLIENT.into(),
        login: LOGIN.into(),
        user_id: OWNER.into(),
        scopes: vec![SCOPE.into()],
        expires_in: 14_400,
    }
}
impl Api for Fake {
    fn device(&self, id: &str, requested: &str) -> Result<DeviceReply, Problem> {
        assert_eq!(id, CLIENT);
        assert!(requested==SCOPE || requested==EXTENDED_SCOPE);
        self.starts.fetch_add(1, Ordering::SeqCst);
        Ok(DeviceReply {
            device_code: Zeroizing::new(RAW_DEVICE.into()),
            user_code: "QATEST88".into(),
            expires_in: 1800,
            interval: 5,
        })
    }
    fn exchange(&self, id: &str, code: &str, requested: &str) -> Result<Poll, Problem> {
        assert_eq!((id, code), (CLIENT, RAW_DEVICE));
        assert!(requested==SCOPE || requested==EXTENDED_SCOPE);
        self.polls.fetch_add(1, Ordering::SeqCst);
        self.exchange.lock().unwrap().pop_front().unwrap_or(Ok(Poll::Pending))
    }
    fn validate(&self, token: &str) -> Result<Identity, Problem> {
        assert_eq!(token, RAW_TOKEN);
        self.proof.lock().unwrap().pop_front().unwrap_or_else(|| Ok(proof()))
    }
    fn stream_key(&self, id: &str, user: &str, token: &str) -> Result<Zeroizing<String>, Problem> {
        assert_eq!((id, user, token), (CLIENT, OWNER, RAW_TOKEN));
        self.keys.fetch_add(1, Ordering::SeqCst);
        Ok(Zeroizing::new(RAW_KEY.into()))
    }
}
fn signed(t: &Service<Fake>, now: Instant) {
    t.begin(now).unwrap();
    t.api.exchange.lock().unwrap().push_back(Ok(Poll::Authorized(Zeroizing::new(RAW_TOKEN.into()))));
    assert_eq!(t.poll(now + Duration::from_secs(6)).unwrap().phase, "signed");
}
#[test]
fn public_view_never_contains_native_secrets_or_url_from_provider() {
    let a = Service::new(Some(CLIENT.into()), Fake::default());
    let now = Instant::now();
    let v = a.begin(now).unwrap();
    assert_eq!(v.phase, "waiting");
    let public = serde_json::to_string(&v).unwrap();
    assert!(public.contains("QATEST88"));
    for s in [RAW_DEVICE, RAW_KEY, RAW_TOKEN, OWNER, CLIENT] {
        assert!(!public.contains(s));
    }
    assert_eq!(ACTIVATE, "https://www.twitch.tv/activate");
    assert_eq!(a.poll(now + Duration::from_secs(4)).unwrap().phase, "waiting");
    assert_eq!(a.api.polls.load(Ordering::SeqCst), 0);
    assert_eq!(a.begin(now).unwrap().phase, "waiting");
    assert_eq!(a.api.starts.load(Ordering::SeqCst), 1);
    let b = Service::new(None, Fake::default());
    assert_eq!(b.view(now).phase, "unconfigured");
    assert!(b.begin(now).is_err());
    assert_eq!(b.api.starts.load(Ordering::SeqCst), 0);
}
#[test]
fn permission_cancel_then_expiry_without_stale_retention() {
    let a = Service::new(Some(CLIENT.into()), Fake::default());
    let now = Instant::now();
    a.begin(now).unwrap();
    assert_eq!(a.cancel(false, now).phase, "idle");
    assert_eq!(a.poll(now + Duration::from_secs(30)).unwrap().phase, "idle");
    assert_eq!(a.api.polls.load(Ordering::SeqCst), 0);
    a.begin(now).unwrap();
    assert_eq!(a.view(now + Duration::from_secs(601)).phase, "error");
    assert!(a.poll(now + Duration::from_secs(602)).unwrap().user_code.is_none());
}
#[test]
fn pending_slow_down_offline_and_denied_are_bounded_and_do_not_leak() {
    let a = Service::new(Some(CLIENT.into()), Fake::default());
    let now = Instant::now();
    a.api.exchange.lock().unwrap().extend([
        Ok(Poll::Pending),
        Ok(Poll::Slow(0)),
        Err(Problem::Offline),
        Ok(Poll::Denied),
    ]);
    a.begin(now).unwrap();
    assert_eq!(a.poll(now + Duration::from_secs(6)).unwrap().phase, "waiting");
    assert_eq!(a.poll(now + Duration::from_secs(12)).unwrap().phase, "waiting");
    assert_eq!(a.poll(now + Duration::from_secs(20)).unwrap().phase, "waiting");
    assert_eq!(a.api.polls.load(Ordering::SeqCst), 2);
    assert!(!a.poll(now + Duration::from_secs(23)).unwrap().issue.unwrap().is_empty());
    assert_eq!(a.poll(now + Duration::from_secs(35)).unwrap().phase, "error");
    assert_eq!(a.api.keys.load(Ordering::SeqCst), 0);
}
#[test]
fn stream_key_requires_explicit_account_bound_action_and_is_never_json() {
    let a = Service::new(Some(CLIENT.into()), Fake::default());
    let now = Instant::now();
    signed(&a, now);
    let soon = now + Duration::from_secs(7);
    assert!(a.with_key("wrong", soon, |_, _| Ok(())).is_err());
    assert_eq!(a.api.keys.load(Ordering::SeqCst), 0);
    let safe = a.with_key(LOGIN, soon, |k, _| {
        assert_eq!(k.as_str(), RAW_KEY);
        Ok(314)
    }).unwrap();
    assert_eq!(safe, 314);
    let v = serde_json::to_string(&a.view(soon)).unwrap();
    assert!(v.contains(LOGIN));
    assert!(!v.contains(RAW_TOKEN) && !v.contains(RAW_KEY));
    assert_eq!(a.view(soon + SESSION_LIMIT).phase, "error");
    assert!(a.with_key(LOGIN, soon + SESSION_LIMIT, |_, _| Ok(())).is_err());
    assert_eq!(a.api.keys.load(Ordering::SeqCst), 1);
}
#[test]
fn mismatch_or_revocation_prevents_key_lookup_or_start() {
    let a = Service::new(Some(CLIENT.into()), Fake::default());
    let now = Instant::now();
    signed(&a, now);
    let soon = now + Duration::from_secs(7);
    a.api.proof.lock().unwrap().push_back(Ok(Identity { user_id:"99".into(), ..proof() }));
    assert!(a.with_key(LOGIN, soon, |_, _| -> Result<(), String> { panic!("mismatched user") }).is_err());
    assert_eq!(a.api.keys.load(Ordering::SeqCst), 0);
    let b = Service::new(Some(CLIENT.into()), Fake::default());
    signed(&b, now);
    b.api.proof.lock().unwrap().push_back(Err(Problem::Revoked));
    assert!(b.with_key(LOGIN, soon, |_, _| -> Result<(), String> { panic!("revoked token") }).is_err());
    assert_eq!(b.view(soon).phase, "error");
    assert_eq!(b.api.keys.load(Ordering::SeqCst), 0);
}
#[test]
fn explicit_scope_and_client_validation() {
    let a = Service::new(Some(CLIENT.into()), Fake::default());
    let now = Instant::now();
    a.begin(now).unwrap();
    a.api.exchange.lock().unwrap().push_back(Ok(Poll::Authorized(Zeroizing::new(RAW_TOKEN.into()))));
    a.api.proof.lock().unwrap().push_back(Ok(Identity { scopes: vec!["chat:edit".into()], ..proof() }));
    assert_eq!(a.poll(now + Duration::from_secs(6)).unwrap().phase, "error");
    assert_eq!(a.api.keys.load(Ordering::SeqCst), 0);
    assert!(!valid_client("qa\nclient"));
    assert!(!Identity { client_id: "other_app".into(), ..proof() }.valid(CLIENT,SCOPE));
}


#[test]
fn optional_chat_and_followers_require_extended_consent_and_can_be_absent() {
    let a = Service::new(Some(CLIENT.into()), Fake::default());
    let now = Instant::now();
    a.begin_with(true, now).unwrap();
    a.api.exchange.lock().unwrap().push_back(Ok(Poll::Authorized(Zeroizing::new(RAW_TOKEN.into()))));
    a.api.proof.lock().unwrap().push_back(Ok(Identity { scopes: vec![SCOPE.into(),CHAT_SCOPE.into()], ..proof() }));
    let v=a.poll(now + Duration::from_secs(6)).unwrap();
    assert_eq!(v.phase,"signed");assert!(v.can_chat);assert!(!v.can_followers);
    let sealed=a.overlay_credentials(now+Duration::from_secs(7)).unwrap();
    assert_eq!(sealed.login,LOGIN);
    assert!(a.overlay_current(sealed.generation,now + Duration::from_secs(7)));
    a.cancel(true,now + Duration::from_secs(8));
    assert!(!a.overlay_current(sealed.generation,now + Duration::from_secs(8)));
    assert!(a.overlay_credentials(now+Duration::from_secs(8)).is_none());
}
