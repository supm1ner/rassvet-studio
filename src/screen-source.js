export function linuxNativeScreen(native, ua=navigator.userAgent) {
 return native && /Linux|X11/i.test(ua) && !/Android/i.test(ua);
}
export function displayOptions(linuxNative) {
 return {video:{frameRate:{ideal:30,max:30}},audio:!linuxNative};
}
export function hasVideoFrame(el) {
 return el && Number(el.readyState)>=2 && el.videoWidth>0 && el.videoHeight>0;
}
export async function awaitScreenFrame(el, stream, timeoutMs=10000) {
 const track=stream.getVideoTracks()[0];
 if(!track || track.readyState==='ended')throw Error('Система не передала видеодорожку экрана.');
 return new Promise((resolve,reject)=>{
  let timer;
  function stop(){
   clearTimeout(timer);
   for(const event of ['loadeddata','resize','playing','timeupdate','error'])el.removeEventListener(event,event==='error'?abort:frame);
   track.removeEventListener('ended',abort);
  }
  function frame(){if(hasVideoFrame(el)){stop();resolve();}}
  function abort(){stop();reject(Error('Поток остановился до первого кадра. Попробуйте выбрать весь монитор.'));}
  for(const event of ['loadeddata','resize','playing','timeupdate'])el.addEventListener(event,frame);
  el.addEventListener('error',abort);
  track.addEventListener('ended',abort);
  timer=setTimeout(()=>{stop();reject(Error('Экран выбран, но не передал кадры. Попробуйте выбрать весь монитор.'));},timeoutMs);
  // A muted, attached video may begin before play() resolves on Linux WebKit.
  try { Promise.resolve(el.play()).then(frame,abort);frame(); } catch { abort(); }
 });
}
