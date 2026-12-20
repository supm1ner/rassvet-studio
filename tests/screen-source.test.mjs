import {test} from 'node:test';
import assert from 'node:assert/strict';
import {linuxNativeScreen,displayOptions,awaitScreenFrame} from '../src/screen-source.js';
import {paint} from '../src/painter.js';
test('KDE/WebKit requests video-only while browser and Windows retain screen audio',()=>{
 assert.equal(displayOptions(linuxNativeScreen(true,'Linux x86_64')).audio,false);
 assert.equal(displayOptions(linuxNativeScreen(false,'Linux x86_64')).audio,true);
 assert.equal(displayOptions(linuxNativeScreen(true,'Windows NT')).audio,true);
});
test('screen stream is not accepted before a first video frame and rejects a stopped track',async()=>{
 const track=new EventTarget();track.readyState='live';
 const stream={getVideoTracks:()=>[track]};
 const video=new EventTarget();video.play=()=>Promise.resolve();video.readyState=1;
 let ready=false;
 const task=awaitScreenFrame(video,stream,200).then(()=>{ready=true;});
 await Promise.resolve();assert.equal(ready,false);
 video.readyState=2;video.videoWidth=1920;video.videoHeight=1080;
 video.dispatchEvent(new Event('loadeddata'));await task;assert.equal(ready,true);
 video.readyState=1;
 const stopped=assert.rejects(awaitScreenFrame(video,stream,200),/Поток остановился/);
 track.dispatchEvent(new Event('ended'));await stopped;
 await assert.rejects(awaitScreenFrame(video,stream,12),/не передал кадры/);
});
test('an unconnected upper screen never covers a live lower source',()=>{
 const drawn=[], noop=()=>{};
 const gradient={addColorStop:noop};
 const c=new Proxy({drawImage:(el)=>drawn.push(el),fillText:(x)=>drawn.push(x),createLinearGradient:()=>gradient},{get:(target,k)=>target[k]??noop});
 const sink={videoWidth:100,videoHeight:100,readyState:2};
 const make=id=>({id,type:'screen',x:0,y:0,w:1280,h:720,visible:true,opacity:100});
 paint({getContext:()=>c,width:1920,height:1080},{layers:[make('live'),make('empty')]},new Map([['live',{element:sink}]]));
 assert.deepEqual(drawn,[sink]);
});
