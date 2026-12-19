import {W,H,clamp,newLayer,newScene} from './scene.js';

const typed = {
  color_source:'color', color_source_v2:'color', color_source_v3:'color',
  text_gdiplus:'text', text_gdiplus_v2:'text', text_ft2_source:'text', text_ft2_source_v2:'text',
  image_source:'image',
  v4l2_input:'camera', dshow_input:'camera', av_capture_input:'camera',
  xshm_input:'screen', xcomposite_input:'screen', pipewire_screen_capture:'screen',
  pipewire_window_capture:'screen', monitor_capture:'screen', window_capture:'screen',
  display_capture:'screen', screen_capture:'screen'
};
const finite=(value,fallback)=>typeof value==='number'&&Number.isFinite(value)?value:fallback;
const positive=(value,fallback)=>value>0&&Number.isFinite(value)?value:fallback;
const name=(value,fallback)=>typeof value==='string'&&value.trim()?value.trim().slice(0,64):fallback;
function hexObs(value,fallback){
  if(typeof value==='string'&&/^#[a-f0-9]{6}$/i.test(value))return value;
  if(!Number.isInteger(value))return fallback;
  return '#'+[value&255,(value>>>8)&255,(value>>>16)&255].map(n=>n.toString(16).padStart(2,'0')).join('');
}

// OBS absolute scene transform data. Never opens file paths or URLs from a collection.
export function importObsCollection(data,{limit=30,canvasWidth,canvasHeight}={}){
  if(!Array.isArray(data?.sources))throw new Error('В JSON нет коллекции сцен OBS.');
  const sources=data.sources.slice(0,1000).filter(s=>s&&typeof s==='object');
  const byName=new Map(sources.filter(s=>typeof s.name==='string').map(s=>[s.name,s]));
  const byId=new Map(sources.filter(s=>typeof s.uuid==='string').map(s=>[s.uuid,s]));
  const isScene=s=>(s?.id==='scene'||s?.versioned_id==='scene')&&Array.isArray(s?.settings?.items);
  const obsScenes=sources.filter(isScene);
  const order=Array.isArray(data.scene_order)?data.scene_order.slice(0,1000):[];
  const bySceneOrder=order.map(s=>byId.get(s?.uuid)||byName.get(s?.name)).filter(isScene);
  const unique=[...new Set([...bySceneOrder,...obsScenes])];
  if(!unique.length)throw new Error('Не нашёл ни одной сцены OBS.');
  const warnings=new Set();
  const max=clamp(Math.round(finite(limit,30)),0,30);
  if(unique.length>max)warnings.add('Часть сцен не импортирована: достигнут лимит.');
  const rootWidth=positive(canvasWidth,positive(data.canvas_width||data.resolution?.x||data.base_width,W));
  const rootHeight=positive(canvasHeight,positive(data.canvas_height||data.resolution?.y||data.base_height,H));
  const scenes=unique.slice(0,max).map(obs=>{
    const scene=newScene('blank',name(obs.name,'Сцена OBS'));scene.tag='ИМПОРТ / OBS';
    const sx=W/positive(obs.settings.cx,rootWidth),sy=H/positive(obs.settings.cy,rootHeight);
    const items=obs.settings.items;
    if(items.length>30)warnings.add('Некоторые сцены превышают лимит в 30 слоёв.');
    for(const item of items.slice(0,30)){
      if(!item||item.group_item_backup)continue;
      const source=byId.get(item.source_uuid)||byName.get(item.name);
      const kind=source?.versioned_id||source?.id;
      const type=Object.hasOwn(typed,kind)?typed[kind]:(Object.hasOwn(typed,source?.id)?typed[source.id]:null);
      if(!type){warnings.add('Группы, вложенные сцены, плагины и другие неподдерживаемые источники пропущены.');continue;}
      const settings=source.settings||{};
      const layer=newLayer(type,{name:name(item.name||source.name,'Источник OBS'),visible:item.visible!==false,locked:item.locked===true});
      const b=finite(item.bounds_type,0);
      const w=(b?positive(item.bounds?.x,0):0)||positive(settings.width,layer.w/sx)*Math.abs(finite(item.scale?.x,1));
      const h=(b?positive(item.bounds?.y,0):0)||positive(settings.height,layer.h/sy)*Math.abs(finite(item.scale?.y,1));
      const align=finite(item.align,5);
      const ox=align&1?0:align&2?w:w/2,oy=align&4?0:align&8?h:h/2;
      layer.x=clamp(Math.round((finite(item.pos?.x,layer.x/sx)-ox)*sx),-W,W);
      layer.y=clamp(Math.round((finite(item.pos?.y,layer.y/sy)-oy)*sy),-H,H);
      layer.w=clamp(Math.round(w*sx),8,2*W);
      layer.h=clamp(Math.round(h*sy),8,2*H);
      layer.fit=[2,4,5,6].includes(b)?'contain':'cover';
      if(item.rot||item.rotation||item.crop_left||item.crop_right||item.crop_top||item.crop_bottom||
        item.scale?.x<0||item.scale?.y<0||(!item.pos&&item.pos_rel))warnings.add('Поворот, отражение и обрезка OBS переносятся приблизительно или требуют подстройки.');
      if(source.filters?.length)warnings.add('Фильтры источников OBS не переносятся.');
      if(type==='text'){
        layer.content=typeof settings.text==='string'?settings.text.slice(0,350):'';
        layer.size=clamp(Math.round(positive(settings.font?.size,layer.size/sy)*sy),8,188);
        layer.color=hexObs(settings.color??settings.color1,layer.color);
        if(settings.read_from_file||settings.from_file)warnings.add('Текст из внешнего файла нужно вставить заново.');
      }
      if(type==='color'){
        layer.color=hexObs(settings.color,layer.color);
        if(Number.isInteger(settings.color))layer.opacity=Math.round((settings.color>>>24)*100/255);
      }
      if(type==='image')warnings.add('Локальные изображения добавь заново через выбор файла.');
      if(type==='screen'||type==='camera')warnings.add('Для экрана и камеры нужно заново выбрать источник.');
      scene.layers.push(layer);
    }
    return scene;
  });
  return {scenes,warnings:[...warnings]};
}
