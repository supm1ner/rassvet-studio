import {createTwitchAccount} from './twitch-account.js';
import {createTwitchOverlayState} from './twitch-overlays.js';
import {W,H,clamp,uuid,clone,TYPES,BITRATE,QUALITY,SCHOOL_QUALITY,PRESETS,newScene,newLayer,readProject,writeProject} from './scene.js';
import {paint} from './painter.js';
import {linuxNativeScreen,displayOptions,awaitScreenFrame} from './screen-source.js';
import {schoolScenes,addMissingSchoolScenes} from './lyceum.js';
import {lyceumAssetName,fetchLyceumArtwork} from './lyceum-assets.js';
import {saveImage,loadImage} from './image-store.js';
import {native,outputs,audioMixer,readable} from './output.js';
import {ensureChat,normalizeChannel,disconnectChat,getChatState,closeAllChats,setNativeChatFeed} from './twitch-chat.js';

const $=(s,root=document)=>root.querySelector(s);
const escapes={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
const esc=(s)=>String(s??'').replace(/[&<>"']/g,c=>escapes[c]);
const I={
 add:'<path d="M12 5v14M5 12h14"/>', settings:'<circle cx="12" cy="12" r="3"/><path d="m18.7 14.6 1.3 2.2-2.2 2.2-2.2-1.3-1 .4-.6 2.5h-3l-.6-2.5-1-.4-2.2 1.3L5 16.8l1.3-2.2-.4-1-2.5-.6v-3L6 9.4l.4-1L5.1 6.2l2.2-2.2 2.2 1.3 1-.4.6-2.5h3l.6 2.5 1 .4L18 4l2.1 2.2-1.3 2.2.4 1 2.5.6v3l-2.5.6z"/>',
 scenes:'<rect x="3" y="6" width="14" height="13" rx="2"/><path d="M7 3h12a2 2 0 0 1 2 2v10"/>', layers:'<path d="m12 3 9 5-9 5-9-5zm9 10-9 5-9-5m18 5-9 5-9-5"/>',
 spark:'<path d="M12 2c1.4 6 3.2 8 10 10-6.8 2-8.6 4-10 10-1.4-6-3.2-8-10-10 6.8-2 8.6-4 10-10Z"/>',
 screen:'<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
 capture:'<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h4m-4 4h2m6-4h4v4h-4z"/>',
 media:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m10 9 5 3-5 3V9z"/>',
 timer:'<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M9 2h6"/>',
 camera:'<rect x="3" y="5" width="14" height="14" rx="3"/><path d="m17 9 4-2v10l-4-2"/>',
 image:'<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 5.5-5 3.5 3 4.5-5 4.5 5"/>',
 text:'<path d="M4 5h16M12 5v14m-4 0h8M4 5v3m16-3v3"/>',
 color:'<path d="m12 3 6 7a7 7 0 1 1-12 0l6-7Z"/>',
 mic:'<rect x="9" y="2.5" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2m-7 9v3m-3 0h6"/>',
 volume:'<path d="M3 9h4l4-3v12l-4-3H3zM15 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12"/>',
 mute:'<path d="M3 9h4l4-3v12l-4-3H3zm12 1 5 5m0-5-5 5"/>',
 eye:'<path d="M2.5 12s3.2-6 9.5-6 9.5 6 9.5 6-3.2 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2"/>',
 hide:'<path d="m3 3 18 18M10.6 6.1 12 6c6.3 0 9.5 6 9.5 6a13 13 0 0 1-2.2 2.7M6.2 7.7a15 15 0 0 0-3.7 4.3s3.2 6 9.5 6c1.6 0 3-.4 4.1-1"/>',
 lock:'<rect x="6" y="10" width="12" height="10" rx="2"/><path d="M9 10V7a3 3 0 1 1 6 0v3"/>',
 unlock:'<rect x="6" y="10" width="12" height="10" rx="2"/><path d="M9 10V7a3 3 0 0 1 5.3-1.9"/>',
 pen:'<path d="m5 17-.8 3.8 3.8-.8 11-11-3-3-11 11zm10-11 2.4-2.4a1.5 1.5 0 0 1 2 0l1 1a1.5 1.5 0 0 1 0 2L18 9"/>',
 copy:'<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 5H6a2 2 0 0 0-2 2v9"/>',
 trash:'<path d="M3 7h18m-14 0 1 13h8l1-13M9 7l1-3h4l1 3"/>',
 up:'<path d="m6 15 6-6 6 6"/>', down:'<path d="m6 9 6 6 6-6"/>',
 more:'<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
 check:'<path d="m5 12 4 4L19 6"/>',close:'<path d="m6 6 12 12M18 6 6 18"/>',
 take:'<path d="M3 12h16m-6-6 6 6-6 6"/>',
 pulse:'<path d="M3 12h5l3-7 3 14 2-7h5"/>',
 dot:'<circle cx="12" cy="12" r="6" fill="currentColor" stroke="none"/>',
 stop:'<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>',
 twitch:'<path d="M4 3h17v11l-5 5h-4l-3 3v-3H4V3zm7 5v5m5-5v5"/>',
 download:'<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>',
 };
const svg=(name)=>`<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${I[name]||I.more}</svg>`;
const iconButton=(name,label,attrs='')=>`<button type="button" class="icon-button" ${attrs} title="${esc(label)}" aria-label="${esc(label)}">${svg(name)}</button>`;

const app=$('#app');
app.innerHTML=`
<header class="topbar">
  <div class="brand"><img src="./src/assets/lyceum34/avatar.png" alt="" width="31" height="31"><strong>Лицей 34 Студия</strong></div>
  <button class="workspace-label school-quick" type="button" id="loadLyceum" title="Открыть сцены Лицея №34"><i></i> Школьные эфиры · Сцены</button>
  <div class="top-actions"><span class="local-status" id="runtime"></span><div class="event-label" id="eventStatus"><i></i>НЕ В ЭФИРЕ</div>${iconButton('settings','Настройки студии','id="settings"')}</div>
</header>
<div class="studio-content">
  <div class="workspace">
    <aside class="left-column" aria-label="Сцены и источники">
      <section class="panel scenes-panel">
        <header class="panel-heading"><span class="panel-title">${svg('scenes')}<h2>Сцены</h2></span>${iconButton('add','Добавить сцену','id="addScene"')}</header>
        <div id="sceneList" class="scene-list" aria-label="Список сцен"></div>
        <div class="item-toolbar"><span id="sceneCount"></span><div>${iconButton('pen','Переименовать сцену','id="renameScene"')}${iconButton('spark','Сохранить как шаблон','id="savePreset"')}${iconButton('copy','Дублировать сцену','id="duplicateScene"')}${iconButton('trash','Удалить сцену','id="deleteScene"')}</div></div>
      </section>
      <section class="panel layers-panel">
        <header class="panel-heading"><span class="panel-title">${svg('layers')}<h2>Источники</h2></span>${iconButton('add','Добавить источник','id="addLayer"')}</header>
        <div id="layerList" class="layer-list" aria-label="Слои выбранной сцены"></div>
        <div class="item-toolbar"><span>Выше = спереди</span><div>${iconButton('up','Поднять слой','id="layerUp"')}${iconButton('down','Опустить слой','id="layerDown"')}${iconButton('trash','Удалить слой','id="removeLayer"')}</div></div>
      </section>
    </aside>
    <div class="production-column">
      <section class="panel monitors" aria-label="Видеомикшер">
        <header class="panel-heading monitor-heading"><span class="panel-title">${svg('screen')}<h2>Видео</h2></span><span class="monitor-size" id="formatBadge">1280 × 720</span></header>
        <div class="screens">
          <section class="screen-cell"><div class="screen-label"><span><i></i> Предпросмотр</span><small id="previewName"></small></div><div class="video-frame preview-frame"><canvas id="preview" width="640" height="360" tabindex="0" aria-label="Предпросмотр сцены. Перетаскивайте источники мышкой или используйте стрелки."></canvas></div><div class="video-meta"><span>Монтаж сцены</span><span>16:9</span></div></section>
          <section class="screen-cell program-cell"><div class="screen-label"><span><i></i> Программа</span><small id="programName"></small></div><div class="video-frame program-frame"><canvas id="program" width="1280" height="720" aria-label="Сцена на выходе записи и трансляции"></canvas></div><div class="video-meta"><span id="programBadge">ВЫХОД · ОЖИДАНИЕ</span><span>16:9</span></div></section>
        </div>
        <div class="take-bar"><div><strong>Переключение сцены</strong><small>Предпросмотр не меняет эфир сам.</small></div><button id="take" class="button primary" type="button">Применить к программе ${svg('take')}</button><span class="take-shortcut"><kbd>Ctrl</kbd> + <kbd>Enter</kbd></span></div>
      </section>
      <section class="panel mixer-panel" aria-label="Микшер звука">
        <header class="panel-heading"><span class="panel-title">${svg('pulse')}<h2>Микшер звука</h2></span><span class="tiny-label">2 канала</span></header>
        <div id="mixer"></div>
      </section>
    </div>
    <aside class="right-column" aria-label="Инспектор источника">
      <section class="panel inspector-panel">
        <header class="panel-heading"><span class="panel-title">${svg('settings')}<h2>Свойства слоя</h2></span></header>
        <div id="inspector" class="inspector"></div>
        <div class="inspector-help">Положение и размер меняют только предпросмотр.</div>
      </section>
    </aside>
  </div>
  <footer class="actionbar"><div class="session-state"><span class="status-signal"></span><div><strong id="outputHeadline">Готово к записи</strong><small id="outputSummary">Только локальная студия</small></div><time id="elapsed" aria-label="Длительность записи или эфира">00:00</time></div><div class="action-buttons">
    <button class="button secondary" id="localTest" type="button">${svg('pulse')} <span>Тест кодировщика</span></button>
    <button class="button secondary" id="inspectorTest" type="button">${svg('pulse')} <span>Тест Twitch</span></button>
    <button class="button secondary" id="record" type="button">${svg('dot')} <span>Запись</span></button>
    <button class="button primary live-button" id="live" type="button">${svg('twitch')} <span>Трансляция</span></button>
  </div></footer>
</div>
<p id="notice" role="status" aria-live="polite"></p>
<dialog id="modal" aria-labelledby="modalHeading"><div id="modalInner"></div></dialog>
<input id="imageFile" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" hidden>
<input id="mediaFile" type="file" accept="video/mp4,video/webm,video/quicktime,video/x-matroska" hidden>
<input id="obsFile" type="file" accept=".json,application/json" hidden>`;

const defaults=schoolScenes();
const loaded=readProject(localStorage);
const state={scenes:loaded?.scenes||defaults,customPresets:loaded?.customPresets||[],active:loaded?.active||defaults[0].id,
 schoolMode:loaded?loaded.schoolMode:true,twitchChat:loaded?.twitchChat!==false,twitchCue:loaded?.twitchCue??12,quality:loaded?.quality||SCHOOL_QUALITY,videoBitrate:loaded?.videoBitrate??null,volume:loaded?.volume||{mic:80,screen:75},
 muted:loaded?.muted||{mic:false,screen:false},layer:null,program:null};
const resources=new Map(),screenIssues=new Map();
let programResources=new Map();
const preview=$('#preview'), program=$('#program'), dialog=$('#modal');
const mixer=audioMixer(state);
const controller=outputs(renderOutput);
let editingAsset=null,noticeTimer=0,paintTimer=0,lastPaint=0,lastPreviewPaint=0,lastMeter=0,drag=null,captureBusy=false;
const activeScene=()=>state.scenes.find(s=>s.id===state.active);
const activeLayer=()=>activeScene().layers.find(l=>l.id===state.layer);
const setLayer=()=>state.layer=activeScene().layers.at(-1)?.id||null;
const restoration=new Map();
const twitchTimeline=createTwitchOverlayState();
const wallStart=Date.now()-performance.now();
const monotonicUTC=()=>wallStart+performance.now();
let overlayOwner='',overlayEpoch=0,overlayPending=false,overlayTimer=0,overlayVerified=false,ownerHasChat=false;

state.program=clone(state.scenes.find(s=>s.lyceum==='starting')||activeScene());
setSchoolTheme();
setLayer();
function save(){writeProject(localStorage,state);}
function outputQuality(){const q=QUALITY[state.quality];return {...q,videoBitrateKbps:state.videoBitrate??q.videoBitrateKbps};}
function qualitySummary(){const q=outputQuality();return q.label+' · '+q.videoBitrateKbps+' кбит/с';}
function setSchoolTheme(){document.documentElement.dataset.studioKit=state.schoolMode?'lyceum34':'mono';}
function nativeChatScene(scene){
 if(!overlayOwner||!ownerHasChat||!state.twitchChat||scene.lyceum!=='live')return scene;
 return {...scene,layers:scene.layers.map(l=>l.type==='chat'
  ? {...l,visible:true,channel:overlayOwner} : l)};
}
function resetNativeOverlay(){
 overlayVerified=false;twitchTimeline.reset();setNativeChatFeed(null);
}
function twitchAccountChanged(s){
 refreshTwitchAccountPane(s);
 const channel=s.phase==='signed'?s.login:'';
 if(channel===overlayOwner&&ownerHasChat===s.canChat)return;
 overlayOwner=channel;ownerHasChat=!!s.canChat;
 overlayEpoch++;resetNativeOverlay();
 if(channel){void readNativeOverlays();}
 else draw();
}
async function readNativeOverlays(){
 clearTimeout(overlayTimer);
 if(!overlayOwner||overlayPending)return;
 const generation=overlayEpoch,owner=overlayOwner;overlayPending=true;
 try{
  const v=await window.__TAURI__.core.invoke('studio_twitch_overlay');
  if(overlayEpoch!==generation||overlayOwner!==owner)return;
  if(v?.channel!==owner){void twitchLogin.refresh();return;}
  if(ownerHasChat)setNativeChatFeed(v);
  const c=controller.status(), active=c.phase==='running'&&c.mode==='twitch'&&v.live===true;
  if(active&&!overlayVerified)twitchTimeline.start(monotonicUTC());
  else if(!active&&overlayVerified)twitchTimeline.stop();
  overlayVerified=active;
  twitchTimeline.observeFollowers(v.followers,monotonicUTC(),v.followersStatus);
  draw();
 }catch{
  if(overlayEpoch===generation){
   overlayVerified=false;twitchTimeline.stop();
   twitchTimeline.observeFollowers([],monotonicUTC(),'unavailable');
   if(ownerHasChat)setNativeChatFeed({channel:owner,chatStatus:'unavailable',messages:[]});
   draw();
  }
 }finally{
  overlayPending=false;
  if(overlayOwner)overlayTimer=setTimeout(readNativeOverlays,2000);
 }
}
function drawPreview(){paint(preview,nativeChatScene(activeScene()),resources,activeLayer());}
function drawProgram(){
 const now=monotonicUTC();
 const publicOverlay=overlayVerified?twitchTimeline.view(now):null;
 paint(program,nativeChatScene(state.program),programResources,null,publicOverlay);
 if(publicOverlay?.live){
  const cue=twitchTimeline.takeCue(now);
  if(cue)mixer.twitchCue(cue.kind,state.twitchCue/100);
 }
}
function draw(){drawPreview();drawProgram();}
function tick(){
 if(paintTimer)clearTimeout(paintTimer);
 const elapsed=performance.now();
 const status=controller.status();
 const moving=[...resources.values(),...programResources.values()].some(r=>r.element?.tagName==='VIDEO'&&((r.stream?.active)||(!r.element.paused&&!r.element.ended)));
 const hasTimer=[...activeScene().layers,...state.program.layers].some(l=>l.type==='timer'&&l.visible&&l.opacity>0);
 const painting=moving||status.phase==='running',frameTime=1000/QUALITY[state.quality].fps;
 if((painting&&elapsed-lastPaint>=frameTime-1)||(hasTimer&&elapsed-lastPaint>=250)){
  if(status.phase==='running'&&state.quality===SCHOOL_QUALITY){
   drawProgram();
   if(elapsed-lastPreviewPaint>=33){drawPreview();lastPreviewPaint=elapsed;}
  }else draw();
  lastPaint=elapsed;
 }
 if(elapsed-lastMeter>66){
  for(const kind of ['mic','screen']){
   const meter=$(`[data-meter="${kind}"]`);
   if(meter)meter.style.setProperty('--level',mixer.level(kind)*100+'%');
  }
  if(status.started)$('#elapsed').textContent=clock((Date.now()-status.started)/1000);
  lastMeter=elapsed;
 }
 paintTimer=setTimeout(tick,painting?Math.max(4,frameTime-(performance.now()-lastPaint)):hasTimer?200:130);
}
function notify(text,error=false){
 clearTimeout(noticeTimer);
 const e=$('#notice');e.textContent=text;e.dataset.tone=error?'error':'info';
 noticeTimer=setTimeout(()=>{e.textContent='';},error?7500:4300);
}
function clock(seconds){
 const t=Math.max(0,Math.floor(seconds)),h=Math.floor(t/3600),m=Math.floor(t%3600/60),s=t%60;
 return [h,m,s].slice(h?0:1).map(n=>String(n).padStart(2,'0')).join(':');
}
function renderNames(){
 $('#previewName').textContent=activeScene().name;
 $('#programName').textContent=state.program.name;
 const quality=QUALITY[state.quality];
 $('#formatBadge').textContent=`${quality.width} × ${quality.height}`;
 const waiting=activeScene().layers.some(l=>l.type==='image'&&l.visible&&l.opacity>0&&lyceumAssetName(l.assetId)&&!resources.has(l.id));
 const same=JSON.stringify(activeScene())===JSON.stringify(state.program)&&
   state.program.layers.every(l=>resources.get(l.id)===programResources.get(l.id));
 $('#take').disabled=same||waiting;
 $('#take').title=waiting?'Загружается графика Лицея №34':same?'Эта версия сцены уже в программе':'Применить к программе · Ctrl + Enter';
}
function renderScenes(){
 $('#sceneList').innerHTML=state.scenes.map((s,i)=>`<button type="button" class="scene-button" data-scene="${s.id}" aria-pressed="${s.id===state.active}">
   <span class="scene-thumb thumb-${s.preset}${s.lyceum?' thumb-lyceum34':''}"><small>${String(i+1).padStart(2,'0')}</small></span><span class="scene-copy"><strong>${esc(s.name)}</strong><small>${s.id===state.program.id?'В программе':esc(s.tag.split('/').at(-1).trim().toLowerCase())}</small></span>${s.id===state.program.id?'<i class="scene-program" aria-label="В программе"></i>':''}</button>`).join('');
 $('#sceneCount').textContent=state.scenes.length+' / 30';
 $('#deleteScene').disabled=state.scenes.length<=1;
 $('#duplicateScene').disabled=$('#addScene').disabled=state.scenes.length>=30;
}
function renderLayers(){
 const layers=activeScene().layers;
 $('#layerList').innerHTML=layers.length?[...layers].reverse().map(l=>`
  <div class="layer-row ${l.id===state.layer?'selected':''} ${l.visible?'':'layer-hidden'}" data-layer-row="${l.id}">
    <button type="button" class="layer-select" data-layer="${l.id}" aria-pressed="${l.id===state.layer}" title="${esc(l.name)}">
      <span class="layer-icon" style="--layer-color:${TYPES[l.type].color}">${svg(TYPES[l.type].icon)}</span><span>${esc(l.name)}</span></button>
    ${iconButton(l.visible?'eye':'hide',l.visible?'Скрыть слой':'Показать слой',`data-layer-toggle="visible:${l.id}" aria-pressed="${!l.visible}"`)}
    ${iconButton(l.locked?'lock':'unlock',l.locked?'Разблокировать слой':'Заблокировать слой',`data-layer-toggle="locked:${l.id}" aria-pressed="${l.locked}"`)}
  </div>`).join(''):'<p class="empty">Слоёв пока нет. Добавьте первый.</p>';
 const at=layers.findIndex(l=>l.id===state.layer);
 $('#layerUp').disabled=at<0||at===layers.length-1;
 $('#layerDown').disabled=at<1;
 $('#removeLayer').disabled=at<0;
 $('#addLayer').disabled=layers.length>=30;
}
function renderInspector(){
 const l=activeLayer(),el=$('#inspector');
 if(!l){el.innerHTML='<p class="empty inspector-empty">Выберите источник, чтобы настроить положение и вид.</p>';return;}
 const data=TYPES[l.type];
 const chatState=l.type==='chat'?getChatState(l.channel):null;
 const chatActive=chatState&&chatState.status!=='idle';
 const number=(prop,name,min,max)=>`<label class="number-field"><span>${name}</span><input type="number" aria-label="${name}" data-prop="${prop}" min="${min}" max="${max}" step="1" value="${l[prop]}" ${l.locked?'disabled':''}></label>`;
 const media=['camera','capture','screen','media','image'].includes(l.type);
 const connected=resources.has(l.id);
 const warning=l.type==='screen'?screenIssues.get(l.id):'';
 const actualVideo=resources.get(l.id)?.stream?.getVideoTracks()[0]?.getSettings?.();
 const actualFormat=actualVideo?.width&&actualVideo?.height?
   actualVideo.width+' × '+actualVideo.height+(actualVideo.frameRate?' · '+Math.round(actualVideo.frameRate)+' кадр/с':''):'';
 el.innerHTML=`
  <div class="inspector-ident"><div class="type-icon" style="--layer-color:${data.color}">${svg(data.icon)}</div><div><label class="sr-only" for="layerName">Название источника</label><input id="layerName" maxlength="64" value="${esc(l.name)}" data-prop="name"><small>${data.label}${l.locked?' · заблокирован':''}</small></div></div>
  <div class="field-label">ГЕОМЕТРИЯ <span>PX</span></div><div class="geometry">${number('x','X',-W,W)}${number('y','Y',-H,H)}${number('w','Ширина',8,W*2)}${number('h','Высота',8,H*2)}</div>
  <label class="range-field"><span>Непрозрачность <output id="opacityValue">${l.opacity}%</output></span><input type="range" min="0" max="100" data-prop="opacity" aria-label="Непрозрачность" value="${l.opacity}" style="--value:${l.opacity}%" ${l.locked?'disabled':''}></label>
  ${l.type==='text'?`<label class="text-field">Текст на экране<textarea data-prop="content" maxlength="350" rows="2" ${l.locked?'disabled':''}>${esc(l.content)}</textarea></label><div class="extra-fields">${number('size','Размер текста',8,188)}<label class="color-field">Цвет текста<input data-prop="color" type="color" value="${l.color}" ${l.locked?'disabled':''}></label></div>`:''}
  ${l.type==='color'?`<label class="color-field">Заливка<input data-prop="color" type="color" value="${l.color}" ${l.locked?'disabled':''}></label>`:''}
  ${l.type==='chat'?`<label class="text-field">Канал Twitch<input type="text" data-prop="channel" maxlength="40" placeholder="например, lyceum34_kostroma" value="${esc(l.channel)}"></label><div class="extra-fields">${number('size','Шрифт',11,36)}${number('bgOpacity','Фон %',0,100)}</div><button class="button secondary asset-button" id="connectChat" type="button">${svg('twitch')} ${chatActive?'Отключить чат':'Подключить чат'}</button><p class="info-note">Показ в программе: подключите чат, нажмите глазок слоя и примените сцену. Доступ зависит от Twitch; следите за модерацией.</p>`:''}
  ${l.type==='timer'?`<label class="select-field">Режим <select data-prop="timerMode"><option value="countdown" ${l.timerMode!=='clock'?'selected':''}>Обратный отсчёт</option><option value="clock" ${l.timerMode==='clock'?'selected':''}>Текущее время</option></select></label>${l.timerMode!=='clock'?`<div class="extra-fields">${number('timerMinutes','Минут',1,180)}${number('size','Шрифт',16,188)}</div>`:`<div class="extra-fields">${number('size','Шрифт',16,188)}</div>`}<div class="extra-fields">${number('bgOpacity','Фон %',0,100)}<label class="color-field">Цвет<input data-prop="color" type="color" value="${l.color}" ${l.locked?'disabled':''}></label></div>${l.timerMode!=='clock'?`<div class="modal-actions"><button type="button" class="button secondary" id="timerToggle">${l.timerRunning?'Пауза':'Старт'}</button><button type="button" class="button secondary" id="timerReset">Сброс</button></div>`:''}`:''}
  ${l.type==='media'?`<label class="checkbox-field"><input type="checkbox" data-prop="loop" ${l.loop!==false?'checked':''}> Зацикливать видео</label>`:''}
  ${actualFormat?`<p class="info-note" id="actualCaptureFormat">Сигнал устройства: ${esc(actualFormat)}</p>`:''}
  ${media?`<label class="select-field">Заполнение <select data-prop="fit"><option value="cover" ${l.fit==='cover'?'selected':''}>Обрезать по рамке</option><option value="contain" ${l.fit==='contain'?'selected':''}>Вместить целиком</option></select></label><button class="button secondary asset-button" id="connectAsset" type="button">${svg(data.icon)} ${connected?'Заменить источник':l.type==='image'?'Выбрать изображение':l.type==='media'?'Выбрать видеофайл':l.type==='screen'?'Выбрать экран / окно':l.type==='capture'?'Выбрать карту захвата':'Подключить камеру'}</button>${warning?`<p class="screen-source-error" role="status">${esc(warning)}</p>`:''}${connected?`<button type="button" id="disconnectAsset" class="link-button">Отключить источник</button>`:''}`:''}`;
}
function renderMixer(){
 const mic=resources.has('microphone');
 const screenInProgram=state.program.layers.some(l=>['screen','capture','camera'].includes(l.type)&&l.visible&&l.opacity>0&&programResources.get(l.id)?.stream?.getAudioTracks().some(t=>t.readyState==='live'));
 const el=$('#mixer');
 el.innerHTML=[['mic','Микрофон',mic?'Подключён':'Не подключён','mic'],['screen','Звук захвата',screenInProgram?'В программе':'Нет сигнала','volume']].map(([kind,label,status,icon])=>`
 <section class="mix-channel">
   <div class="mix-title"><span class="mix-icon">${svg(icon)}</span><div><strong>${label}</strong><small>${status}</small></div>${iconButton(state.muted[kind]?'mute':'volume',state.muted[kind]?'Включить: '+label:'Заглушить: '+label,`data-mute="${kind}" aria-pressed="${state.muted[kind]}"`)}</div>
   <div class="meter" data-meter="${kind}" aria-hidden="true"></div>
   <label class="mix-range"><input type="range" min="0" max="100" value="${state.volume[kind]}" style="--value:${state.volume[kind]}%" aria-label="Громкость: ${label}" data-volume="${kind}"><output id="volume-${kind}">${state.volume[kind]}%</output></label>
 </section>`).join('')+`<button type="button" class="link-button mic-connect" id="connectMic">${svg('mic')}${mic?'Отключить микрофон':'Подключить микрофон'}</button>`;
}
function renderOutput(s=controller.status()){
 if(s.phase==='idle'&&inspectorFrames)clearPrivateTest();
 if(s.phase!=='running'||s.mode!=='twitch'){
  if(overlayVerified){overlayVerified=false;twitchTimeline.stop();}
  if(s.phase==='idle'&&!outputIntentBusy)mixer.finishTwitchCues();
 }
 const busy=s.phase!=='idle';
 const ongoing=s.phase==='running';
 $('#loadLyceum').disabled=busy;
 $('#loadLyceum').setAttribute('aria-pressed',String(state.schoolMode));
 $('#runtime').innerHTML=`<i></i>${native()?'НАСТОЛЬНАЯ':'ЛОКАЛЬНАЯ ВЕБ-ВЕРСИЯ'}`;
 const stateNode=$('#eventStatus');
 stateNode.dataset.output=ongoing?s.mode:'idle';
 stateNode.classList.toggle('event-running',ongoing);
 stateNode.innerHTML='<i></i>'+(ongoing?s.mode==='twitch'?'ОТПРАВКА В TWITCH':s.mode==='inspector'?'ТЕСТ TWITCH · НЕПУБЛИЧНО':s.mode==='test'?'ЛОКАЛЬНЫЙ ТЕСТ':'ИДЁТ ЗАПИСЬ':'НЕ В ЭФИРЕ');
 $('#programBadge').textContent='ВЫХОД · '+(ongoing?'АКТИВЕН':'ОЖИДАНИЕ');
 $('#outputHeadline').textContent=s.phase==='starting'?'Подготовка видео…':s.phase==='stopping'?'Сохраняем результат…':ongoing?s.mode==='twitch'?'Поток отправляется':s.mode==='inspector'?'Тестовый сигнал отправляется':s.mode==='test'?'Проверка кодировщика':'Идёт запись':'Готово к записи';
 $('#outputSummary').textContent=(s.detail||s.path?.split(/[\\/]/).at(-1)||qualitySummary()+' · '+(native()?'FFmpeg':'WebM')).slice(0,200);
 if(!s.started)$('#elapsed').textContent='00:00';
 $('.actionbar').classList.toggle('output-active',ongoing);
 $('.actionbar').dataset.output=ongoing?s.mode:'idle';
 for(const [id,target,label,icon] of [['record','record','Запись','dot'],['live','twitch','Трансляция','twitch'],['localTest','test','Тест кодировщика','pulse'],['inspectorTest','inspector','Тест Twitch','pulse']]){
   const b=$('#'+id); b.disabled=busy&&!(ongoing&&s.mode===target);
   b.setAttribute('aria-pressed',String(ongoing&&s.mode===target));
   b.innerHTML=`${svg(ongoing&&s.mode===target?'stop':icon)} <span>${ongoing&&s.mode===target?'Остановить':label}</span>`;
   if(target==='twitch'||target==='test'||target==='inspector')b.title=native()?label:'Только в настольной студии';
 }
}
function renderAll(){
 renderScenes();renderLayers();renderInspector();renderMixer();renderNames();renderOutput();draw();
}
function renderSelection(){renderLayers();renderInspector();draw();}
function chooseScene(id){
 if(!state.scenes.some(s=>s.id===id))return;
 state.active=id;setLayer();evictInactiveImages();save();renderAll();restoreSceneImages(activeScene());
}
function loadSchoolScenes(){
 if(controller.status().phase!=='idle')return;
 const result=addMissingSchoolScenes(state.scenes);
 if(!result.ok){notify('Освободите места для школьного набора: '+result.missing+' сцен. Ваши сцены не затронуты.',true);return;}
 state.scenes=result.scenes;state.schoolMode=true;state.quality=SCHOOL_QUALITY;state.videoBitrate=null;
 const start=state.scenes.find(s=>s.lyceum==='starting');
 const old=programResources;
 state.active=start.id;state.program=clone(start);
 programResources=new Map(start.layers.map(l=>[l.id,resources.get(l.id)]).filter(([,r])=>r));
 for(const r of old.values())disposeUnused(r);
 closeAllChats();setLayer();setSchoolTheme();syncMixer();evictInactiveImages();save();closeDialog();
 resizeOutput();renderAll();restoreSceneImages(start,true);
 notify('Лицей №34: шесть сцен, 1080p · 60 кадр/с. Трансляция не запускалась.');
}
function take(){
 if($('#take').disabled)return;
 state.program=clone(activeScene());
 const old=programResources;
 programResources=new Map(state.program.layers.map(l=>[l.id,resources.get(l.id)]).filter(([,r])=>r));
 for(const r of old.values())disposeUnused(r);
 syncMixer();
 collectAssets();renderNames();renderScenes();renderMixer();draw();notify('Сцена «'+state.program.name+'» на выходе.');
}
function collectAssets(){
 const ids=new Set(state.scenes.flatMap(s=>s.layers).map(l=>l.id));
 for(const id of resources.keys())if(id!=='microphone'&&!ids.has(id))dropAsset(id);
}
function scrubResource(resource){
 resource?.stream?.getTracks().forEach(t=>t.stop());
 if(resource?.element?.tagName==='VIDEO')resource.element.srcObject=null;
 if(resource?.screenSink)resource.element.remove();
 if(resource?.url)URL.revokeObjectURL(resource.url);
 resource?.element?.close?.();
}
function disposeUnused(r){
 if(!r||[...resources.values(),...programResources.values()].includes(r))return;
 if(r.key)mixer.remove(r.key);
 scrubResource(r);
}
function dropAsset(id,both=false){
 const working=resources.get(id);resources.delete(id);
 const onAir=both?programResources.get(id):null;
 if(both)programResources.delete(id);
 disposeUnused(working);
 if(working!==onAir)disposeUnused(onAir);
}
function syncMixer(){
 mixer.update({layers:state.program.layers.map(l=>({...l,id:programResources.get(l.id)?.key||l.id}))});
}
function assignAsset(id,value){
 dropAsset(id);value.key=uuid();resources.set(id,value);
 if(value.stream){
  if(value.stream.getAudioTracks().length)mixer.attach(value.key,value.stream,id==='microphone'?'mic':'screen');
  for(const t of value.stream.getTracks())t.addEventListener('ended',()=>{
   if(value.stream.active&&t.kind!=='video')return;
   if(resources.get(id)===value)resources.delete(id);
   if(programResources.get(id)===value)programResources.delete(id);
   disposeUnused(value);syncMixer();renderInspector();renderMixer();renderNames();draw();
   notify('Источник отключён системой.');
  });
 }
 syncMixer();
}
async function decodeImage(file){
 let element,url;
 try{
  if(typeof createImageBitmap==='function')element=await createImageBitmap(file);
  else{element=new Image();url=URL.createObjectURL(file);element.src=url;await element.decode();}
  const width=element.naturalWidth||element.width,height=element.naturalHeight||element.height;
  if(!width||!height||width*height>16_000_000)throw Error('Для сцены подходит изображение до 16 мегапикселей.');
  return {element,url};
 }catch(error){element?.close?.();if(url)URL.revokeObjectURL(url);throw error;}
}
function programReady(){
 return !state.program.layers.some(l=>l.type==='image'&&l.visible&&l.opacity>0&&lyceumAssetName(l.assetId)&&!programResources.has(l.id));
}
function evictInactiveImages(){
 const layers=state.scenes.flatMap(s=>s.id===state.active?[]:s.layers);
 for(const l of layers)if(l.type==='image'&&l.assetId&&resources.has(l.id))dropAsset(l.id);
}
async function restoreSceneImages(scene,initial=false){
 for(const l of scene.layers){
  if(scene.id!==state.active&&(!initial||state.program.id!==scene.id))break;
  if(l.type!=='image'||!l.assetId||resources.has(l.id))continue;
  const id=l.assetId,flight=Symbol();
  restoration.set(l.id,flight);
  try{
   const school=lyceumAssetName(id);
   const blob=school?await fetchLyceumArtwork(id):await loadImage(id);
   if(!blob)continue;
   const resource=await decodeImage(blob);
   const onProgram=initial&&state.program.id===scene.id&&state.program.layers.some(x=>x.id===l.id&&x.assetId===id);
   if(l.assetId!==id||(!onProgram&&scene.id!==state.active)||resources.has(l.id)||restoration.get(l.id)!==flight){scrubResource(resource);continue;}
   if(scene.id===state.active)assignAsset(l.id,resource);
   if(onProgram)programResources.set(l.id,resource);
   if(state.layer===l.id)renderInspector();
   renderNames();draw();
  }catch{if(lyceumAssetName(id)&&scene.id===state.active)notify('Не удалось открыть встроенную графику Лицея №34.',true);}
  finally{if(restoration.get(l.id)===flight)restoration.delete(l.id);}
 }
}
async function mediaAccess(kind,deviceId='',audioDeviceId=''){
 const media=navigator.mediaDevices;
 if(kind==='screen'&&!media?.getDisplayMedia)throw Error('Этот WebView не умеет захватывать экран. Используйте локальную веб-версию в Chromium.');
 if(kind!=='screen'&&!media?.getUserMedia)throw Error('Камера, карта захвата или микрофон недоступны на этом устройстве.');
 const armKind=kind==='capture'?'camera':kind;
 if(native())await window.__TAURI__.core.invoke('studio_arm_capture',{kind:armKind});
 if(kind==='screen')return media.getDisplayMedia(displayOptions(linuxNativeScreen(native())));
 if(kind==='microphone')return media.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true},video:false});
 const isCapture=kind==='capture', q=outputQuality();
 const videoConstraint={
  ...(deviceId?{deviceId:{exact:deviceId}}:{}),
  width:{ideal:isCapture?q.width:960},height:{ideal:isCapture?q.height:540},
  frameRate:{ideal:isCapture?q.fps:24,max:isCapture?60:30},
 };
 const video=await media.getUserMedia({video:videoConstraint,audio:false});
 if(!audioDeviceId)return video;
 try{
  if(native())await window.__TAURI__.core.invoke('studio_arm_capture',{kind:'microphone'});
  const audio=await media.getUserMedia({video:false,audio:{deviceId:{exact:audioDeviceId},echoCancellation:false,noiseSuppression:false,autoGainControl:false}});
  const tracks=audio.getAudioTracks();
  if(!tracks.length){audio.getTracks().forEach(t=>t.stop());throw Error('Аудиодорожка недоступна.');}
  for(const track of tracks)video.addTrack(track);
  return video;
 }catch(error){video.getTracks().forEach(t=>t.stop());throw Error('Не удалось подключить выбранный звук. Выберите другой вход или «Без звука».');}
}
async function openDevicePicker(l){
 const media=navigator.mediaDevices;
 if(!media?.enumerateDevices){connectStream(l);return;}
 let devices=[];
 try{
  devices=await media.enumerateDevices();
 }catch{}
 const videos=devices.filter(d=>d.kind==='videoinput');
 const audios=devices.filter(d=>d.kind==='audioinput');
 if(!videos.length){
  openDialog(l.type==='capture'?'Карты захвата не найдены':'Камеры не найдены',
   'Подключите USB/HDMI карту захвата или веб-камеру и нажмите «Обновить», либо попробуйте системный выбор по умолчанию.',
   `<div class="modal-actions"><button type="button" class="button secondary" id="refreshDevices" data-layer-id="${esc(l.id)}">Обновить</button><button type="button" class="button primary" id="defaultDevice" data-layer-id="${esc(l.id)}">Открыть по умолчанию</button></div>`);
  return;
 }
 openDialog(l.type==='capture'?'Карта захвата / Xbox':'Выбор камеры',
  'Выберите USB-карту, которую система видит как камеру. Xbox подключается к HDMI-входу карты; её USB-звуковой вход можно выбрать отдельно.',
  `<form id="deviceForm" data-layer-id="${esc(l.id)}">
   <label class="select-field">Видеоустройство<select name="videoId">${videos.map((d,i)=>`<option value="${esc(d.deviceId)}" ${d.deviceId===l.deviceId?'selected':''}>${esc(d.label||`Устройство ${i+1}`)}</option>`).join('')}</select></label>
   ${audios.length?`<label class="select-field">Звук устройства (опционально)<select name="audioId"><option value="">Без звука</option>${audios.map((d,i)=>`<option value="${esc(d.deviceId)}" ${d.deviceId===l.audioDeviceId?'selected':''}>${esc(d.label||`Аудиовход ${i+1}`)}</option>`).join('')}</select></label>`:''}
   <div class="modal-actions"><button type="button" class="button secondary" id="refreshDevices" data-layer-id="${esc(l.id)}">Обновить</button><button type="button" class="button secondary" data-close>Отмена</button><button type="submit" class="button primary">Подключить</button></div>
  </form>`);
}
async function connectStream(l,deviceId,audioDeviceId){
 if(captureBusy)return;
 const screen=l.type==='screen';
 captureBusy=true;let stream=null,element=null,screenSink=false;
 if(screen){screenIssues.delete(l.id);renderInspector();}
 try{
  stream=await mediaAccess(l.type,deviceId??l.deviceId,audioDeviceId??l.audioDeviceId);
  const stillPresent=()=>state.scenes.some(s=>s.layers.some(x=>x.id===l.id));
  if(!stillPresent())return;
  element=document.createElement('video');element.playsInline=true;element.autoplay=true;element.muted=true;
  if(screen){
    element.className='screen-frame-sink';
    element.setAttribute('aria-hidden','true');
    document.body.append(element);
    screenSink=true;
  }
  element.srcObject=stream;
  if(screen)await awaitScreenFrame(element,stream);
  else await element.play();
  if(!stillPresent())return;
  if(deviceId!==undefined)l.deviceId=deviceId;
  if(audioDeviceId!==undefined)l.audioDeviceId=audioDeviceId;
  save();
  assignAsset(l.id,{element,stream,screenSink});stream=null;element=null;
  renderInspector();renderMixer();renderNames();draw();
  notify(l.type==='capture'?'Карта захвата подключена.':l.type==='camera'?'Камера подключена.':linuxNativeScreen(native())?'Экран подключён без системного звука. Примените к программе.':'Экран подключён. Примените к программе.');
 }catch(error){
  if(screen){
   const msg=error?.name==='NotAllowedError'||error?.name==='AbortError'
    ?'Захват не начался: выбор отменён или экран отклонён системой.':readable(error);
   screenIssues.set(l.id,msg);renderInspector();notify(msg,true);
  }else if(error?.name!=='NotAllowedError'&&error?.name!=='AbortError')notify(readable(error),true);
 }finally{
  stream?.getTracks().forEach(t=>t.stop());
  if(element){element.srcObject=null;if(screenSink)element.remove();}
  captureBusy=false;
 }
}
async function connectMic(){
 if(captureBusy)return;
 if(resources.has('microphone')){
  dropAsset('microphone');renderMixer();notify('Микрофон отключён.');return;
 }
 captureBusy=true;let stream;
 try{
  await mixer.unlock();stream=await mediaAccess('microphone');
  assignAsset('microphone',{stream});stream=null;renderMixer();notify('Микрофон подключён.');
 }catch(error){stream?.getTracks().forEach(t=>t.stop());if(error?.name!=='NotAllowedError'&&error?.name!=='AbortError')notify(readable(error),true);}
 finally{captureBusy=false;}
}
function connectAsset(l=activeLayer()){
 if(!l)return;
 if(l.type==='image'){editingAsset=l.id;$('#imageFile').value='';$('#imageFile').click();}
 else if(l.type==='media'){editingAsset=l.id;$('#mediaFile').value='';$('#mediaFile').click();}
 else if(l.type==='capture')openDevicePicker(l);
 else if(l.type==='camera')openDevicePicker(l);
 else if(l.type==='screen')connectStream(l);
}
function attachLayerChat(channel){
 const clean=normalizeChannel(channel);
 if(!clean)return;
 ensureChat(clean,draw);
}
function connectChatLayer(l=activeLayer()){
 if(!l||l.type!=='chat')return;
 if(overlayOwner&&ownerHasChat&&activeScene().lyceum==='live'){
  state.twitchChat=!state.twitchChat;save();draw();
  notify(state.twitchChat?'Чат подключённого Twitch показан.':'Чат скрыт.');return;
 }
 const clean=normalizeChannel(l.channel);
 if(!clean){notify('Укажите имя канала Twitch в поле выше.',true);return;}
 if(getChatState(clean).status!=='idle'){disconnectChat(clean);renderInspector();draw();notify('Чат отключён.');return;}
 l.channel=clean;save();attachLayerChat(clean);renderInspector();draw();
 notify('Пробуем подключить чат #'+clean+'. Доступ зависит от Twitch.');
}
function resizeOutput(){
 const q=QUALITY[state.quality];
 if(program.width!==q.width||program.height!==q.height){program.width=q.width;program.height=q.height;}
 draw();renderNames();renderOutput();
}
function addSceneFrom(preset,name){
 if(state.scenes.length>=30){notify('Можно создать не больше 30 сцен.',true);return;}
 const custom=state.customPresets.find(p=>'custom:'+p.id===preset);
 const cleanName=name?.trim().slice(0,64);
 const scene=custom?clone(custom.scene):newScene(preset,cleanName||undefined);
 if(custom){scene.id=uuid();scene.lyceum=null;scene.name=cleanName||custom.name;scene.layers.forEach(l=>{l.id=uuid();});}
 state.scenes.push(scene);chooseScene(scene.id);notify('Сцена добавлена.');
}
function addLayer(type){
 if(activeScene().layers.length>=30){notify('В сцене может быть не больше 30 источников.',true);return;}
 const layer=newLayer(type);
 const scene=activeScene();
 const overlay=type==='capture'&&scene.lyceum==='live'?scene.layers.findIndex(l=>l.assetId==='lyceum34-live'):-1;
 if(overlay>=0)scene.layers.splice(overlay,0,layer);
 else scene.layers.push(layer);
 state.layer=layer.id;save();renderAll();
 if(type==='screen'||type==='camera'||type==='capture'||type==='image'||type==='media')connectAsset(layer);
 else if(type==='text')$('[data-prop="content"]')?.focus();
 else if(type==='chat')$('[data-prop="channel"]')?.focus();
}
function openDialog(title,note,body){
 if($('#twitchAccountView')&&!body.includes('id="twitchAccountView"'))twitchLogin.dismiss();
 $('#modalInner').innerHTML=`<header class="modal-head"><div><span class="kicker"><i></i> ЛИЦЕЙ 34 СТУДИЯ</span><h2 id="modalHeading">${esc(title)}</h2></div>${iconButton('close','Закрыть','data-close')}</header>${note?`<p class="modal-note">${esc(note)}</p>`:''}${body}`;
 if(!dialog.open)dialog.showModal();
}
function closeDialog(){if(dialog.open)dialog.close();}
function sourceDialog(){
 openDialog('Новый источник','Источники добавляются в предпросмотр. Программа не меняется автоматически.',
  `<div class="choice-list">${Object.entries(TYPES).filter(([id])=>id!=='background').map(([id,t])=>`<button type="button" data-source="${id}" style="--layer-color:${t.color}">${svg(t.icon)} <span>${t.label}</span>${svg('take')}</button>`).join('')}</div>`);
}
function sceneDialog(){
 openDialog('Новая сцена','Выберите основу. Все источники можно поменять после создания.',
  `<form id="sceneForm"><label class="text-field">Своё название (необязательно)<input placeholder="Например, финал турнира" maxlength="64" name="name"></label>
  <div class="preset-list">${PRESETS.map(p=>`<button type="submit" name="preset" value="${p.id}"><span class="scene-thumb thumb-${p.id}"></span><span><strong>${p.name}</strong><small>${p.note}</small></span>${svg('take')}</button>`).join('')}</div>
  ${state.customPresets.length?`<p class="user-presets-label">МОИ ШАБЛОНЫ</p><div class="preset-list custom-list">${state.customPresets.map(p=>`<div class="custom-preset"><button type="submit" name="preset" value="custom:${p.id}"><span class="scene-thumb thumb-${p.scene.preset}"></span><span><strong>${esc(p.name)}</strong><small>Пользовательский шаблон</small></span>${svg('take')}</button>${iconButton('trash','Удалить шаблон: '+p.name,`data-delete-preset="${p.id}"`)}</div>`).join('')}</div>`:''}</form>`);
}

let accountReturn='settings',accountPaneKey='';
const twitchLogin=createTwitchAccount({
 invoke:(name,args)=>window.__TAURI__.core.invoke(name,args),
 changed:twitchAccountChanged,
});
function refreshTwitchAccountPane(s){
 const pane=$('#twitchAccountView');
 if(!pane||!dialog.open)return;
 const key=[s.phase,s.login,s.userCode,s.issue].join('|');
 if(accountPaneKey===key)return;
 accountPaneKey=key;
 const issue=s.issue?'<p class="twitch-issue" role="status">'+esc(s.issue)+'</p>':'';
 let body='';
 if(s.phase==='waiting'&&s.userCode){
  body='<ol class="twitch-steps"><li>Откройте Twitch в обычном браузере.</li><li>Введите код и проверьте аккаунт и разрешение.</li></ol>'+
   '<p class="twitch-pin" aria-label="Код активации"><code>'+esc(s.userCode)+'</code></p>'+
   '<p class="info-note">В Studio не нужно вводить пароль. Если браузер не открылся, адрес: <strong>twitch.tv/activate</strong>.</p>'+
   '<div class="modal-actions"><button type="button" class="button secondary" id="cancelTwitchLogin">Отменить вход</button><button type="button" class="button primary" id="openTwitchBrowser">Открыть Twitch</button></div>';
 }else if(s.phase==='starting'){
  body='<p class="info-note" role="status">Запрашиваем код Twitch…</p><div class="modal-actions"><button type="button" class="button secondary" id="cancelTwitchLogin">Отмена</button></div>';
 }else if(s.phase==='signed'&&s.login){
  body='<p class="twitch-account-name" role="status">Подключён @'+esc(s.login)+'</p>'+
   '<p class="info-note">Вход действует до закрытия Студии или истечения сессии. Эфир не начался. '+(s.canChat?'Чат разрешён. ':'Чат не разрешён. ')+(s.canFollowers?'Оповещения о новых подписчиках разрешены.':'Имена новых подписчиков недоступны.')+'</p>'+
   '<div class="modal-actions"><button type="button" class="button secondary" id="disconnectTwitch">Выйти из Twitch</button><button type="button" class="button primary" id="returnTwitch">Готово</button></div>';
 }else if(s.phase==='unsupported'){
  body='<p class="info-note">В этой настольной сборке защищённый вывод Twitch пока не поддерживается.</p>';
 }else if(s.phase==='unconfigured'){
  body='<p class="info-note">В этой сборке не настроен публичный Twitch Client ID. Для активации нужен ID зарегистрированного приложения типа Public. Секрет приложения не нужен.</p>'+
    '<p class="info-note">Параметр запуска: <code>RASSVET_TWITCH_CLIENT_ID</code>. Пока можно использовать ручной ключ в окне трансляции.</p>'+
    '<div class="modal-actions"><button type="button" class="button primary" id="returnTwitch">Понятно</button></div>';
 }else{
  body='<p class="info-note">Twitch попросит доступ к ключу вашего канала, чтению чата и списку его новых подписчиков. Студия не пишет в чат; ключ не покажет и не сохранит. Если эти функции не нужны, выберите «Только эфир».</p>'+
    '<div class="modal-actions"><button type="button" class="button secondary" data-close>Отмена</button><button type="button" class="button secondary" id="beginTwitchStreamOnly">Только эфир</button><button type="button" class="button primary" id="beginTwitchLogin">Получить код</button></div>';
 }
 pane.innerHTML=issue+body;
}
function showTwitchAccount(returnTo='settings'){
 if(!native())return;
 accountReturn=returnTo;accountPaneKey='';
 openDialog('Вход в Twitch','Авторизация открывается на официальном сайте Twitch. Вход сам по себе не запускает эфир.',
  '<section id="twitchAccountView" aria-label="Аккаунт Twitch"></section>');
 refreshTwitchAccountPane(twitchLogin.state());
 void twitchLogin.present();
}
function returnFromTwitch(){
 const target=accountReturn;
 if(target==='settings'){settingsDialog();return;}
 void showLive(target==='inspector');
}
function twitchStartFields(inspector,manual) {
 const auth=twitchLogin.state();
 const ready=!!auth.login&&!manual&&auth.phase==='signed';
 const authText=ready
  ? '<p class="twitch-account-name">Канал: @'+esc(auth.login)+'</p><p class="info-note">Студия запросит ключ в Twitch при подтверждении. Ключ не появится в этом окне.</p>'
  : '<label class="text-field">Ключ трансляции Twitch<input type="password" name="key" autocomplete="off" spellcheck="false" autocapitalize="off" maxlength="180" required placeholder="Вставьте ключ из панели Twitch"></label>';
 return {ready,login:ready?auth.login:'',authText,
  choice:ready?'<button type="button" class="link-button" id="useManualTwitch">Ввести ключ вручную</button>'
   :'<button type="button" class="link-button" id="showTwitchAccount">Войти через Twitch</button>'};
}


function settingsDialog(){
 const q=QUALITY[state.quality];
 const status=controller.status();
 openDialog('Настройки студии','Ключ Twitch не сохраняется. Захват камеры и экрана запускается только по вашему нажатию.',`
  <label class="select-field settings-field">Качество выходного видео <select id="qualitySelect" ${status.phase!=='idle'?'disabled':''}>${Object.entries(QUALITY).map(([k,v])=>`<option value="${k}" ${v===q?'selected':''}>${v.label}</option>`).join('')}</select></label>
  <label class="text-field">Битрейт видео (кбит/с)<input type="number" id="outputBitrate" min="${BITRATE.min}" max="${BITRATE.max}" step="1" value="${outputQuality().videoBitrateKbps}" ${status.phase!=='idle'?'disabled':''}></label>
  <button type="button" class="link-button" id="resetBitrate" ${status.phase!=='idle'?'disabled':''}>Битрейт по профилю</button>
  <p class="info-note">Школьный профиль: 1080p · 60 кадр/с и 6000 кбит/с. При пропусках кадров выберите более лёгкий профиль; фактический сигнал карты зависит от устройства. Настольный поток использует интервал ключевых кадров 2 с и AAC 128 кбит/с при наличии звука.</p>
  <div class="school-settings"><button type="button" id="loadLyceumSettings" class="button secondary" ${status.phase!=='idle'?'disabled':''}>Открыть сцены Лицея №34</button><button type="button" id="toggleSchoolTheme" class="button secondary">${state.schoolMode?'Монохромный интерфейс':'Цвета Лицея №34'}</button></div>
  ${native()?'<button type="button" id="twitchAccount" class="button secondary full-width">'+(twitchLogin.state().login?'Twitch · @'+esc(twitchLogin.state().login):'Войти через Twitch')+'</button>':''}
  ${native()?'<label class="checkbox-field"><input type="checkbox" id="twitchShowChat" '+(state.twitchChat?'checked':'')+'> Показывать чат подключённого Twitch в игровой сцене</label><label class="text-field">Громкость оповещений в эфире (%) <input id="twitchCueVolume" type="number" min="0" max="35" step="1" value="'+state.twitchCue+'"></label><p class="info-note">0 — без звука. Напоминание просто появляется в эфире; сообщений в чат нет.</p>':''}
  <button type="button" id="importObs" class="button secondary full-width">${svg('download')} Импорт сцен OBS (.json)</button>
  <p class="info-note">${native()?(status.backend?.ffmpegAvailable?'FFmpeg доступен. Тест кодировщика работает без сети.':'Если FFmpeg не установлен, потребуется установить его для настольной записи и Twitch.'):'Браузер может записывать локальные файлы. Тест кодировщика и Twitch доступны в настольной студии.'}</p>`);
}
async function showLive(inspector=false,manual=false){
 if(!native()){
  openDialog('Twitch в настольной студии','Веб-версия не отправляет видео в сеть. Используйте настольное приложение с FFmpeg, чтобы начать поток.',
   '<button type="button" class="button primary full-width" data-close>Понятно</button>');return;
 }
 const options=twitchStartFields(inspector,manual);
 function render(fields){openDialog(inspector?'Тест Twitch без эфира':'Подключить Twitch',
 inspector?'Отправится только тестовая заставка. Камера, экран и микрофон не используются. Тест остановится через минуту.':'Студия отправит программу и звук микшера на Twitch. Это может начать публичную трансляцию.',`
  <form id="liveForm" data-mode="${inspector?'inspector':'twitch'}" data-login="${esc(fields.login)}"><p class="info-note">Выход: ${esc(qualitySummary())}.</p>${fields.authText}
   ${fields.choice}
   <label class="checkbox-field"><input name="confirm" type="checkbox" required> ${inspector?'Запустить непубличный тест Twitch Inspector':'Я хочу начать публичную передачу в Twitch сейчас'}.</label>
   <div class="modal-actions"><button type="button" class="button secondary" data-close>Отмена</button>
    <button type="submit" class="button primary">${svg('twitch')} ${inspector?'Начать тест':'Начать отправку'}</button></div></form>`);}
 render(options);
 const original=$('#liveForm');
 await twitchLogin.refresh();
 const update=twitchStartFields(inspector,manual);
 if(dialog.open&&original===$('#liveForm')&&update.login!==options.login&&
    !original.elements.key?.value&&!original.elements.confirm?.checked)render(update);
}
let inspectorTimer=0, inspectorFrames=0, outputIntentBusy=false;
function privateTestPattern(q){
 const canvas=document.createElement('canvas');
 canvas.width=q.width;canvas.height=q.height;
 const g=canvas.getContext('2d',{alpha:false});
 const since=performance.now(),w=q.width,h=q.height;
 function render(){
  const time=(performance.now()-since)/1000;
  g.fillStyle='#161616';g.fillRect(0,0,w,h);
  g.strokeStyle='#666666';g.lineWidth=2;
  for(let i=1;i<12;i++){
   const x=w*i/12,y=h*i/12;
   g.beginPath();g.moveTo(x,0);g.lineTo(x,h);g.moveTo(0,y);g.lineTo(w,y);g.stroke();
  }
  g.fillStyle='#f0f0f0';g.fillRect(0,(time*120)%h,w,12);
  g.fillStyle='#000000';g.fillRect(w*.08,h*.35,w*.84,h*.3);
  g.fillStyle='#ffffff';g.font=`700 ${Math.round(w*.055)}px sans-serif`;
  g.fillText('ЛИЦЕЙ 34 СТУДИЯ · ТЕСТ TWITCH',w*.11,h*.49,w*.78);
  g.font=`500 ${Math.round(w*.027)}px monospace`;
  g.fillText(`${w}×${h}  /  ${q.fps} FPS  /  ${Math.floor(time)}s`,w*.11,h*.58);
 }
 render();inspectorFrames=setInterval(render,1000/q.fps);
 return canvas;
}
function clearPrivateTest(){clearInterval(inspectorFrames);clearTimeout(inspectorTimer);inspectorFrames=0;inspectorTimer=0;}
async function startOutput(target,key,accountLogin){
 if(controller.status().phase!=='idle'||outputIntentBusy)return;
 if(target!=='inspector'&&!programReady()){notify('Подождите, пока загрузится графика в программе.',true);return;}
 outputIntentBusy=true;
 try{
  const quality=outputQuality();
  resizeOutput();
  if(target==='twitch'&&accountLogin)await mixer.prepareTwitchCues().catch(()=>{});
  if(target!=='inspector'&&mixer.tracks().length)await mixer.unlock().catch(()=>{});
  const canvas=target==='inspector'?privateTestPattern(quality):program;
  const audio=target==='inspector'?{tracks:()=>[]}:mixer;
  await controller.start({target,canvas,audio,quality,key,accountLogin});
  if(target==='inspector'){
   inspectorTimer=setTimeout(()=>maybeStop('inspector'),60_000);
   notify('Отправляем тестовую заставку. Проверьте сессию в Twitch Inspector.');
  }else notify(target==='twitch'?'Отправляем поток. Статус эфира проверьте в Twitch.':target==='record'?'Запись программы началась.':'Тест запущен. Интернет и Twitch не используются.');
 }catch(error){if(target==='inspector')clearPrivateTest();notify(readable(error),true);}
 finally{outputIntentBusy=false;if(controller.status().phase==='idle')mixer.finishTwitchCues();}
}
async function maybeStop(target){
 const s=controller.status();
 if(s.phase==='running'&&s.mode===target){
   const result=await controller.stop();
   if(target==='inspector')clearPrivateTest();
   if(result?.warning)notify(result.warning,true);
   else notify(result?.path?'Сохранено: '+result.path:target==='twitch'?'Отправка остановлена.':target==='inspector'?'Отправка теста завершена. Итог проверьте в Twitch Inspector.':'Тест завершён без ошибок.');
   return;
 }
 if(s.phase!=='idle'||outputIntentBusy)return;
 if(target==='twitch'||target==='inspector')showLive(target==='inspector');
 else if(target==='test'&&!native())notify('Тест кодировщика доступен в настольной студии.',true);
 else startOutput(target);
}

app.addEventListener('click',e=>{
 const button=e.target.closest('button');
 if(!button||button.disabled)return;
 const ds=button.dataset;
 if(ds.scene){chooseScene(ds.scene);$('[data-scene="'+ds.scene+'"]')?.focus();return;}
 if(ds.layer){state.layer=ds.layer;renderSelection();$('[data-layer="'+ds.layer+'"]')?.focus();return;}
 if(ds.layerToggle){
  const [field,id]=ds.layerToggle.split(':');const l=activeScene().layers.find(x=>x.id===id);
  if(l&&(field==='visible'||field==='locked')){
   l[field]=!l[field];save();renderSelection();renderNames();
   $('[data-layer-toggle="'+ds.layerToggle+'"]')?.focus();
  }
  return;
 }
 if(ds.mute){state.muted[ds.mute]=!state.muted[ds.mute];syncMixer();save();renderMixer();$('[data-mute="'+ds.mute+'"]')?.focus();return;}
 if(ds.source){closeDialog();addLayer(ds.source);return;}
 if(ds.deletePreset){state.customPresets=state.customPresets.filter(p=>p.id!==ds.deletePreset);save();sceneDialog();notify('Шаблон удалён. Существующие сцены не затронуты.');return;}
 if(ds.close!==undefined){closeDialog();return;}
 switch(button.id){
  case 'addScene':sceneDialog();break;
  case 'renameScene':
   openDialog('Переименовать сцену',null,`<form id="renameForm"><label class="text-field">Название <input name="name" maxlength="64" required value="${esc(activeScene().name)}"></label><button class="button primary full-width" type="submit">Сохранить</button></form>`);
   break;
  case 'savePreset':
   if(state.customPresets.length>=15){notify('Можно хранить до 15 шаблонов. Удалите один в списке «Новая сцена».',true);break;}
   openDialog('Сохранить как шаблон','Сохраняются слои, порядок, текст, цвета, размеры и сохранённые изображения. Камеру и экран нужно подключать заново.',
    `<form id="presetForm"><label class="text-field">Название шаблона<input name="name" maxlength="64" required value="${esc(activeScene().name)}"></label><button class="button primary full-width" type="submit">Сохранить шаблон</button></form>`);
   break;
  case 'duplicateScene':{
   if(state.scenes.length>=30)return;
   const source=activeScene(),dup=clone(source);dup.id=uuid();dup.lyceum=null;dup.name=(dup.name+' (копия)').slice(0,64);
   dup.layers.forEach(l=>{l.id=uuid();});
   state.scenes.push(dup);chooseScene(dup.id);notify('Дубликат добавлен. Камеру и экран можно подключить отдельно.');break;
  }
  case 'deleteScene':
   openDialog('Удалить сцену?',`«${activeScene().name}» будет удалена из проекта. Если она сейчас на выходе, примените другую сцену.`,
    `<div class="modal-actions"><button type="button" class="button secondary" data-close>Отмена</button><button type="button" id="confirmSceneDelete" class="button danger">Удалить сцену</button></div>`);
   break;
  case 'confirmSceneDelete':
   if(state.scenes.length>1){state.scenes=state.scenes.filter(s=>s.id!==state.active);closeDialog();chooseScene(state.scenes[0].id);collectAssets();notify('Сцена удалена.');}break;
  case 'addLayer':sourceDialog();break;
  case 'layerUp':
  case 'layerDown':{
   const layers=activeScene().layers,i=layers.findIndex(l=>l.id===state.layer),j=i+(button.id==='layerUp'?1:-1);
   if(i>=0&&j>=0&&j<layers.length){[layers[i],layers[j]]=[layers[j],layers[i]];save();renderSelection();renderNames();}
   break;
  }
  case 'removeLayer':{
   const s=activeScene();s.layers=s.layers.filter(l=>l.id!==state.layer);setLayer();
   save();collectAssets();renderAll();break;
  }
  case 'connectAsset':connectAsset();break;
  case 'connectChat':connectChatLayer();break;
  case 'timerToggle':{
   const l=activeLayer();if(!l||l.type!=='timer')break;
   if(l.timerRunning){
    l.timerMinutes=Math.max(1,Math.ceil(Math.max(0,(l.timerEnd||0)-Date.now())/60000));
    l.timerRunning=false;
   }else{
    l.timerEnd=Date.now()+(l.timerMinutes||5)*60000;
    l.timerRunning=true;
   }
   save();renderInspector();draw();break;
  }
  case 'timerReset':{
   const l=activeLayer();if(!l||l.type!=='timer')break;
   l.timerRunning=false;l.timerEnd=0;save();renderInspector();draw();break;
  }
  case 'refreshDevices':{
   const l=activeScene().layers.find(x=>x.id===button.dataset.layerId);
   if(l)openDevicePicker(l);break;
  }
  case 'defaultDevice':{
   const l=activeScene().layers.find(x=>x.id===button.dataset.layerId);
   closeDialog();if(l)connectStream(l,'','');break;
  }
  case 'disconnectAsset':{
   const id=state.layer;
   const layer=activeLayer();if(layer?.type==='image'){layer.assetId='';save();}
   dropAsset(id,true);syncMixer();renderInspector();renderMixer();renderNames();draw();notify('Источник отключён.');break;
  }
  case 'connectMic':connectMic();break;
  case 'take':take();break;
  case 'settings':settingsDialog();break;
  case 'twitchAccount':showTwitchAccount();break;
  case 'showTwitchAccount':showTwitchAccount($('#liveForm')?.dataset.mode||'twitch');break;
  case 'useManualTwitch':void showLive($('#liveForm')?.dataset.mode==='inspector',true);break;
  case 'beginTwitchLogin':void twitchLogin.begin(true).then(()=>$('#openTwitchBrowser')?.focus());break;
  case 'beginTwitchStreamOnly':void twitchLogin.begin(false).then(()=>$('#openTwitchBrowser')?.focus());break;
  case 'openTwitchBrowser':void twitchLogin.open().catch(e=>notify(readable(e),true));break;
  case 'cancelTwitchLogin':void twitchLogin.cancel(false);break;
  case 'disconnectTwitch':void twitchLogin.cancel(true);break;
  case 'returnTwitch':returnFromTwitch();break;
  case 'loadLyceum':
  case 'loadLyceumSettings':loadSchoolScenes();break;
  case 'resetBitrate':if(controller.status().phase==='idle'){state.videoBitrate=null;save();renderOutput();settingsDialog();}break;
  case 'toggleSchoolTheme':state.schoolMode=!state.schoolMode;setSchoolTheme();save();renderOutput();settingsDialog();break;
  case 'importObs':$('#obsFile').value='';$('#obsFile').click();break;
  case 'record':maybeStop('record');break;
  case 'localTest':maybeStop('test');break;
  case 'live':maybeStop('twitch');break;
  case 'inspectorTest':maybeStop('inspector');break;
 }
});
function updateField(input,commit){
 const l=activeLayer();
 if(!l)return;
 const k=input.dataset.prop;
 if(k==='name'){
  l.name=input.value.trim().slice(0,64)||TYPES[l.type].label;
  if(commit){input.value=l.name;renderLayers();}
 }else if(k==='content')l.content=input.value.slice(0,350);
 else if(k==='channel'){
  l.channel=input.value.slice(0,40);
  if(commit){l.channel=normalizeChannel(l.channel);input.value=l.channel;}
 }
 else if(k==='timerMode')l.timerMode=input.value==='clock'?'clock':'countdown';
 else if(k==='loop'){
  l.loop=input.checked;
  const r=resources.get(l.id);if(r?.element?.tagName==='VIDEO')r.element.loop=l.loop;
 }
 else if(k==='fit')l.fit=input.value==='contain'?'contain':'cover';
 else if(k==='color'&&/^#[a-f0-9]{6}$/i.test(input.value))l.color=input.value;
 else if(['x','y','w','h','size','opacity','bgOpacity','timerMinutes'].includes(k)){
  if(input.value===''||!Number.isFinite(input.valueAsNumber))return;
  l[k]=clamp(Math.round(input.valueAsNumber),+input.min,+input.max);
  if(commit)input.value=l[k];
  if(k==='opacity'){
   $('#opacityValue').textContent=l.opacity+'%';
   input.style.setProperty('--value',l.opacity+'%');
  }
 }
 if(commit)save();
 renderNames();draw();
}
app.addEventListener('input',e=>{
 const input=e.target;
 if(input.dataset.prop)updateField(input,false);
 if(input.dataset.volume){
  const kind=input.dataset.volume,n=clamp(input.valueAsNumber,0,100);
  state.volume[kind]=n;input.style.setProperty('--value',n+'%');
  $('#volume-'+kind).textContent=n+'%';syncMixer();save();
 }
});
app.addEventListener('change',async e=>{
 const input=e.target;
 if(input.dataset.prop)updateField(input,true);
 if(input.id==='twitchShowChat'){state.twitchChat=input.checked;save();draw();}
 if(input.id==='twitchCueVolume'){
  state.twitchCue=Number.isFinite(input.valueAsNumber)?clamp(Math.round(input.valueAsNumber),0,35):state.twitchCue;
  input.value=state.twitchCue;save();
 }
 if(input.id==='qualitySelect'&&controller.status().phase==='idle'&&Object.hasOwn(QUALITY,input.value)){
  state.quality=input.value;save();resizeOutput();notify('Качество: '+QUALITY[state.quality].label+'.');
  if($('#outputBitrate'))$('#outputBitrate').value=outputQuality().videoBitrateKbps;
 }
 if(input.id==='outputBitrate'&&controller.status().phase==='idle'){
  const n=input.valueAsNumber;
  if(!Number.isFinite(n)||n<BITRATE.min||n>BITRATE.max){
   input.value=outputQuality().videoBitrateKbps;notify('Битрейт должен быть от 400 до 8000 кбит/с.',true);
  }else{
   state.videoBitrate=Math.round(n);input.value=state.videoBitrate;save();renderOutput();
  }
 }
 if(input.id==='imageFile'){
  const file=input.files?.[0],id=editingAsset;editingAsset=null;input.value='';
  if(!file||!id)return;
  if(!/^image\/(?:png|jpeg|webp|gif|avif)$/i.test(file.type)||file.size>40*1024*1024){
   notify('Выберите PNG, JPEG, WebP, GIF или AVIF до 40 МБ.',true);return;
  }
  let resource;
  const flight=Symbol();restoration.set(id,flight);
  try{
   resource=await decodeImage(file);
   const layer=state.scenes.flatMap(s=>s.layers).find(l=>l.id===id);
   if(!layer)throw Error('Источник уже удалён.');
   let assetId='';
   try{assetId=await saveImage(file);}catch{/* usable in the active session even when storage is full */}
   if(restoration.get(id)!==flight){scrubResource(resource);return;}
   layer.assetId=assetId;save();assignAsset(id,resource);resource=null;
   renderInspector();renderNames();draw();
   notify(assetId?'Изображение добавлено. Файл сохранён локально.':'Изображение открыто только в этой сессии: локальное хранилище недоступно или заполнено.',!assetId);
  }catch(error){scrubResource(resource);notify(readable(error)||'Не удалось открыть изображение.',true);}
  finally{if(restoration.get(id)===flight)restoration.delete(id);}
 }
 if(input.id==='mediaFile'){
  const file=input.files?.[0],id=editingAsset;editingAsset=null;input.value='';
  if(!file||!id)return;
  if(!/^video\/(?:mp4|webm|quicktime|x-matroska)$/i.test(file.type)&&!/\.(mp4|webm|mov|mkv)$/i.test(file.name)){
   notify('Выберите видеофайл MP4, WebM, MOV или MKV.',true);return;
  }
  const layer=state.scenes.flatMap(s=>s.layers).find(l=>l.id===id);
  if(!layer)return;
  const url=URL.createObjectURL(file);
  const element=document.createElement('video');
  element.src=url;element.playsInline=true;element.loop=layer.loop!==false;element.crossOrigin='anonymous';
  try{
   await element.play();
   let stream=null;
   try{stream=element.captureStream?.()||element.mozCaptureStream?.()||null;}catch{}
   assignAsset(id,{element,url,stream});
   renderInspector();renderMixer();renderNames();draw();
   notify('Видеофайл подключён: '+file.name);
  }catch(error){
   URL.revokeObjectURL(url);notify(readable(error)||'Не удалось воспроизвести видеофайл.',true);
  }
 }
 if(input.id==='obsFile'){
  const file=input.files?.[0];input.value='';if(!file)return;
  try{
   if(file.size>3*1024*1024)throw Error('Файл сцен OBS должен быть не больше 3 МБ.');
   const limit=30-state.scenes.length;
   if(!limit)throw Error('В проекте уже есть 30 сцен.');
   const data=JSON.parse(await file.text());
   const {importObsCollection}=await import('./obs-import.js');
   const {scenes,warnings}=importObsCollection(data,{limit});
   if(!scenes.length)throw Error(warnings[0]||'В этом файле нет поддерживаемых сцен.');
   state.scenes.push(...scenes);chooseScene(scenes[0].id);
   if(warnings.length)openDialog('Сцены OBS добавлены',`Импортировано: ${scenes.length}. Программа не изменилась.`,
    `<ul class="import-notes">${warnings.slice(0,14).map(w=>`<li>${esc(w)}</li>`).join('')}</ul><button class="button primary full-width" data-close>Понятно</button>`);
   else {closeDialog();notify('Сцен OBS добавлено: '+scenes.length+'.');}
  }catch(error){notify(readable(error),true);}
 }
});
app.addEventListener('submit',e=>{
 const f=e.target;e.preventDefault();
 if(f.id==='sceneForm'){const name=f.elements.name.value,preset=e.submitter?.value||'blank';closeDialog();addSceneFrom(preset,name);}
 if(f.id==='presetForm'){
  const name=f.elements.name.value.trim().slice(0,64);
  if(!name||state.customPresets.length>=15)return;
  state.customPresets.push({id:uuid(),name,scene:clone(activeScene())});save();closeDialog();notify('Шаблон «'+name+'» сохранён.');
 }
 if(f.id==='renameForm'){
  const name=f.elements.name.value.trim().slice(0,64);if(!name)return;
  activeScene().name=name;closeDialog();save();renderAll();notify('Сцена переименована.');
 }
 if(f.id==='deviceForm'){
  const l=activeScene().layers.find(x=>x.id===f.dataset.layerId);
  const videoId=f.elements.videoId?.value||'';
  const audioId=f.elements.audioId?.value||'';
  closeDialog();if(l)connectStream(l,videoId,audioId);
 }
 if(f.id==='liveForm'){
  if(!native()||!f.elements.confirm.checked)return;
  const login=f.dataset.login||'';
  const key=f.elements.key?.value.trim()||'';
  if(!login&&!key)return;
  const target=f.dataset.mode==='inspector'?'inspector':'twitch';
  if(f.elements.key)f.elements.key.value='';
  closeDialog();void startOutput(target,key,login);
 }
});
dialog.addEventListener('click',e=>{if(e.target===dialog)closeDialog();});
dialog.addEventListener('close',()=>{if(!dialog.open){if($('#twitchAccountView'))twitchLogin.dismiss();$('#modalInner').replaceChildren();}});

function canvasPoint(e){
 const r=preview.getBoundingClientRect();
 return {x:(e.clientX-r.left)*W/r.width,y:(e.clientY-r.top)*H/r.height};
}
preview.addEventListener('pointerdown',e=>{
 if(e.button!==0)return;
 const q=canvasPoint(e);
 const layer=[...activeScene().layers].reverse().find(l=>l.visible&&l.opacity>0&&q.x>=l.x&&q.x<=l.x+l.w&&q.y>=l.y&&q.y<=l.y+l.h);
 if(!layer)return;
 state.layer=layer.id;renderSelection();preview.focus({preventScroll:true});
 if(layer.locked)return;
 drag={id:e.pointerId,layer,x:q.x,y:q.y,ox:layer.x,oy:layer.y};
 preview.setPointerCapture(e.pointerId);
});
preview.addEventListener('pointermove',e=>{
 if(!drag||drag.id!==e.pointerId)return;
 const point=canvasPoint(e),l=drag.layer;
 l.x=clamp(Math.round(drag.ox+point.x-drag.x),-W,W);
 l.y=clamp(Math.round(drag.oy+point.y-drag.y),-H,H);
 for(const name of ['x','y'])$('[data-prop="'+name+'"]').value=l[name];
 draw();renderNames();
});
const endDrag=e=>{if(drag?.id===e.pointerId){drag=null;save();}};
preview.addEventListener('pointerup',endDrag);
preview.addEventListener('pointercancel',endDrag);
preview.addEventListener('lostpointercapture',endDrag);
preview.addEventListener('keydown',e=>{
 if(!/^Arrow(Left|Right|Up|Down)$/.test(e.key))return;
 const l=activeLayer();
 if(!l||l.locked)return;
 const d=e.shiftKey?10:1;
 if(e.key==='ArrowLeft')l.x=clamp(l.x-d,-W,W);
 if(e.key==='ArrowRight')l.x=clamp(l.x+d,-W,W);
 if(e.key==='ArrowUp')l.y=clamp(l.y-d,-H,H);
 if(e.key==='ArrowDown')l.y=clamp(l.y+d,-H,H);
 e.preventDefault();renderInspector();renderNames();draw();save();
});
document.addEventListener('keydown',e=>{
 if((e.ctrlKey||e.metaKey)&&e.key==='Enter'&&!dialog.open){e.preventDefault();take();}
});
window.addEventListener('pagehide',()=>{
 clearPrivateTest();
 closeAllChats();
 save();
 for(const r of new Set([...resources.values(),...programResources.values()]))scrubResource(r);
 mixer.close();
});
resizeOutput();renderAll();controller.refresh();
restoreSceneImages(activeScene(),true);
if(state.program.id!==state.active)restoreSceneImages(state.scenes.find(s=>s.id===state.program.id),true);
if(!loaded)save();
tick();

if(native())void twitchLogin.refresh();
