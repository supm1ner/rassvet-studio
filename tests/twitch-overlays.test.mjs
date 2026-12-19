import test from 'node:test';
import assert from 'node:assert/strict';
import {createTwitchOverlayState,overlayLabel,paintTwitchChat,paintTwitchBroadcast} from '../src/twitch-overlays.js';
import {playTwitchCue} from '../src/twitch-alert-sound.js';
const follow=(id,followedAt,displayName=id)=>({id,displayName,followedAt});
test('reminders start only on confirmed live input, follow 300s cadence and never catch up in bursts',()=>{
 const overlays=createTwitchOverlayState();
 assert.equal(overlays.view(999_000).toast,null);
 overlays.start(1_000);overlays.start(5_000);
 assert.equal(overlays.view(300_999).toast,null);
 assert.equal(overlays.view(301_000).toast.kind,'reminder');
 assert.equal(overlays.takeCue(301_050).kind,'reminder');
 assert.equal(overlays.takeCue(301_051),null);
 assert.ok(overlays.view(302_000).toast.progress>0);
 assert.equal(overlays.view(307_000).toast,null);
 assert.equal(overlays.view(619_000).toast,null,'stale reminder omitted');
 assert.equal(overlays.view(901_050).toast.kind,'reminder');
 overlays.stop();
 assert.equal(overlays.takeCue(901_060),null);
 assert.equal(overlays.view(999_000).live,false);
 overlays.start(999_001);
 assert.equal(overlays.view(1_299_000).toast,null);
});
test('history seeds silently before or during a live session, keeps newest five, never returns IDs',()=>{
 const s=createTwitchOverlayState();
 s.start(1_000);
 s.observeFollowers(Array.from({length:10},(_,i)=>follow('a'+i,1_100+i)),1_500);
 const v=s.view(1_500);
 assert.equal(v.toast,null);
 assert.deepEqual(v.recentFollowers.map(e=>e.displayName),['a9','a8','a7','a6','a5']);
 assert.ok(!JSON.stringify(v).match(/followedAt|"id"/));
 v.recentFollowers[0].displayName='mutation';
 assert.equal(s.view(1_501).recentFollowers[0].displayName,'a9');
});
test('new follows replace an active reminder, repeated snapshots do not repeat and late chimes expire',()=>{
 const s=createTwitchOverlayState();
 s.observeFollowers([follow('old',900)],901);
 s.start(1_000);
 assert.equal(s.view(301_000).toast.kind,'reminder');
 s.observeFollowers([follow('one',301_080,'Гость'),follow('old',900)],301_120);
 const view=s.view(301_120);
 assert.equal(view.toast.kind,'follower');
 assert.equal(view.toast.displayName,'Гость');
 assert.equal(view.reminder,false);
 assert.equal(s.takeCue(301_120).kind,'follower');
 s.observeFollowers([follow('one',301_080,'Гость')],301_150);
 assert.equal(s.takeCue(301_220),null);
 assert.equal(s.view(306_200).toast,null);
 s.observeFollowers([follow('two',307_000)],307_250);
 assert.equal(s.view(307_250).toast.kind,'follower');
 assert.equal(s.takeCue(308_100),null);
});
test('simultaneous events coalesce, only genuine and fresh exact-channel producer names are shown',()=>{
 const s=createTwitchOverlayState();
 const date='2026-03-03T03:03:03Z', t=Date.parse(date);
 s.observeFollowers([],t-1_000);
 s.start(t-500);
 s.observeFollowers([follow('x',date,'A\u202E\u0000 B'),follow('x',t-3,'duplicate'),follow('y',t-1,'Z'),follow('future',t+500_001),follow('bad',null)],t+100);
 assert.deepEqual(s.view(t+100).recentFollowers,[{displayName:'A B'},{displayName:'Z'}]);
 assert.equal(s.view(t+100).toast.displayName,'A B');
 assert.equal(s.view(t+9_000).toast,null);
 s.observeFollowers([follow('older',t-501)],t+10_000);
 assert.equal(s.view(t+10_000).toast,null);
 s.observeFollowers([follow('new',t+11_000)],t+11_001);
 assert.equal(s.view(t+11_001).toast.kind,'follower');
 s.observeFollowers(null,t+11_002,'unavailable');
 assert.equal(s.view(t+11_002).toast,null);
 assert.deepEqual(s.view(t+11_002).recentFollowers,[]);
 s.reset();
 assert.equal(s.view(t+11_002).followersStatus,'idle');
});
test('offline observations update the baseline silently and stale network observations cannot override new state',()=>{
 const s=createTwitchOverlayState();
 s.observeFollowers([],1_000);
 s.observeFollowers([follow('one',2_000)],2_100);
 s.observeFollowers([],1_500);
 assert.deepEqual(s.view(2_100).recentFollowers,[{displayName:'one'}]);
 s.start(3_000);
 s.observeFollowers([follow('one',2_000)],3_001);
 assert.equal(s.view(3_001).toast,null);
});
test('visible strings are bounded plain text, not markup or bidirectional control',()=>{
 const hostile='<img src=x onerror=alert(1)>\x00\u202e';
 assert.equal(overlayLabel(hostile,4),'<img');
 assert.equal(overlayLabel('  🎉 🎉🎉  ',3),'🎉 🎉');
 assert.equal(overlayLabel(null),'');
 const labels=[];
 const c=new Proxy({measureText:s=>({width:String(s).length*6}),fillText:s=>labels.push(s),globalAlpha:1},{
  get:(o,k)=>o[k]??(()=>{}),
 });
 const l={x:994,y:426,w:258,h:266,embedded:true,size:15,bgOpacity:0};
 paintTwitchChat(c,l,{status:'connected',messages:[{user:hostile,text:'A'.repeat(320)}]});
 assert.ok(labels.includes(hostile.replace(/[\x00\u202e]/g,'')));
 assert.ok(labels.some(s=>s.endsWith('…')));
 const before=labels.length;
 paintTwitchBroadcast(c,{live:false});
 assert.equal(labels.length,before);
 paintTwitchBroadcast(c,{live:true,followersStatus:'unavailable',recentFollowers:[],toast:null});
 assert.ok(labels.includes('Данные недоступны')); 
});
test('chimes only use one explicitly provided destination and never resume, listen or loop',()=>{
 const made=[], connects=[], times=[];
 const destination={};
 const ctx={state:'running',currentTime:7,
  createOscillator(){const n={frequency:{},connect(o){connects.push(o);},start(t){times.push(t);},stop(t){times.push(t);}};made.push(n);return n;},
  createGain(){return {gain:{setValueAtTime(){},exponentialRampToValueAtTime(){}},connect(o){connects.push(o);}};},
  resume(){throw new Error('must never resume audio');}
 };
 assert.equal(playTwitchCue(ctx,destination,'follower',0),false);
 assert.equal(playTwitchCue({...ctx,state:'suspended'},destination,'reminder'),false);
 assert.equal(playTwitchCue(ctx,destination,'reminder'),true);
 assert.equal(made.length,2);
 assert.equal(connects.filter(node=>node===destination).length,2);
 assert.ok(times.every(t=>t>7&&t<7.5));
 assert.equal(playTwitchCue(ctx,destination,'follower'),true);
 assert.equal(made.length,5);
});
