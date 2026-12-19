const INTERVAL=300_000, REMINDER_MS=5_800, WELCOME_MS=5_050, MIN_GAP=900, MAX_SEEN=192;
const MAX_BATCH=100, MAX_RAIL=5;
const control=/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
export function overlayLabel(raw,max=32){
 if(typeof raw!=='string')return '';
 return Array.from(raw.slice(0,2048).replace(control,' ').replace(/\s+/gu,' ').trim()).slice(0,max).join('');
}
const epoch=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null;
function follower(raw){
 if(!raw||typeof raw!=='object')return null;
 const id=typeof raw.id==='string'&&/^[a-z0-9_-]{1,80}$/i.test(raw.id)?raw.id:'';
 const displayName=overlayLabel(raw.displayName);
 const source=raw.followedAt;
 const followedAt=epoch(typeof source==='string'&&source.length<=40?Date.parse(source):source);
 return id&&displayName&&followedAt!==null?{id,displayName,followedAt}:null;
}
export function createTwitchOverlayState(){
 let live=false,started=0,nextReminder=0,sequence=0,seen=new Map(),recent=[],status='idle';
 let baseline=false,watermark=-1,observed=-1,active=null,queued=null,nextCenter=0,played=null;
 function ticket(kind,now,displayName){
  const ttl=kind==='follower'?WELCOME_MS:REMINDER_MS;
  active={id:++sequence,kind,displayName,from:now,until:now+ttl};
 }
 function start(nowMs){
  const now=epoch(nowMs);
  if(live||now===null)return;
  live=true;started=now;nextReminder=now+INTERVAL;nextCenter=now;
  active=null;queued=null;played=null;
 }
 function stop(){
  live=false;started=0;nextReminder=0;nextCenter=0;active=null;queued=null;played=null;
 }
 function reset(){
  stop();recent=[];seen.clear();baseline=false;watermark=-1;observed=-1;status='idle';
 }
 function observeFollowers(batch,nowMs,nextStatus='ready'){
  const now=epoch(nowMs);
  if(now===null||now<observed)return;
  observed=now;
  status=['ready','pending','unavailable','idle'].includes(nextStatus)?nextStatus:'unavailable';
  if(status!=='ready'||!Array.isArray(batch)){
   if(status==='ready')status='unavailable';
   recent=[];
   if(status==='idle'){baseline=false;watermark=-1;seen.clear();}
   if(status==='idle'||status==='unavailable'){
    queued=null;
    if(active?.kind==='follower'){active=null;nextCenter=now+MIN_GAP;}
   }
   return;
  }
  const exact=new Map();
  for(const raw of batch.slice(0,MAX_BATCH)){
   const entry=follower(raw);
   if(!entry||entry.followedAt>now)continue;
   if(!exact.has(entry.id)||exact.get(entry.id).followedAt<entry.followedAt)exact.set(entry.id,entry);
  }
  const sorted=[...exact.values()].sort((a,b)=>b.followedAt-a.followedAt);
  recent=sorted.slice(0,MAX_RAIL).map(({displayName})=>({displayName}));
  const fresh=baseline&&live?sorted.find(e=>e.followedAt>=started&&e.followedAt>=watermark&&
    now-e.followedAt<=INTERVAL&&(seen.get(e.id)??-1)<e.followedAt):null;
  if(fresh){
   if(active?.kind==='reminder'){
    active=null;nextCenter=now;
   }
   queued={displayName:fresh.displayName,expires:now+WELCOME_MS};
  }
  for(const entry of sorted){
   if((seen.get(entry.id)??-1)>=entry.followedAt)continue;
   seen.delete(entry.id);seen.set(entry.id,entry.followedAt);
  }
  while(seen.size>MAX_SEEN)seen.delete(seen.keys().next().value);
  if(sorted.length)watermark=Math.max(watermark,sorted[0].followedAt);
  baseline=true;
 }
 function eventAt(now){
  if(!live||now===null)return null;
  if(active&&now>=active.until){nextCenter=active.until+MIN_GAP;active=null;}
  let due=false;
  if(now>=nextReminder){
   const missed=Math.floor((now-nextReminder)/INTERVAL);
   due=now-(nextReminder+missed*INTERVAL)<=1_500;
   nextReminder+=(1+missed)*INTERVAL;
  }
  if(queued&&now>=queued.expires)queued=null;
  if(!active&&queued&&now>=nextCenter){
   ticket('follower',now,queued.displayName);queued=null;
  }else if(!active&&due&&now>=nextCenter){
   ticket('reminder',now);
  }
  return active;
 }
 function view(nowMs){
  const now=epoch(nowMs), event=eventAt(now);
  return {
   live, followersStatus:status,recentFollowers:recent.map(entry=>({...entry})),
   reminder:event?.kind==='reminder',
   followerAlert:event?.kind==='follower'?{displayName:event.displayName}:null,
   toast:event?{id:event.id,kind:event.kind,displayName:event.displayName,progress:Math.max(0,Math.min(1,(now-event.from)/(event.until-event.from)))}:null,
  };
 }
 function takeCue(nowMs){
  const now=epoch(nowMs),event=eventAt(now);
  if(!event||played===event.id||now-event.from>800)return null;
  played=event.id;
  return {id:event.id,kind:event.kind};
 }
 return {start,stop,reset,observeFollowers,view,takeCue};
}

const UI='system-ui, sans-serif', CHAT_CACHE=new WeakMap();
function rounded(c,x,y,w,h,r){
 c.beginPath();
 if(c.roundRect)c.roundRect(x,y,w,h,Math.min(r,w/2,h/2));
 else c.rect(x,y,w,h);
}
function fitLabel(c,raw,width){
 if(width<=0)return '';
 if(c.measureText(raw).width<=width)return raw;
 const suffix='…', units=Array.from(raw);
 if(c.measureText(suffix).width>width)return '';
 let lo=0,hi=units.length;
 while(lo<hi){
  const mid=Math.ceil((lo+hi)/2);
  if(c.measureText(units.slice(0,mid).join('')+suffix).width<=width)lo=mid;
  else hi=mid-1;
 }
 return units.slice(0,lo).join('').trimEnd()+suffix;
}
function wrap(c,value,width){
 const rows=[];
 let rest=value;
 for(let i=0;i<3&&rest;i++){
  const units=Array.from(rest);
  if(c.measureText(rest).width<=width){rows.push(rest);break;}
  if(i===2){rows.push(fitLabel(c,rest,width));break;}
  let lo=1,hi=units.length-1;
  while(lo<hi){
   const mid=Math.ceil((lo+hi)/2);
   if(c.measureText(units.slice(0,mid).join('')).width<=width)lo=mid;
   else hi=mid-1;
  }
  const short=units.slice(0,lo).join('');
  const space=short.lastIndexOf(' ');
  rows.push(space>0?short.slice(0,space):short);
  rest=(space>0?rest.slice(space+1):units.slice(lo).join('')).trimStart();
 }
 return rows.filter(Boolean);
}
export function paintTwitchChat(c,l,state){
 const {x,y,w,h}=l;
 if(w<32||h<18)return;
 const embedded=l.embedded===true;
 const pad=embedded?10:13, titleH=embedded?0:34;
 const top=y+titleH+pad, width=w-pad*2, available=h-titleH-pad*2-(embedded?18:0);
 const size=Math.max(11,Math.min(36,l.size||16)), lineH=Math.ceil(size*1.35);
 if(embedded&&state.status!=='connected'&&state.messages.length===0)return;
 c.save();
 rounded(c,x,y,w,h,12);c.clip();c.textAlign='left';c.textBaseline='top';
 const alpha=Math.max(0,Math.min(1,(l.bgOpacity??78)/100));
 if(alpha>0){c.fillStyle=`rgba(14,17,26,${alpha})`;c.fillRect(x,y,w,h);}
 if(!embedded){
  c.fillStyle='#202533';c.fillRect(x,y,w,titleH);
  c.fillStyle=state.status==='connected'?'#efd187':'#afb2bc';
  c.beginPath();c.arc(x+pad+4,y+titleH/2,3,0,Math.PI*2);c.fill();
  c.fillStyle='#f8f6f2';c.font=`700 12px ${UI}`;
  c.fillText(fitLabel(c,state.channel?'ЧАТ · #'+overlayLabel(state.channel,25):'ЧАТ TWITCH',width-18),x+pad+15,y+10);
  c.strokeStyle='rgba(255,255,255,.13)';c.lineWidth=1;
  rounded(c,x+.5,y+.5,w-1,h-1,12);c.stroke();
 }
 if(available>10&&width>0){
  const msgs=state.messages.slice(-12).map(m=>[overlayLabel(m?.user,28),overlayLabel(m?.text,300)]).filter(([user,message])=>user&&message);
  if(!msgs.length&&!embedded){
   c.fillStyle='#d5d6db';c.font=`500 13px ${UI}`;
   const note=state.status==='connected'?'Пока нет сообщений':
    state.status==='error'?'Чат недоступен':
    ['connecting','reconnecting'].includes(state.status)?'Подключение к чату…':'Чат отключён';
   c.fillText(fitLabel(c,note,width),x+pad,top+Math.max(0,(available-14)/2));
  }
  if(msgs.length){
   const key=JSON.stringify([msgs,width,available,size]);
   let cached=CHAT_CACHE.get(c);
   if(cached?.key!==key){
    const stack=[];
    let used=0;
    for(let i=msgs.length-1;i>=0;i--){
     const [user,message]=msgs[i];
     c.font=`700 ${Math.max(11,size-2)}px ${UI}`;
     const name=fitLabel(c,user,width-10);
     c.font=`500 ${size}px ${UI}`;
     let rows=wrap(c,message,width-10);
     const remaining=Math.floor((available-used-lineH-8)/lineH);
     if(remaining<=0)break;
     if(rows.length>remaining){
      if(stack.length)break;
      rows=rows.slice(0,remaining);
      rows[remaining-1]=fitLabel(c,rows[remaining-1]+'…',width-10);
     }
     const cardH=(rows.length+1)*lineH+8;
     stack.unshift({name,rows,cardH});
     used+=cardH+3;
    }
    cached={key,stack,used:Math.max(0,used-3)};
    CHAT_CACHE.set(c,cached);
   }
   let cy=top+available-cached.used;
   for(const {name,rows,cardH} of cached.stack){
    c.fillStyle=embedded?'rgba(15,21,34,.86)':'rgba(18,23,35,.88)';
    rounded(c,x+pad,cy,width,cardH,6);c.fill();
    c.font=`700 ${Math.max(11,size-2)}px ${UI}`;c.fillStyle='#f0cb84';
    c.fillText(name,x+pad+5,cy+4,width-10);
    c.font=`500 ${size}px ${UI}`;c.fillStyle='#fbfaf8';
    rows.forEach((row,i)=>c.fillText(row,x+pad+5,cy+(i+1)*lineH+4,width-10));
    cy+=cardH+3;
   }
  }
 }
 c.restore();
}
// Exact 1280×720 virtual slot in the supplied, unmodified school's live artwork.
export const LYCEUM_RECENT_DASH=Object.freeze({x:997,y:46,w:22,h:12,copyX:1026});
export function paintLyceumLatestFollower(c,displayName){
 const name=overlayLabel(displayName);
 if(!name)return;
 c.save();
 c.textAlign='left';c.textBaseline='top';
 c.fillStyle='#fffcf6';c.font=`720 14px ${UI}`;
 c.fillText(fitLabel(c,name,244),1001,44);
 c.restore();
}
export function paintTwitchBroadcast(c,view,{width=1280,height=720,reducedMotion=false,school=false}={}){
 if(view?.live!==true)return;
 const accent=school?'#edc886':'#d7c6f7';
 const items=Array.isArray(view.recentFollowers)?view.recentFollowers.slice(0,MAX_RAIL):[];
 c.save();c.textAlign='left';c.textBaseline='top';
 const railX=24,railY=school?82:27,railW=165,railH=24+Math.max(items.length,1)*18+10;
 c.fillStyle='rgba(14,17,26,.88)';rounded(c,railX,railY,railW,railH,9);c.fill();
 c.strokeStyle='rgba(255,255,255,.19)';c.lineWidth=1;rounded(c,railX+.5,railY+.5,railW-1,railH-1,9);c.stroke();
 c.fillStyle=accent;c.font=`750 10px ${UI}`;
 c.fillText('НЕДАВНИЕ ФОЛЛОВЕРЫ',railX+10,railY+9,railW-18);
 c.fillStyle='#f8f7f4';c.font=`600 12px ${UI}`;
 if(!items.length){
  const label=view.followersStatus==='ready'?'Пока нет фолловеров':view.followersStatus==='pending'?'Загрузка…':'Данные недоступны';
  c.fillText(fitLabel(c,label,railW-20),railX+10,railY+27);
 }
 items.forEach((item,i)=>{
  const label=fitLabel(c,overlayLabel(item?.displayName),railW-25);
  c.fillStyle=accent;c.beginPath();c.arc(railX+11,railY+33+i*18,1.5,0,Math.PI*2);c.fill();
  c.fillStyle='#f8f7f4';c.fillText(label,railX+18,railY+27+i*18);
 });

 const toast=view.toast;
 if(toast&&(toast.kind==='follower'||toast.kind==='reminder')){
  const progress=Math.max(0,Math.min(1,Number(toast.progress)||0));
  const ease=t=>1-(1-Math.max(0,Math.min(1,t)))**3;
  const scale=reducedMotion?1:.976+ease(progress/.1)*.024;
  const opacity=reducedMotion?1:Math.min(ease(progress/.10),ease((1-progress)/.14));
  const bw=toast.kind==='follower'?356:316,bh=83;
  c.translate(width/2,height/2+(reducedMotion?0:(1-ease(progress/.1))*9));
  c.scale(scale,scale);
  c.globalAlpha*=opacity;
  c.shadowColor='rgba(0, 0, 0, .34)';c.shadowBlur=27;c.shadowOffsetY=9;
  c.fillStyle='rgba(15,19,30,.97)';rounded(c,-bw/2,-bh/2,bw,bh,16);c.fill();
  c.shadowBlur=0;c.shadowOffsetY=0;c.strokeStyle='rgba(255,255,255,.23)';
  rounded(c,-bw/2+.5,-bh/2+.5,bw-1,bh-1,16);c.stroke();
  c.fillStyle=accent;rounded(c,-bw/2+13,-11,3,22,1.5);c.fill();
  const isFollow=toast.kind==='follower';
  c.font=`750 11px ${UI}`;c.fillText(isFollow?'НОВЫЙ ФОЛЛОВЕР · ДОБРО ПОЖАЛОВАТЬ':'ПОДДЕРЖИ ЭФИР',-bw/2+26,-23);
  c.fillStyle='#fffef9';
  const message=isFollow?overlayLabel(toast.displayName):'Подпишись на канал';
  let textSize=isFollow?25:22;
  c.font=`760 ${textSize}px ${UI}`;
  while(isFollow&&textSize>18&&c.measureText(message).width>bw-48)c.font=`760 ${--textSize}px ${UI}`;
  c.fillText(fitLabel(c,message,bw-48),-bw/2+26,-3,bw-48);
 }
 c.restore();
}
