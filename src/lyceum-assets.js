/* Explicit desktop app-local allowlist; never read OBS absolute paths or URLs. */
export const LYCEUM_KEYS=Object.freeze(['starting','ready','live','break','pause','offline']);
export const LYCEUM_FILES=Object.freeze([...LYCEUM_KEYS,'avatar','offline-banner'].map(key=>'src/assets/lyceum34/'+key+'.png'));
export function lyceumAssetId(key){return LYCEUM_KEYS.includes(key)?'lyceum34-'+key:'';}
export function lyceumAssetName(id){
 return LYCEUM_KEYS.find(key=>lyceumAssetId(key)===id)||null;
}
export async function fetchLyceumArtwork(id){
 const key=lyceumAssetName(id);
 if(!key)return null;
 const uri=new URL('./assets/lyceum34/'+key+'.png',import.meta.url);
 const response=await fetch(uri,{cache:'force-cache',credentials:'omit'});
 if(!response.ok)throw Error('Не открывается встроенная графика Лицея №34.');
 const blob=await response.blob();
 if(blob.size<1||blob.size>3*1024*1024||blob.type!=='image/png')throw Error('Встроенная графика повреждена.');
 return blob;
}
