import {playTwitchCue} from './twitch-alert-sound.js';
const command=()=>globalThis.__TAURI__?.core?.invoke;
export const native=()=>typeof command()==='function';
const call=(name,arg)=>command()(name,arg);
const LIMIT=240*1024*1024;
const MAX_PENDING=12*1024*1024;
const videoTypes=['video/webm;codecs=vp8,opus','video/webm;codecs=vp8',
  'video/webm','video/mp4;codecs=avc1.42E01E,mp4a.40.2','video/mp4'];
export function readable(error){
 const s=typeof error==='string'?error:error?.message;
 return (s||'Операция недоступна на этом устройстве.').slice(0,400);
}
export function audioMixer(state){
 let ctx,destination,twitchCueArmed=false;
 const channels=new Map();
 function get(){
  if(!ctx){
   const AC=globalThis.AudioContext||globalThis.webkitAudioContext;
   if(!AC)throw Error('Этот браузер не поддерживает микшер Web Audio.');
   ctx=new AC();destination=ctx.createMediaStreamDestination();
  }
  if(ctx.state==='suspended')ctx.resume().catch(()=>{});
  return ctx;
 }
 function gain(c){return state.muted[c.kind]||!c.open?0:state.volume[c.kind]/100;}
 return {
  unlock(){return get().resume();},
  attach(id,stream,kind){
   if(!stream.getAudioTracks().length)return;
   const a=get();
   this.remove(id);
   const from=a.createMediaStreamSource(stream),level=a.createGain(), meter=a.createAnalyser();
   meter.fftSize=256;meter.smoothingTimeConstant=.65;
   from.connect(level);level.connect(meter);meter.connect(destination);
   const c={kind,from,level,meter,buffer:new Float32Array(meter.fftSize),open:kind==='mic'};
   channels.set(id,c);level.gain.value=gain(c);
  },
  remove(id){
   const c=channels.get(id);
   if(!c)return;
   c.from.disconnect();c.level.disconnect();c.meter.disconnect();channels.delete(id);
  },
  update(program){
   const screen=new Set(program?.layers.filter(l=>['screen','capture','camera'].includes(l.type)&&l.visible&&l.opacity>0).map(l=>l.id));
   for(const [id,c] of channels){
    c.open=c.kind==='mic'||screen.has(id);
    c.level.gain.setTargetAtTime(gain(c),ctx.currentTime,.018);
   }
  },
  level(kind){
   let n=0;
   for(const c of channels.values()){
    if(c.kind!==kind||!gain(c)||ctx.state!=='running')continue;
    c.meter.getFloatTimeDomainData(c.buffer);
    let sum=0;for(const sample of c.buffer)sum+=sample*sample;
    const db=20*Math.log10(Math.max(.00001,Math.sqrt(sum/c.buffer.length)));
    n=Math.max(n,Math.min(1,Math.max(0,(db+65)/65)));
   }
   return n;
  },
  async prepareTwitchCues(){await get().resume();twitchCueArmed=true;},
  finishTwitchCues(){twitchCueArmed=false;},
  twitchCue(kind,volume){return twitchCueArmed&&playTwitchCue(ctx,destination,kind,volume);},
  tracks(){return channels.size||twitchCueArmed?destination?.stream.getAudioTracks()||[]:[];},
  close(){for(const id of [...channels.keys()])this.remove(id);ctx?.close().catch(()=>{});}
 };
}
export function outputs(onChange){
 let phase='idle',mode=null,started=0,session=null,backend=null,detail='',path=null;
 function update(values={}){
  ({phase=phase,mode=mode,started=started,backend=backend,detail=detail,path=path}=values);
  onChange(thisApi.status());
 }
 async function refresh(){
  if(native()){
   try{backend=await call('studio_status');}catch{backend=null;}
   update({backend});
  }
 }
 function saveLocal(parts,mime){
  const n=parts.reduce((s,p)=>s+p.size,0);
  if(!n)throw Error('Запись не содержит кадров.');
  const url=URL.createObjectURL(new Blob(parts,{type:mime}));
  const a=document.createElement('a');
  a.href=url;
  a.download=`Rassvet-Studio-${new Date().toISOString().replaceAll(':','-').slice(0,19)}.${mime.includes('mp4')?'mp4':'webm'}`;
  a.click();setTimeout(()=>URL.revokeObjectURL(url),30_000);
  return a.download;
 }
 function clear(s){
  for(const t of s?.video??[])t.stop();
 }
 async function start({target,canvas,audio,quality,key,accountLogin}){
  if(phase!=='idle')return;
  if((target==='twitch'||target==='test'||target==='inspector')&&!native())throw Error('Для этой операции откройте настольное приложение «Лицей 34 Студия».');
  if(!canvas.captureStream||typeof globalThis.MediaRecorder!=='function')
   throw Error('В этом WebView запись холста недоступна. Откройте веб-версию на localhost в Chromium.');
  update({phase:'starting',mode:target,path:null,detail:''});
  let s,launched=false;
  try{
   const video=canvas.captureStream(quality.fps).getVideoTracks();
   if(!video.length)throw Error('Не удалось получить видеодорожку сцены.');
   const audioTracks=audio.tracks();
   const stream=new MediaStream([...video,...audioTracks]);
   s={target,video,recorder:null,then:Promise.resolve(),parts:[],bytes:0,pending:0,error:null,finish:null};
   const options=audioTracks.length?videoTypes:['video/webm;codecs=vp8','video/webm','video/mp4'];
   const mime=options.find(t=>MediaRecorder.isTypeSupported(t));
   const recorder=new MediaRecorder(stream,{
    ...(mime?{mimeType:mime}:{}),videoBitsPerSecond:quality.videoBitrateKbps*1000,audioBitsPerSecond:128000,
   });
   s.recorder=recorder;s.mime=recorder.mimeType||mime||'video/webm';
   s.done=new Promise(resolve=>{recorder.addEventListener('stop',resolve,{once:true});});
   recorder.addEventListener('error',e=>{
    s.error=readable(e.error||'MediaRecorder прервал запись.');
    if(session===s&&phase==='running')queueMicrotask(()=>thisApi.stop());
   });
   recorder.addEventListener('dataavailable',e=>{
    const blob=e.data;
    if(!blob.size)return;
    if(!native()){
      s.bytes+=blob.size;
      if(s.bytes<=LIMIT)s.parts.push(blob);
      else{
       s.error='Достигнут лимит браузерной записи. Сохранена запись до лимита.';
       if(session===s&&phase==='running')queueMicrotask(()=>thisApi.stop());
      }
      return;
    }
    s.pending+=blob.size;
    if(s.pending>MAX_PENDING){
     s.error='Кодировщик не успевает принимать кадры; остановили вывод.';
     if(session===s&&phase==='running')queueMicrotask(()=>thisApi.stop());
    }
    s.then=s.then.then(async()=>{
     try{
      if(!s.pushFailed){
       const bytes=new Uint8Array(await blob.arrayBuffer());
       const size=512*1024;
       for(let at=0;at<bytes.length;at+=size)await call('studio_push',bytes.subarray(at,at+size));
      }
     }catch(error){
      s.pushFailed=true;s.error=readable(error);
      if(session===s&&phase==='running')queueMicrotask(()=>thisApi.stop());
     }finally{s.pending-=blob.size;}
    });
   });
   if(native()){
    const request={mode:target,width:quality.width,height:quality.height,fps:quality.fps,mimeType:s.mime,
     videoBitrateKbps:quality.videoBitrateKbps};
    const streaming=target==='twitch'||target==='inspector';
    if(streaming&&accountLogin){
     backend=await call('studio_start_authenticated',{request,confirmed:true,expectedLogin:accountLogin});
    }else{
     if(streaming)request.streamKey=key;
     backend=await call('studio_start',{request});
    }
    launched=true;
    if(backend?.phase==='failed')throw Error(backend.message||'Кодировщик не запустился.');
   }
   session=s;recorder.start(750);
   update({phase:'running',started:Date.now(),path:backend?.outputPath||null,detail:''});
  }catch(error){
   if(launched)await call('studio_stop').catch(()=>{});
   clear(s);session=null;
   update({phase:'idle',mode:null,started:0,detail:readable(error)});
   throw error;
  }
 }
 async function stop(){
  const s=session;
  if(!s)return null;
  if(s.finish)return s.finish;
  update({phase:'stopping'});
  s.finish=(async()=>{
   let localPath=null,warning=null;
   try{
    if(s.recorder.state!=='inactive')s.recorder.stop();
    await Promise.race([s.done,new Promise(resolve=>setTimeout(resolve,3000))]);
    await s.then;
    if(native()){
     const report=await call('studio_stop');backend=report;localPath=report?.outputPath||path;
     if(report?.phase==='failed')throw Error(report.message||'Ошибка завершения кодировщика.');
    }else if(s.target==='record')localPath=saveLocal(s.parts,s.mime);
    warning=s.error;
    return {path:localPath,warning,mode:s.target};
   }catch(error){
    warning=readable(error);
    return {path:localPath,warning,mode:s.target};
   }finally{
    clear(s);session=null;
    update({phase:'idle',mode:null,started:0,path:localPath,detail:warning||''});
   }
  })();
  return s.finish;
 }
 const thisApi={start,stop,refresh,status:()=>({phase,mode,started,path,backend,detail})};
 return thisApi;
}
