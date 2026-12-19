import {W,H,newLayer,newScene} from './scene.js';
import {LYCEUM_KEYS,lyceumAssetId} from './lyceum-assets.js';
const labels=Object.freeze([
 '01 · Скоро начнём','02 · Готовность — таймер','03 · Прямой эфир',
 '04 · Перерыв','05 · Пауза','06 · Офлайн',
]);
const tags=Object.freeze(['Вступление','Готовность','Игра','Перерыв','Пауза','Офлайн']);
function schoolScene(key,index){
 const scene=newScene('blank',labels[index]);
 scene.lyceum=key;scene.tag='Лицей №34 / '+tags[index];
 const layer=newLayer('image',{
  name:'Графика Лицея №34',x:0,y:0,w:W,h:H,opacity:100,locked:true,fit:'contain',
  assetId:lyceumAssetId(key),
 });
 scene.layers=key==='live'?[newLayer('screen',{
  name:'Экран игры',x:0,y:0,w:W,h:H,fit:'contain',
  deviceId:'',audioDeviceId:'',
 }),layer,newLayer('chat',{
  name:'Чат Twitch · lyceum34_kostroma',channel:'lyceum34_kostroma',embedded:true,
  x:994,y:426,w:258,h:266,size:15,bgOpacity:0,visible:false,locked:true,
 })]:[layer];
 return scene;
}
export function schoolScenes(){return LYCEUM_KEYS.map(schoolScene);}
export function addMissingSchoolScenes(scenes,limit=30){
 const have=new Set(scenes.map(s=>s.lyceum).filter(Boolean));
 const missing=LYCEUM_KEYS.filter(key=>!have.has(key));
 if(scenes.length+missing.length>limit)return {scenes,added:0,ok:false,missing:missing.length};
 const actual=schoolScenes().filter(s=>!have.has(s.lyceum));
 return {scenes:[...scenes,...actual],added:actual.length,ok:true,missing:0};
}
