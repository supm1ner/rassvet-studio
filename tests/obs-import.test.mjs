import {test} from 'node:test';
import assert from 'node:assert/strict';
import {importObsCollection} from '../src/obs-import.js';

test('OBS import preserves source order, settings and transforms',()=>{
 const out=importObsCollection({scene_order:[{name:'Перерыв'}],canvas_width:1920,canvas_height:1080,sources:[
   {id:'scene',name:'Тест',settings:{items:[{name:'Камера',source_uuid:'v',visible:false},{name:'Плашка',align:5,pos:{x:120,y:300},locked:true},{name:'Текст',align:0,pos:{x:600,y:450},bounds_type:2,bounds:{x:600,y:180}}]}},
   {id:'scene',name:'Перерыв',settings:{items:[]}},
   {id:'dshow_input',name:'Камера',uuid:'v',settings:{}},
   {id:'color_source',versioned_id:'color_source_v3',name:'Плашка',settings:{color:0xff9a3412,width:600,height:300}},
   {id:'text_gdiplus',name:'Текст',settings:{text:'Привет!',font:{size:60},color:0xff223344}},
 ]});
 assert.deepEqual(out.scenes.map(s=>s.name),['Перерыв','Тест']);
 const [camera,color,title]=out.scenes[1].layers;
 assert.equal(camera.visible,false);
 assert.deepEqual([color.x,color.y,color.w,color.h],[80,200,400,200]);
 assert.equal(color.color,'#12349a');assert.equal(color.locked,true);
 assert.deepEqual([title.x,title.y,title.w,title.h,title.size],[200,240,400,120,40]);
 assert.equal(title.content,'Привет!');assert.equal(title.color,'#443322');
 assert.equal(title.fit,'contain');assert.equal(out.warnings.length,1);
});
test('does not use paths, URLs, nested groups or source names as commands',()=>{
 const out=importObsCollection({sources:[
  {id:'scene',name:'Тест',settings:{items:[{name:'Картинка'},{name:'Вредный'},{name:'Аудио'},{name:'Картинка',group_item_backup:true}]}},
  {id:'image_source',name:'Картинка',settings:{file:'https://invalid.example/private.jpg'}},
  {id:'browser_source',name:'Вредный',settings:{url:'https://invalid.example'}},
  {id:'constructor',name:'Аудио'},
 ]});
 assert.equal(out.scenes[0].layers.length,1);
 assert.equal(out.scenes[0].layers[0].content,'');
 assert.equal(out.warnings.length,2);
});
test('rejects invalid collection and constrains count',()=>{
 assert.throws(()=>importObsCollection({foo:[]}));
 assert.throws(()=>importObsCollection({sources:[]}));
 const out=importObsCollection({sources:Array.from({length:32},(_,i)=>({id:'scene',name:'Сцена '+i,settings:{items:[]}}))},{limit:4});
 assert.equal(out.scenes.length,4);assert.equal(out.warnings.length,1);
});
