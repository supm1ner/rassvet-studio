import {LYCEUM_KEYS} from './lyceum-assets.js';
export const W=1280,H=720;
export const clamp=(n,min,max)=>Math.min(max,Math.max(min,n));
export const uuid=()=>globalThis.crypto?.randomUUID?.()||`part-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,10)}`;
export const clone=(object)=>JSON.parse(JSON.stringify(object));
export const TYPES={
  background:{label:'Шаблон',icon:'spark',color:'#bcbcbc'},
  screen:{label:'Экран / окно',icon:'screen',color:'#c4c4c4'},
  capture:{label:'Карта захвата / Xbox',icon:'capture',color:'#9ec5ff'},
  camera:{label:'Камера',icon:'camera',color:'#d4d4d4'},
  media:{label:'Видеофайл',icon:'media',color:'#b8e0d2'},
  image:{label:'Изображение',icon:'image',color:'#b9b9b9'},
  chat:{label:'Чат Twitch',icon:'twitch',color:'#b899ff'},
  timer:{label:'Таймер',icon:'timer',color:'#ffd180'},
  text:{label:'Текст',icon:'text',color:'#d7d7d7'},
  color:{label:'Цвет',icon:'color',color:'#a9a9a9'},
};
export const BITRATE={min:400,max:8000};
export const SCHOOL_QUALITY='1080p60';
export const QUALITY={
 '540p24':{label:'540p · 24 кадр/с',width:960,height:540,fps:24,videoBitrateKbps:1800},
 '720p30':{label:'720p · 30 кадр/с',width:1280,height:720,fps:30,videoBitrateKbps:3000},
 '720p24':{label:'720p · 24 кадр/с',width:1280,height:720,fps:24,videoBitrateKbps:3000},
 '1080p24':{label:'1080p · 24 кадр/с',width:1920,height:1080,fps:24,videoBitrateKbps:4200},
 '1080p30':{label:'1080p · 30 кадр/с',width:1920,height:1080,fps:30,videoBitrateKbps:4500},
 '1080p60':{label:'1080p · 60 кадр/с',width:1920,height:1080,fps:60,videoBitrateKbps:6000},
};
export const PRESETS=[
  {id:'start',name:'Скоро начнём',note:'Заставка перед эфиром',tag:'01 / ВСТУПЛЕНИЕ'},
  {id:'main',name:'Основной эфир',note:'Экран и небольшая камера',tag:'02 / ИГРОВАЯ'},
  {id:'break',name:'Перерыв',note:'Тихий экран на паузу',tag:'03 / ПАУЗА'},
  {id:'chat',name:'Общение',note:'Крупная камера и подпись',tag:'04 / ДИАЛОГ'},
  {id:'blank',name:'Пустая сцена',note:'Начать с чистого листа',tag:'05 / СВОЯ СЦЕНА'},
];
export function newLayer(type,overrides={}){
 const area=({
  background:[0,0,W,H],camera:[876,450,356,200],screen:[0,0,W,H],capture:[0,0,W,H],
  media:[0,0,W,H],image:[300,110,680,480],chat:[920,84,324,540],timer:[460,290,360,120],
  text:[110,110,1060,125],color:[0,0,W,H]
 })[type];
 if(!area)return null;
 return {id:uuid(),type,name:TYPES[type].label,x:area[0],y:area[1],w:area[2],h:area[3],opacity:100,
   visible:true,locked:false,content:type==='text'?'Новая надпись':'',color:type==='text'||type==='timer'?'#f5f5f5':'#202020',
   size:type==='chat'?16:type==='timer'?64:101,fit:'cover',variant:'start',assetId:'',
   deviceId:'',audioDeviceId:'',channel:'',bgOpacity:type==='chat'?78:55,
   timerMode:'countdown',timerMinutes:5,timerRunning:false,timerEnd:0,loop:true,embedded:false,...overrides};
}
export function newScene(id='blank',name){
 const preset=PRESETS.find(e=>e.id===id)||PRESETS.at(-1);
 let layers=[];
 if(id==='start'){
   layers=[newLayer('background',{name:'Заставка',locked:true}),newLayer('text',{
     name:'Заголовок',content:'Скоро\nначнём.',x:94,y:248,w:840,h:280,size:118,
   })];
 }else if(id==='break'){
   layers=[newLayer('background',{name:'Фон перерыва',variant:'break',locked:true}),newLayer('text',{
     name:'Заголовок',content:'Скоро\nвернёмся.',x:94,y:248,w:910,h:280,size:110,
   })];
 }else if(id==='main'){
   layers=[newLayer('background',{name:'Подложка',variant:'main',locked:true}),
     newLayer('screen',{name:'Захват экрана',x:58,y:95,w:1164,h:552,fit:'contain'}),
     newLayer('camera',{name:'Веб-камера',x:926,y:470,w:269,h:151}),
     newLayer('text',{name:'Нижняя подпись',content:'ОСНОВНОЙ ЭФИР',x:67,y:653,w:710,h:60,size:31,color:'#dedede'})];
 }else if(id==='chat'){
   layers=[newLayer('background',{name:'Подложка',variant:'break',locked:true}),
     newLayer('camera',{name:'Веб-камера',x:320,y:146,w:640,h:360}),
     newLayer('text',{name:'Нижняя подпись',content:'РАЗГОВОР У ЭКРАНА',x:320,y:526,w:800,h:85,size:43})];
 }
 return {id:uuid(),name:name||preset.name,tag:preset.tag,preset:preset.id,layers};
}
function color(s,f){return typeof s==='string'&&/^#[a-f0-9]{6}$/i.test(s)?s:f;}
function str(v,max,f=''){return typeof v==='string'?v.slice(0,max):f;}
function num(v,lo,hi,f){return typeof v==='number'&&Number.isFinite(v)?clamp(Math.round(v),lo,hi):f;}
export function readProject(store){
 try{
   const data=JSON.parse(store.getItem('rassvet-studio-scenes-v1'));
   if(!Array.isArray(data?.scenes)||!data.scenes.length)return null;
   const ids=new Set();
   const safeId=(raw)=>{const s=typeof raw==='string'&&/^[\w-]{4,80}$/.test(raw)&&!ids.has(raw)?raw:uuid();ids.add(s);return s;};
   const normalizeScene=s=>({
     id:safeId(s?.id),name:str(s?.name,64,'Новая сцена'),tag:str(s?.tag,48,'СВОЯ СЦЕНА'),
     preset:PRESETS.some(p=>p.id===s?.preset)?s.preset:'blank',
     lyceum:LYCEUM_KEYS.includes(s?.lyceum)?s.lyceum:null,
     layers:Array.isArray(s?.layers)?s.layers.filter(l=>Object.hasOwn(TYPES,l?.type)).slice(0,30).map(l=>{
        const fallback=newLayer(l.type);
        return {...fallback,id:safeId(l.id),name:str(l.name,64,fallback.name),content:str(l.content,350),
          x:num(l.x,-W,W,fallback.x),y:num(l.y,-H,H,fallback.y),w:num(l.w,8,W*2,fallback.w),h:num(l.h,8,H*2,fallback.h),
          opacity:num(l.opacity,0,100,100),size:num(l.size,8,188,fallback.size),visible:l.visible!==false,locked:l.locked===true,
          color:color(l.color,fallback.color),fit:l.fit==='contain'?'contain':'cover',
          variant:['start','break','main'].includes(l.variant)?l.variant:'start',
          assetId:l.type==='image'&&typeof l.assetId==='string'&&/^[a-z0-9-]{4,80}$/i.test(l.assetId)?l.assetId:'',
          deviceId:str(l.deviceId,160,''),
          audioDeviceId:str(l.audioDeviceId,160,''),
          channel:str(l.channel,40,''),
          bgOpacity:num(l.bgOpacity,0,100,fallback.bgOpacity),
          timerMode:l.timerMode==='clock'?'clock':'countdown',
          timerMinutes:num(l.timerMinutes,1,180,5),
          timerRunning:l.timerRunning===true,
          timerEnd:typeof l.timerEnd==='number'&&Number.isFinite(l.timerEnd)?l.timerEnd:0,
          loop:l.loop!==false,embedded:l.type==='chat'&&l.embedded===true};
     }):[],
   });
   const scenes=data.scenes.slice(0,30).map(normalizeScene);
   const custom=Array.isArray(data.customPresets)?data.customPresets.slice(0,15).filter(x=>x?.scene&&typeof x.name==='string').map(p=>({
      id:safeId(p.id),name:str(p.name,64,'Мой шаблон'),scene:normalizeScene(p.scene),
   })):[];
   return {scenes,schoolMode:data.schoolMode===true,twitchChat:data.twitchChat!==false,twitchCue:num(data.twitchCue,0,35,12),customPresets:custom,active:scenes.some(s=>s.id===data.active)?data.active:scenes[0].id,
     quality:Object.hasOwn(QUALITY,data.quality)?data.quality:'720p30',
     videoBitrate:num(data.videoBitrate,BITRATE.min,BITRATE.max,null),
     volume: {mic:num(data.volume?.mic,0,100,80), screen:num(data.volume?.screen,0,100,75)},
     muted: {mic:data.muted?.mic===true,screen:data.muted?.screen===true}};
 }catch{return null;}
}
export function writeProject(store,state){
 try{
  store.setItem('rassvet-studio-scenes-v1',JSON.stringify({
    scenes:state.scenes,schoolMode:state.schoolMode,customPresets:state.customPresets,active:state.active,quality:state.quality,videoBitrate:state.videoBitrate,
    volume:state.volume,muted:state.muted,
  }));
 }catch{}
}
