import {W,H,clamp} from './scene.js';
import {getChatState} from './twitch-chat.js';
function rect(c,x,y,w,h,r=0){c.beginPath();if(r&&c.roundRect)c.roundRect(x,y,w,h,r);else c.rect(x,y,w,h);}
function bg(c,l){
 const {x,y,w,h}=l;
 c.save();c.translate(x,y);c.scale(w/W,h/H);
 const title=l.variant==='break'?'02  /  ПЕРЕРЫВ':l.variant==='main'?'01  /  ОСНОВНОЙ ЭФИР':'РАССВЕТ  /  СТУДИЯ';
 const gradient=c.createLinearGradient(0,0,W,H);
 gradient.addColorStop(0,'#1d1d1d');
 gradient.addColorStop(.64,l.variant==='break'?'#272727':'#1f1f1f');
 gradient.addColorStop(1,'#0e0e0e');
 c.fillStyle=gradient;c.fillRect(0,0,W,H);
 const glow=c.createRadialGradient(960,364,4,960,364,500);
 glow.addColorStop(0,l.variant==='break'?'#4c4c4c':'#3b3b3b');
 glow.addColorStop(1,'#14141400');
 c.fillStyle=glow;c.fillRect(0,0,W,H);
 c.save();c.translate(967,356);c.rotate(l.variant==='break'?.26:-.24);
 for(let i=0;i<8;i++){
   c.strokeStyle=i===3?'#8a8a8a':i%2?'#535353':'#454545';c.lineWidth=i===3?2.3:1.6;
   c.beginPath();c.ellipse(0,0,290-i*20,204-i*14,0,0,2*Math.PI);c.stroke();
 }
 c.restore();
 const sphere=c.createRadialGradient(927,299,2,967,360,122);
 sphere.addColorStop(0,'#ededed');sphere.addColorStop(.58,'#b3b3b3');sphere.addColorStop(1,'#686868');
 c.fillStyle=sphere;c.beginPath();c.arc(967,360,114,0,2*Math.PI);c.fill();
 c.fillStyle='#eeeeee';c.font='650 23px system-ui';c.fillText(title,96,116);
 c.strokeStyle='#686868';c.lineWidth=1.5;
 c.beginPath();c.moveTo(96,143);c.lineTo(382,143);c.moveTo(96,616);c.lineTo(1184,616);c.stroke();
 c.fillStyle='#aaaaaa';c.font='600 18px system-ui';c.fillText('RASSVET STUDIO',96,652);
 c.textAlign='right';c.fillText('16:9',1184,652);
 c.restore();
}
function media(c,el,l){
 const dw=el.videoWidth||el.naturalWidth||el.width;
 const dh=el.videoHeight||el.naturalHeight||el.height;
 if(!dw||!dh||(typeof el.readyState==='number'&&el.readyState<2))return false;
 const s=l.fit==='contain'?Math.min(l.w/dw,l.h/dh):Math.max(l.w/dw,l.h/dh);
 c.save();rect(c,l.x,l.y,l.w,l.h,l.type==='camera'?15:0);c.clip();
 if(l.fit==='contain'&&l.type!=='image'){c.fillStyle='#1d1d1d';c.fillRect(l.x,l.y,l.w,l.h);}
 c.drawImage(el,l.x+(l.w-dw*s)/2,l.y+(l.h-dh*s)/2,dw*s,dh*s);
 c.restore();return true;
}
function placeholder(c,l){
 const {x,y,w,h,type}=l;
 c.save();rect(c,x,y,w,h,type==='camera'?16:10);c.clip();
 const g=c.createLinearGradient(x,y,x+w,y+h);g.addColorStop(0,'#2b2b2b');g.addColorStop(1,'#1e1e1e');
 c.fillStyle=g;c.fillRect(x,y,w,h);
 c.setLineDash([8,8]);c.strokeStyle='#78787890';c.lineWidth=1.7;rect(c,x+3,y+3,w-6,h-6,9);c.stroke();
 c.fillStyle='#d8d8d8';c.textAlign='center';c.textBaseline='middle';
 c.font=`600 ${clamp(w/16,13,30)}px system-ui`;
 const msg=type==='camera'?'Камера не подключена'
  :type==='capture'?'Карта захвата не выбрана'
  :type==='media'?'Видеофайл не выбран'
  :type==='screen'?'Экран не выбран'
  :'Изображение не выбрано';
 c.fillText(msg,x+w/2,y+h/2,w-18);
 c.restore();
}
function drawChat(c,l){
 const {x,y,w,h}=l;
 const state=getChatState(l.channel);
 const embedded=l.embedded===true;
 const pad=embedded?7:14,headH=embedded?0:38;
 const fontSize=clamp(l.size||16,11,36);
 const lineH=Math.round(fontSize*1.32);
 c.save();rect(c,x,y,w,h,12);c.clip();
 c.fillStyle=`rgba(18, 22, 34, ${(l.bgOpacity??78)/100})`;
 c.fillRect(x,y,w,h);
 if(!embedded){
 c.fillStyle='rgba(145, 70, 255, 0.88)';
 c.fillRect(x,y,w,headH);
 c.fillStyle='#ffffff';
 c.font='700 13px system-ui';
 c.textBaseline='middle';
 c.textAlign='left';
 c.fillText(state.channel?`ЧАТ · #${state.channel}`:'ЧАТ TWITCH',x+pad,y+headH/2,w-60);
 const dotColor=state.status==='connected'?'#00f593':state.status==='connecting'||state.status==='reconnecting'?'#ffd166':'#d4d4d4';
 c.fillStyle=dotColor;c.beginPath();c.arc(x+w-pad-5,y+headH/2,4.5,0,Math.PI*2);c.fill();
 c.strokeStyle='rgba(255,255,255,0.12)';c.lineWidth=1;rect(c,x+.5,y+.5,w-1,h-1,12);c.stroke();
 }
 const bodyY=y+headH+pad,bodyH=h-headH-pad*2,maxW=w-pad*2;
 if(!state.channel){
  c.fillStyle='rgba(235,235,245,0.72)';c.font='500 14px system-ui';c.textAlign='center';
  c.fillText('Укажите канал Twitch',x+w/2,bodyY+bodyH/2-10,maxW);
  c.fillText('в свойствах слоя',x+w/2,bodyY+bodyH/2+12,maxW);
  c.restore();return;
 }
 if(!state.messages.length){
  if(embedded){c.restore();return;}
  c.fillStyle='rgba(235,235,245,0.68)';c.font='500 14px system-ui';c.textAlign='center';
  const note=state.status==='connected'?'Ждём сообщения в чате…':state.status==='error'?'Ошибка подключения к чату':'Подключаемся к Twitch…';
  c.fillText(note,x+w/2,bodyY+bodyH/2,maxW);
  c.restore();return;
 }
 c.textAlign='left';c.textBaseline='top';c.font=`500 ${fontSize}px system-ui`;
 const wrapped=[];
 for(const msg of state.messages.slice(-24)){
  const prefix=msg.user+': ';
  const words=(prefix+msg.text).split(/\s+/);
  let row='',first=true;
  for(const word of words){
   const test=row?row+' '+word:word;
   if(row&&c.measureText(test).width>maxW){
    wrapped.push({text:row,user:first?prefix:'',color:msg.color});
    row=word;first=false;
   }else row=test;
  }
  if(row)wrapped.push({text:row,user:first?prefix:'',color:msg.color});
 }
 const maxRows=Math.max(1,Math.floor(bodyH/lineH));
 const visible=wrapped.slice(-maxRows).map(row=>embedded?{...row,color:'#ecc67b'}:row);
 let cy=bodyY+bodyH-visible.length*lineH;
 for(const row of visible){
  if(row.user&&row.text.startsWith(row.user)){
   c.font=`700 ${fontSize}px system-ui`;c.fillStyle=row.color;
   c.fillText(row.user,x+pad,cy,maxW);
   const uw=c.measureText(row.user).width;
   c.font=`500 ${fontSize}px system-ui`;c.fillStyle='#f3f4f8';
   c.fillText(row.text.slice(row.user.length),x+pad+uw,cy,Math.max(10,maxW-uw));
  }else{
   c.font=`500 ${fontSize}px system-ui`;c.fillStyle='#f3f4f8';
   c.fillText(row.text,x+pad,cy,maxW);
  }
  cy+=lineH;
 }
 c.restore();
}
function drawTimer(c,l){
 const {x,y,w,h}=l;
 c.save();rect(c,x,y,w,h,12);c.clip();
 if((l.bgOpacity??55)>0){
  c.fillStyle=`rgba(16, 18, 26, ${(l.bgOpacity??55)/100})`;
  c.fillRect(x,y,w,h);
 }
 let text='00:00';
 if(l.timerMode==='clock'){
  const now=new Date();
  text=[now.getHours(),now.getMinutes(),now.getSeconds()].map(n=>String(n).padStart(2,'0')).join(':');
 }else{
  const leftMs=l.timerRunning?Math.max(0,(l.timerEnd||0)-Date.now()):(l.timerMinutes||5)*60*1000;
  const total=Math.ceil(leftMs/1000);
  const hh=Math.floor(total/3600),mm=Math.floor((total%3600)/60),ss=total%60;
  text=total<=0&&l.timerRunning?'СТАРТ!':[hh,mm,ss].slice(hh?0:1).map(n=>String(n).padStart(2,'0')).join(':');
 }
 c.fillStyle=l.color||'#f5f5f5';
 c.font=`750 ${clamp(l.size||64,16,188)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
 c.textAlign='center';c.textBaseline='middle';
 c.fillText(text,x+w/2,y+h/2,w-20);
 c.restore();
}
function lines(c,text,width){
 const rows=[];
 for(const raw of text.split('\n')){
  const words=raw.split(/\s+/);let row='';
  for(const word of words){
   const test=row?row+' '+word:word;
   if(row&&c.measureText(test).width>width){rows.push(row);row=word;}else row=test;
   if(rows.length>=16)return rows;
  }
  rows.push(row);
 }
 return rows.slice(0,16);
}
export function paint(canvas,scene,resources,selected){
 const c=canvas.getContext('2d',{alpha:false});
 c.setTransform(canvas.width/W,0,0,canvas.height/H,0,0);
 c.globalAlpha=1;c.fillStyle='#151515';c.fillRect(0,0,W,H);
 for(const l of scene?.layers||[]){
  if(!l.visible||!l.opacity)continue;
  c.save();c.globalAlpha=l.opacity/100;
  if(l.type==='background')bg(c,l);
  else if(l.type==='color'){c.fillStyle=l.color;c.fillRect(l.x,l.y,l.w,l.h);}
  else if(l.type==='chat')drawChat(c,l);
  else if(l.type==='timer')drawTimer(c,l);
  else if(l.type==='text'){
   rect(c,l.x,l.y,l.w,l.h);c.clip();c.fillStyle=l.color;c.font=`780 ${l.size}px system-ui`;
   c.letterSpacing=l.size>70?'-0.065em':'0px';c.textBaseline='top';
   lines(c,l.content,l.w).forEach((row,i)=>c.fillText(row,l.x,l.y+i*l.size*1.03,l.w));
  } else {
   const resource=resources.get(l.id);
   try {if(!resource?.element||!media(c,resource.element,l))placeholder(c,l);}
   catch{placeholder(c,l);}
  }
  c.restore();
 }
 if(selected?.visible){
  const {x,y,w,h,locked}=selected;
  c.save();c.lineWidth=3.5;c.strokeStyle=locked?'#dcdcdc9a':'#e7e7e7';c.strokeRect(x,y,w,h);
  c.fillStyle='#f8f8f8';
  if(!locked)for(const [a,b] of [[x,y],[x+w,y],[x,y+h],[x+w,y+h]])c.fillRect(a-5,b-5,10,10);
  c.restore();
 }
}
