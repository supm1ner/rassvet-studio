import {uuid} from './scene.js';

const FILE_LIMIT=40*1024*1024, TOTAL_LIMIT=256*1024*1024;
const FORMATS=/^image\/(?:png|jpeg|webp|gif|avif)$/i;
const validId=id=>typeof id==='string'&&/^[a-z0-9-]{4,80}$/i.test(id);
let connection;
function database(){
 if(connection)return connection;
 connection=new Promise((resolve,reject)=>{
  if(!globalThis.indexedDB){reject(Error('Локальное хранилище изображений недоступно.'));return;}
  const req=indexedDB.open('rassvet-studio-images',1);
  req.onupgradeneeded=()=>req.result.createObjectStore('images',{keyPath:'id'}).createIndex('size','size');
  req.onsuccess=()=>{
   const db=req.result;
   db.onversionchange=()=>{db.close();connection=null;};
   resolve(db);
  };
  req.onerror=()=>reject(Error('Не открывается локальное хранилище изображений.'));
  req.onblocked=()=>reject(Error('Закройте другую открытую копию студии и повторите.'));
 }).catch(e=>{connection=null;throw e;});
 return connection;
}

export async function saveImage(blob){
 if(!(blob instanceof Blob)||!FORMATS.test(blob.type)||!blob.size||blob.size>FILE_LIMIT)
  throw Error('Для источника нужен файл изображения до 40 МБ.');
 // Byte arrays avoid the Blob persistence limitations of some WebKit stores.
 const bytes=await blob.arrayBuffer();
 const db=await database();
 const id=uuid();
 return new Promise((resolve,reject)=>{
  const tx=db.transaction('images','readwrite');
  const store=tx.objectStore('images');
  let error;
  tx.onabort=()=>reject(Error(error||'Не удалось сохранить изображение: проверьте место в локальном хранилище.'));
  tx.oncomplete=()=>resolve(id);
  const sizes=store.index('size').openKeyCursor();
  let total=blob.size;
  sizes.onsuccess=()=>{
   const cursor=sizes.result;
   if(cursor){
    total+=Number(cursor.key)||0;
    if(total>TOTAL_LIMIT){error='Достигнут лимит сохранённых изображений: 256 МБ.';tx.abort();return;}
    cursor.continue();
   }else store.put({id,bytes,mime:blob.type,size:bytes.byteLength});
  };
 });
}

export async function loadImage(id){
 if(!validId(id))return null;
 const db=await database();
 return new Promise((resolve,reject)=>{
  const query=db.transaction('images','readonly').objectStore('images').get(id);
  query.onsuccess=()=>{
   const result=query.result;
   if(result?.bytes instanceof ArrayBuffer&&result.bytes.byteLength>0&&result.bytes.byteLength<=FILE_LIMIT&&FORMATS.test(result.mime)){
    resolve(new Blob([result.bytes],{type:result.mime}));return;
   }
   const blob=result?.blob;
   resolve(blob instanceof Blob&&FORMATS.test(blob.type)&&blob.size<=FILE_LIMIT?blob:null);
  };
  query.onerror=()=>reject(Error('Не удалось открыть сохранённое изображение.'));
 });
}
