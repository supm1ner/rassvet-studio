//! Bounded, native read-only Twitch overlays. All HTTP and IRC hosts are fixed.
use crate::twitch_auth::{OverlayCredential, TwitchAuth};
use native_tls::{TlsConnector, TlsStream};
use reqwest::{blocking::Client, header::HeaderValue};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::io::{self, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use zeroize::Zeroizing;

const FOLLOWERS: &str = "https://api.twitch.tv/helix/channels/followers";
const STREAM: &str = "https://api.twitch.tv/helix/streams";
const IRC: &str = "irc.chat.twitch.tv";
const FETCH_INTERVAL: Duration = Duration::from_secs(30);
const CHAT_RETRY: Duration = Duration::from_secs(20);
const MAX_BODY: u64 = 64 * 1024;
const MAX_CHAT: usize = 24;
const MAX_FOLLOWS: usize = 8;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Follower { id: String, display_name: String, followed_at: String }
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ChatNote { id: String, user: String, text: String, color: String, login: String, user_id: String }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OverlayView {
    channel: String, live: bool,
    followers_status: &'static str, followers: Vec<Follower>,
    chat_status: &'static str, messages: Vec<ChatNote>,
}
struct Channel {
    generation: u64,
    name: String,
    followers_status: &'static str, followers: Vec<Follower>, follower_fetch: Option<Instant>,
    chat_status: &'static str, messages: Vec<ChatNote>, chat_active: bool, chat_retry: Option<Instant>,
    confirmed_live: bool, live_fetch: Option<Instant>, live_active: bool, follower_active: bool,
}
impl Channel {
    fn new(generation: u64, name: String) -> Self {
        Self { generation, name, followers_status:"idle", followers:Vec::new(), follower_fetch:None,
            chat_status:"idle",messages:Vec::new(),chat_active:false,chat_retry:None,
            confirmed_live:false,live_fetch:None,live_active:false,follower_active:false }
    }
    fn view(&self) -> OverlayView {
        OverlayView { channel:self.name.clone(),live:self.confirmed_live,
            followers_status:self.followers_status, followers:self.followers.clone(),
            chat_status:self.chat_status, messages:self.messages.clone() }
    }
}
#[derive(Default)]
struct State { channel: Option<Channel>, encoder_owner: Option<u64> }

pub(crate) struct Hub { state: Mutex<State>, client: Option<Client> }
impl Hub {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self { state: Mutex::default(), client: Client::builder()
            .https_only(true).redirect(reqwest::redirect::Policy::none()).no_proxy()
            .connect_timeout(Duration::from_secs(5)).timeout(Duration::from_secs(8))
            .user_agent("Rassvet-Studio/0.3.1").build().ok() })
    }
    fn lock(&self) -> MutexGuard<'_, State> { self.state.lock().unwrap_or_else(|p| p.into_inner()) }
    pub(crate) fn encoder_start(&self, generation: u64) {
        let mut state = self.lock();
        state.encoder_owner = Some(generation);
        if let Some(c) = state.channel.as_mut() { c.confirmed_live = false; c.live_fetch = None; }
    }
    pub(crate) fn encoder_stop(&self) {
        let mut state = self.lock();
        state.encoder_owner = None;
        if let Some(c) = state.channel.as_mut() { c.confirmed_live = false; }
    }
    pub(crate) fn clear(&self) {
        let mut state = self.lock();
        state.channel = None;
        state.encoder_owner = None;
    }
    pub(crate) fn read(self:&Arc<Self>, auth:Arc<TwitchAuth>, encoder_running:bool) -> OverlayView {
        let now=Instant::now();
        let Some(credential)=auth.overlay_credentials(now) else {
            self.clear();
            return Channel::new(0,String::new()).view();
        };
        let (snapshot, chat, followers, live) = {
            let mut s=self.lock();
            let account_is_streaming = encoder_running && s.encoder_owner==Some(credential.generation);
            if s.channel.as_ref().is_none_or(|c| c.generation!=credential.generation) {
                s.channel=Some(Channel::new(credential.generation,credential.login.clone()));
            }
            let c=s.channel.as_mut().expect("active channel");
            let chat=credential.can_chat && !c.chat_active && c.chat_retry.is_none_or(|at| now>=at);
            if chat { c.chat_active=true;c.chat_status="connecting"; }
            let followers=credential.can_followers && !c.follower_active
                && c.follower_fetch.is_none_or(|at| now>=at);
            if followers { c.follower_active=true;c.follower_fetch=Some(now+FETCH_INTERVAL);if c.followers_status=="idle" { c.followers_status="pending"; } }
            let live=account_is_streaming && !c.live_active && c.live_fetch.is_none_or(|at| now>=at);
            if !account_is_streaming {c.confirmed_live=false;}
            if live {c.live_active=true;c.live_fetch=Some(now+FETCH_INTERVAL);}
            (c.view(),chat,followers,live)
        };
        if chat {
            let (generation,login,token,expiry)=(credential.generation,credential.login.clone(),
                credential.token.clone(),credential.deadline);
            let session=Arc::clone(&auth);let hub=Arc::clone(self);
            let spawn=std::thread::Builder::new().name("rassvet-chat".into()).spawn(move || {
                let mut messages=Vec::new();
                let still_active=|| session.overlay_current(generation,Instant::now()) && Instant::now()<expiry;
                let update=|ready, list:&[ChatNote]| hub.set_chat(generation,if ready {"connected"} else {"connecting"},list);
                let _ = listen_chat(&login,&token,still_active,update,&mut messages);
                let mut inner=hub.lock();
                if let Some(c)=inner.channel.as_mut().filter(|v|v.generation==generation) {
                    c.chat_active=false;c.chat_retry=Some(Instant::now()+CHAT_RETRY);
                    c.chat_status="unavailable";c.messages.clear();
                }
            });
            if spawn.is_err() {
                let mut inner=self.lock();
                if let Some(c)=inner.channel.as_mut().filter(|v|v.generation==generation){
                    c.chat_active=false;c.chat_retry=Some(now+CHAT_RETRY);c.chat_status="unavailable";
                }
            }
        }
        if followers||live {
            let hub=Arc::clone(self);let generation=credential.generation;
            let spawn=std::thread::Builder::new().name("rassvet-overlay".into()).spawn(move || {
                let requested_followers=followers.then(|| get::<FollowReply>(hub.client.as_ref(),FOLLOWERS,&credential,"broadcaster_id",true));
                let requested_live=live.then(|| get::<LiveReply>(hub.client.as_ref(),STREAM,&credential,"user_id",false));
                let revoked=matches!(requested_followers,Some(Err(FetchError::Unauthorized)))
                    || matches!(requested_live,Some(Err(FetchError::Unauthorized)));
                if revoked {
                    // A missing feature permission needn't disconnect a valid
                    // session. Ask OAuth /validate once before removing it.
                    if auth.overlay_validate_failed(generation,&credential.token) {
                        hub.clear();
                        auth.overlay_revoked(generation);
                        return;
                    }
                }
                if !auth.overlay_current(generation,Instant::now()) { return; }
                let mut s=hub.lock();
                let owns_encoder=s.encoder_owner==Some(generation);
                let Some(c)=s.channel.as_mut().filter(|v|v.generation==generation) else { return };
                if let Some(value)=requested_followers {
                    c.follower_active=false;
                    match value {
                        Ok(data)=>{c.followers=safe_followers(data);c.followers_status="ready";}
                        Err(_)=>{c.followers_status="unavailable";c.followers.clear();}
                    }
                }
                if let Some(value)=requested_live {
                    c.live_active=false;
                    c.confirmed_live=owns_encoder && value.ok().is_some_and(|x|live_for(x,&credential.user_id));
                }
            });
            if spawn.is_err() {
                let mut inner=self.lock();
                if let Some(c)=inner.channel.as_mut().filter(|v|v.generation==generation){
                    c.follower_active=false;c.live_active=false;
                    if followers {c.followers_status="unavailable";c.followers.clear();}
                }
            }
        }
        snapshot
    }
    fn set_chat(&self, generation:u64, status:&'static str, list:&[ChatNote]) {
        let mut inner=self.lock();
        if let Some(c)=inner.channel.as_mut().filter(|v|v.generation==generation) {
            c.chat_status=status;c.messages=list.to_vec();
        }
    }
}

#[derive(Deserialize)]
struct FollowReply { data: Vec<FollowWire> }
#[derive(Deserialize)]
struct FollowWire { user_id:String, user_name:String, followed_at:String }
#[derive(Deserialize)]
struct LiveReply { data: Vec<LiveWire> }
#[derive(Deserialize)]
struct LiveWire { user_id:String, #[serde(rename="type")] kind:String }
#[derive(Clone, Copy)]
enum FetchError { Unavailable, Unauthorized }

fn get<T:DeserializeOwned>(
    client:Option<&Client>,url:&str,auth:&OverlayCredential,field:&str,first:bool,
)->Result<T,FetchError>{
    let header=Zeroizing::new(format!("Bearer {}",auth.token.as_str()));
    let mut value=HeaderValue::from_bytes(header.as_bytes()).map_err(|_|FetchError::Unavailable)?;
    value.set_sensitive(true);
    let mut req=client.ok_or(FetchError::Unavailable)?.get(url).header("Authorization",value)
        .header("Client-Id",&auth.client_id).query(&[(field,auth.user_id.as_str())]);
    if first {req=req.query(&[("first",MAX_FOLLOWS)]);}
    let res=req.send().map_err(|_|FetchError::Unavailable)?;
    if res.status().as_u16()==401{return Err(FetchError::Unauthorized);}
    if !res.status().is_success()||res.content_length().is_some_and(|n|n>MAX_BODY){return Err(FetchError::Unavailable);}
    let mut raw=Vec::new();res.take(MAX_BODY+1).read_to_end(&mut raw).map_err(|_|FetchError::Unavailable)?;
    if raw.len() as u64>MAX_BODY{return Err(FetchError::Unavailable);}
    serde_json::from_slice(&raw).map_err(|_|FetchError::Unavailable)
}
fn clean(s:&str,n:usize)->String{
    s.chars().filter(|c|!c.is_control()&&!matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')).take(n).collect::<String>().trim().to_owned()
}
fn opaque_id(v:&str) -> bool { (1..=64).contains(&v.len())&&v.bytes().all(|b|b.is_ascii_alphanumeric()||matches!(b,b'-'|b'_')) }
fn safe_followers(w:FollowReply)->Vec<Follower>{
    let mut seen=std::collections::BTreeSet::new();
    w.data.into_iter().take(MAX_FOLLOWS).filter_map(|x| {
        let display_name=clean(&x.user_name,32);
        if display_name.is_empty()||!opaque_id(&x.user_id)||!seen.insert(x.user_id.clone())
            || !(20..=35).contains(&x.followed_at.len())||!x.followed_at.contains('T')
            ||!x.followed_at.bytes().all(|b|b.is_ascii_digit()||matches!(b,b'T'|b'Z'|b'-'|b':'|b'+'|b'.')) { return None; }
        Some(Follower{id:x.user_id, display_name, followed_at:x.followed_at})
    }).collect()
}
fn live_for(reply:LiveReply,owner:&str)->bool{
    reply.data.into_iter().take(10).any(|s|s.user_id==owner&&s.kind=="live")
}
fn unescape_tag(s:&str)->String{
    let mut o=String::new();let mut chars=s.chars();
    while let Some(c)=chars.next(){
        if c!='\\'{o.push(c);continue;}
        if let Some(n)=chars.next(){o.push(match n{'s'=>' ',';' => ';',':' => ';','n'=>'\n','r'=>'\r','\\'=>'\\',_=>n});}
    }
    o
}
fn tag<'a>(tags:&'a str,name:&str)->Option<&'a str>{
    tags.split(';').filter_map(|t|t.split_once('=')).find_map(|(k,v)|(k==name).then_some(v))
}
fn parse_line(line:&str, channel:&str, notes:&mut Vec<ChatNote>)->bool{
    let (tags,rest)=line.strip_prefix('@').and_then(|r|r.split_once(' ')).unwrap_or(("",line));
    let Some((origin, rem))=rest.strip_prefix(':').and_then(|s|s.split_once(' ')) else{return false};
    let (kind,body)=rem.split_once(' ').unwrap_or((rem,""));
    let (room,value)=body.split_once(" :").unwrap_or((body,""));
    if room.trim()!=format!("#{channel}") {return false;}
    match kind {
        "PRIVMSG"=>{
            let login=clean(origin.split('!').next().unwrap_or(""),25).to_ascii_lowercase();
            let text=clean(value.trim_start_matches('\u{1}').trim_start_matches("ACTION ").trim_end_matches('\u{1}'),320);
            let user=tag(tags,"display-name").map(unescape_tag).map(|s|clean(&s,32)).filter(|s|!s.is_empty()).unwrap_or_else(||login.clone());
            let id=tag(tags,"id").filter(|s|opaque_id(s)).unwrap_or("").to_owned();
            let user_id=tag(tags,"user-id").filter(|s|opaque_id(s)).unwrap_or("").to_owned();
            if text.is_empty()||user.is_empty()||(!id.is_empty()&&notes.iter().any(|m|m.id==id)){return false;}
            let color=tag(tags,"color").filter(|s|s.len()==7&&s.starts_with('#')&&s.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit))
                .unwrap_or("#ead4dc").to_owned();
            notes.push(ChatNote{id,user,text,color,login,user_id});
            let n=notes.len().saturating_sub(MAX_CHAT);notes.drain(0..n);true
        }
        "CLEARMSG"=>{
            let n=notes.len();if let Some(id)=tag(tags,"target-msg-id"){notes.retain(|m|m.id!=id);}n!=notes.len()
        }
        "CLEARCHAT"=>{
            let n=notes.len();
            match (tag(tags,"target-user-id"),!value.is_empty()){
                (None,false)=>notes.clear(),
                (id,_)=>notes.retain(|m|id!=Some(m.user_id.as_str())&&!m.login.eq_ignore_ascii_case(value)),
            }
            n!=notes.len()
        }
        _=>false,
    }
}
fn tls_chat()->Result<TlsStream<TcpStream>,()>{
    let addr=(IRC,6697).to_socket_addrs().map_err(|_|())?.take(4).collect::<Vec<_>>();
    let mut socket=None;
    for ip in addr { if let Ok(t)=TcpStream::connect_timeout(&ip,Duration::from_secs(3)){socket=Some(t);break;} }
    let socket=socket.ok_or(())?;
    socket.set_read_timeout(Some(Duration::from_secs(6))).map_err(|_|())?;
    socket.set_write_timeout(Some(Duration::from_secs(4))).map_err(|_|())?;
    TlsConnector::new().map_err(|_|())?.connect(IRC,socket).map_err(|_|())
}
fn listen_chat(
    login:&str,token:&str,active:impl Fn()->bool, update:impl Fn(bool,&[ChatNote]),
    notes:&mut Vec<ChatNote>,
)->Result<(),()>{
    let mut conn=tls_chat()?;
    if !active(){return Ok(());}
    let pass=Zeroizing::new(format!("PASS oauth:{token}\r\n"));
    conn.write_all(pass.as_bytes()).map_err(|_|())?;
    drop(pass);
    // This is a read-only IRC connection: no PRIVMSG or other chat writes.
    let nick=format!("NICK {login}\r\nCAP REQ :twitch.tv/tags twitch.tv/commands\r\nJOIN #{login}\r\n");
    conn.write_all(nick.as_bytes()).map_err(|_|())?;
    let since=Instant::now();let mut last_progress=since;let mut pending=Vec::new();let mut buf=[0;4096];let mut ready=false;
    while active(){
        if (!ready&&since.elapsed()>Duration::from_secs(20))||last_progress.elapsed()>Duration::from_secs(150){return Err(());}
        match conn.read(&mut buf){
            Ok(0)=>return Err(()),
            Ok(n)=>{
                last_progress=Instant::now();
                pending.extend_from_slice(&buf[..n]);if pending.len()>16*1024{return Err(());}
                while let Some(end)=pending.iter().position(|&b|b==b'\n'){
                    let part=String::from_utf8_lossy(&pending[..end]);let line=part.trim_end_matches('\r');
                    if let Some(ping)=line.strip_prefix("PING "){
                        if ping.len()<256&&!ping.contains(['\r','\n']){
                            conn.write_all(format!("PONG {ping}\r\n").as_bytes()).map_err(|_|())?;
                        }
                    } else if line.contains(" 001 ")||line.contains(&format!(" JOIN #{login}")){
                        if !ready{ready=true;update(true,notes);}
                    } else if line.contains(" RECONNECT")||line.contains("Login authentication failed")||line.contains("Improperly formatted auth"){
                        return Err(());
                    } else if ready && parse_line(line,login,notes){update(true,notes);}
                    pending.drain(0..=end);
                }
            }
            Err(e) if matches!(e.kind(),io::ErrorKind::TimedOut|io::ErrorKind::WouldBlock)=>(),
            Err(_)=>return Err(()),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test] fn authorized_display_names_only_bounded_from_follow_data(){
        let wire:FollowReply=serde_json::from_str(r#"{"total":999,"pagination":{"cursor":"unused"},"data":[{"user_id":"123","user_name":"Тест","user_login":"do_not_use","followed_at":"2026-03-22T11:10:21Z"},{"user_id":"123","user_name":"Duplicate","followed_at":"2026-03-22T11:10:21Z"},{"user_id":"../bad","user_name":"Bad","followed_at":"2026-03-22T11:10:21Z"}]}"#).unwrap();
        let list=safe_followers(wire);assert_eq!(list.len(),1);
        let serialized=serde_json::to_string(&list).unwrap();
        assert!(serialized.contains("Тест")&&!serialized.contains("total")&&!serialized.contains("do_not_use"));
    }
    #[test] fn only_exact_helix_live_broadcaster_matches(){
        let wire=||serde_json::from_str::<LiveReply>(r#"{"data":[{"user_id":"789","type":"live"},{"user_id":"123","type":"offline"}]}"#).unwrap();
        assert!(live_for(wire(),"789")&&!live_for(wire(),"123")&&!live_for(wire(),"111"));
    }
    #[test] fn fake_irc_read_and_moderation_scope(){
        let mut m=Vec::new();
        assert!(parse_line(r#"@id=one;user-id=789;display-name=Test\sName;color=#f45987 :fixture!qa@invalid PRIVMSG #mine :hello"#,"mine",&mut m));
        assert_eq!(m[0].user,"Test Name");
        assert!(!parse_line("@id=two :other!qa@invalid PRIVMSG #notmine :ignored","mine",&mut m));
        assert!(!parse_line("@id=one :fixture!qa@invalid PRIVMSG #mine :duplicate","mine",&mut m));
        assert!(parse_line("@target-msg-id=one :moderator MOCK CLEARMSG #mine :hello","mine",&mut m)==false);
        assert!(parse_line("@target-msg-id=one :moderator CLEARMSG #mine :hello","mine",&mut m));
        assert!(m.is_empty());
    }
}

