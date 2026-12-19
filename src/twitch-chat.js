// Optional legacy read-only Twitch IRC experiment; anonymous access is not guaranteed.
const WS_URL = 'wss://irc-ws.chat.twitch.tv:443';
const MAX_MESSAGES = 40;
const PALETTE = ['#ff75e6', '#9146ff', '#00f593', '#ffb347', '#6ec1ff', '#ff6b6b', '#ffd166', '#8be9fd'];

const sessions = new Map();
let nativeFeed=null;
export function setNativeChatFeed(view){
 if(!view){nativeFeed=null;return;}
 const channel=normalizeChannel(view.channel);
 if(!channel){nativeFeed=null;return;}
 const status=['idle','connecting','connected','unavailable'].includes(view.chatStatus)?view.chatStatus:'unavailable';
 const messages=Array.isArray(view.messages)?view.messages.slice(-24).filter(m=>typeof m?.user==='string'&&typeof m?.text==='string')
  .map(({user,text,color})=>({user:user.slice(0,32),text:text.slice(0,320),color:/^#[0-9a-f]{6}$/i.test(color)?color:'#ead4dc'})):[];
 nativeFeed={channel,status,messages};
}


export function normalizeChannel(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(?:www\.)?twitch\.tv\//i, '')
    .replace(/^#/, '')
    .split(/[/?#\s]/)[0]
    .replace(/[^a-z0-9_]/g, '')
    .slice(0, 25);
}

function pickColor(name) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

function parseTags(raw) {
  const tags = Object.create(null);
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) tags[part.slice(0, eq)] = part.slice(eq + 1);
  }
  return tags;
}

function parsePrivmsg(line) {
  let rest = line;
  let tags = {};
  if (rest.startsWith('@')) {
    const sp = rest.indexOf(' ');
    if (sp < 0) return null;
    tags = parseTags(rest.slice(1, sp));
    rest = rest.slice(sp + 1);
  }
  if (!rest.includes(' PRIVMSG #')) return null;
  const match = rest.match(/^:([^!\s]+)![^\s]+ PRIVMSG #([^\s]+) :(.*)$/);
  if (!match) return null;
  const user = (tags['display-name'] || match[1]).replace(/[\u0000-\u001f]/g, '').slice(0, 32);
  let text = match[3].replace(/\r?\n/g, '').replace(/[\u0000-\u001f]/g, '');
  if (text.startsWith('\u0001ACTION ') && text.endsWith('\u0001')) {
    text = text.slice(8, -1);
  }
  const color = /^#[0-9a-f]{6}$/i.test(tags.color || '') ? tags.color : pickColor(user);
  return { user, color, text:text.slice(0,320), time:Date.now(), channel:normalizeChannel(match[2]), login:match[1].toLowerCase(), id:String(tags.id||'').slice(0,100), userId:String(tags['user-id']||'').slice(0,100) };
}

export function getChatState(rawChannel) {
  const channel = normalizeChannel(rawChannel);
  if(nativeFeed?.channel===channel)return nativeFeed;
  if (!channel) return { channel: '', status: 'idle', messages: [] };
  const s = sessions.get(channel);
  if (!s) return { channel, status: 'idle', messages: [] };
  return { channel, status: s.status, messages: s.messages };
}

export function ensureChat(rawChannel, onChange) {
  const channel = normalizeChannel(rawChannel);
  if (!channel) return null;
  let s = sessions.get(channel);
  if (s) {
    if (onChange) s.listeners.add(onChange);
    return s;
  }
  s = {
    channel,
    status: 'connecting',
    messages: [],
    listeners: new Set(onChange ? [onChange] : []),
    ws: null,
    timer: 0,
    closed: false,
    retry: 0,
  };
  sessions.set(channel, s);

  const emit = () => {
    for (const fn of s.listeners) {
      try { fn(s); } catch {}
    }
  };

  const connect = () => {
    if (s.closed) return;
    s.status = 'connecting';
    emit();
    let ws;
    try {
      ws = new WebSocket(WS_URL);
    } catch {
      s.status = 'error';
      emit();
      return;
    }
    s.ws = ws;
    ws.addEventListener('open', () => {
      if (s.closed || s.ws !== ws) return;
      s.retry = 0;
      const nick = 'justinfan' + (10000 + Math.floor(Math.random() * 89999));
      ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      ws.send('PASS SCHMOOPIIE');
      ws.send('NICK ' + nick);
      ws.send('JOIN #' + channel);
    });
    ws.addEventListener('message', (event) => {
      if (s.closed || s.ws !== ws || typeof event.data !== 'string') return;
      let changed = false;
      for (const raw of event.data.split('\r\n')) {
        if (!raw) continue;
        if (raw.startsWith('PING ')) {
          ws.send('PONG ' + raw.slice(5));
          continue;
        }
        if (raw.includes(` JOIN #${channel}`)) {
          s.status = 'connected';
          changed = true;
          continue;
        }
        const moderation=raw.match(/^(?:@([^ ]+) )?:[^ ]+ (CLEARMSG|CLEARCHAT) #([^ ]+)(?: :(.*))?$/);
        if(moderation&&normalizeChannel(moderation[3])===channel){
          const tags=parseTags(moderation[1]||'');const before=s.messages.length;
          if(moderation[2]==='CLEARMSG'&&tags['target-msg-id']){
            s.messages=s.messages.filter(m=>m.id!==tags['target-msg-id']);
          }else if(moderation[2]==='CLEARCHAT'){
            const uid=tags['target-user-id'],login=(moderation[4]||'').toLowerCase();
            s.messages=(uid||login)?s.messages.filter(m=>!(uid&&m.userId===uid)&&!(login&&m.login===login)):[];
          }
          changed||=before!==s.messages.length;
          continue;
        }
        const msg = parsePrivmsg(raw);
        if (msg && msg.channel===channel && msg.text) {
          s.messages.push(msg);
          if (s.messages.length > MAX_MESSAGES) s.messages.splice(0, s.messages.length - MAX_MESSAGES);
          changed = true;
        }
      }
      if (changed) emit();
    });
    ws.addEventListener('error', () => {
      if (s.closed || s.ws !== ws) return;
      s.status = 'error';
      emit();
    });
    ws.addEventListener('close', () => {
      if (s.closed || s.ws !== ws) return;
      s.ws = null;
      s.status = 'reconnecting';
      emit();
      const delay = Math.min(15000, 1500 * Math.pow(1.6, s.retry++));
      s.timer = setTimeout(connect, delay);
    });
  };

  connect();
  return s;
}

export function disconnectChat(rawChannel) {
  const channel = normalizeChannel(rawChannel);
  const s = sessions.get(channel);
  if (!s) return;
  s.closed = true;
  clearTimeout(s.timer);
  try { s.ws?.close(); } catch {}
  sessions.delete(channel);
}

export function closeAllChats() {
  for (const ch of [...sessions.keys()]) disconnectChat(ch);
}
