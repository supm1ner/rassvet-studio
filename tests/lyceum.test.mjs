import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {schoolScenes,addMissingSchoolScenes} from '../src/lyceum.js';
import {BITRATE,QUALITY,SCHOOL_QUALITY,newScene,readProject,writeProject} from '../src/scene.js';
import {LYCEUM_FILES,lyceumAssetName} from '../src/lyceum-assets.js';
import {ensureChat,getChatState,closeAllChats} from '../src/twitch-chat.js';
test('school scene package is ordered, locked, original 16:9 art and no auto-capture',async()=>{
 const scenes=schoolScenes();
 assert.deepEqual(scenes.map(x=>x.lyceum),['starting','ready','live','break','pause','offline']);
 for(const scene of scenes){
  const artwork=scene.layers.find(l=>l.type==='image');
  assert.equal(lyceumAssetName(artwork.assetId),scene.lyceum);
  assert.deepEqual([artwork.x,artwork.y,artwork.w,artwork.h,artwork.locked],[0,0,1280,720,true]);
  assert.equal(scene.layers.some(l=>l.deviceId||l.audioDeviceId),false);
 }
 const live=scenes[2];
 assert.deepEqual(live.layers.map(x=>x.type),['screen','image','chat']);
 const chat=live.layers.at(-1);
 assert.equal(chat.channel,'lyceum34_kostroma');assert.equal(chat.visible,false);assert.equal(chat.embedded,true);
 assert.deepEqual([QUALITY[SCHOOL_QUALITY].width,QUALITY[SCHOOL_QUALITY].height,QUALITY[SCHOOL_QUALITY].fps,QUALITY[SCHOOL_QUALITY].videoBitrateKbps],[1920,1080,60,6000]);
 for(const name of LYCEUM_FILES){
  const p=await readFile(new URL('../'+name,import.meta.url));
  assert.equal(p.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  if(name.endsWith('/avatar.png'))assert.deepEqual([p.readUInt32BE(16),p.readUInt32BE(20)],[256,256]);
  else assert.deepEqual([p.readUInt32BE(16),p.readUInt32BE(20)],[1920,1080]);
 }
 assert.equal(lyceumAssetName('../../private.png'),null);
});
test('school add-on is atomic and idempotent and keeps authored scenes',()=>{
 const old=newScene('blank','Сцена оператора');
 const s=addMissingSchoolScenes([old]);assert.equal(s.ok,true);assert.equal(s.added,6);assert.equal(s.scenes[0],old);
 const n=addMissingSchoolScenes(s.scenes);assert.equal(n.added,0);assert.deepEqual(n.scenes,s.scenes);
 const blocked=addMissingSchoolScenes(Array.from({length:27},()=>newScene('blank')));
 assert.equal(blocked.ok,false);assert.equal(blocked.scenes.length,27);
});
test('school skin and output bitrate survive reload within encoder limits',()=>{
 let data;const store={setItem:(_,s)=>data=s,getItem:()=>data};
 const scenes=schoolScenes();writeProject(store,{scenes,active:scenes[2].id,quality:'720p24',videoBitrate:4275,schoolMode:true,volume:{mic:31,screen:22},muted:{mic:true}});
 const project=readProject(store);
 assert.equal(project.videoBitrate,4275);assert.equal(project.schoolMode,true);assert.equal(project.scenes[2].layers[2].visible,false);
 assert.equal(project.scenes[2].layers[2].embedded,true);assert.deepEqual(project.volume,{mic:31,screen:22});assert.equal(project.muted.mic,true);
 data=JSON.stringify({...project,videoBitrate:11000});assert.equal(readProject(store).videoBitrate,BITRATE.max);
});
test('mocked Twitch IRC clears moderated message and user then the channel',()=>{
 const original=globalThis.WebSocket;
 let ws;
 globalThis.WebSocket=class extends EventTarget{constructor(){super();ws=this;}send(){}close(){}};
 const channel='lyceum34_kostroma';
 const say=s=>{const e=new Event('message');e.data=s+'\r\n';ws.dispatchEvent(e);};
 try{
  ensureChat(channel);
  say('@id=one;user-id=7;display-name=A :alice!u@host PRIVMSG #lyceum34_kostroma :Привет');
  say('@id=two;user-id=8 :bob!u@host PRIVMSG #lyceum34_kostroma :Команда вперёд');
  assert.equal(getChatState(channel).messages.length,2);
  say('@target-msg-id=one :tmi.twitch.tv CLEARMSG #lyceum34_kostroma :Привет');
  assert.deepEqual(getChatState(channel).messages.map(x=>x.id),['two']);
  say('@target-user-id=8 :tmi.twitch.tv CLEARCHAT #lyceum34_kostroma :bob');
  assert.deepEqual(getChatState(channel).messages,[]);
  say('@id=three :carol!u@host PRIVMSG #lyceum34_kostroma :Матч');
  say(':tmi.twitch.tv CLEARCHAT #lyceum34_kostroma');assert.deepEqual(getChatState(channel).messages,[]);
 }finally{closeAllChats();globalThis.WebSocket=original;}
});
