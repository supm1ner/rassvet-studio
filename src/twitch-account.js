// Public view only. Credentials and stream-key authorization live in native Rust.
const OWNER = /^[a-z0-9_]{1,25}$/;
const CODE = /^[A-Za-z0-9-]{4,20}$/;
const KNOWN_PHASES = new Set(['idle','starting','waiting','signed','error','unconfigured','unsupported']);
const safe = input => {
  const phase = KNOWN_PHASES.has(input?.phase) ? input.phase : 'unconfigured';
  return {
    phase,
    canChat: phase==='signed'&&input?.canChat===true,
    canFollowers: phase==='signed'&&input?.canFollowers===true,
    login: phase==='signed' && OWNER.test(input?.login || '') ? input.login : '',
    userCode: phase==='waiting' && CODE.test(input?.userCode || '') ? input.userCode : '',
    pollAfterMs: Number.isFinite(input?.pollAfterMs) ? Math.min(60000,Math.max(800,input.pollAfterMs)) : 5000,
    expiresIn: Number.isFinite(input?.expiresIn) ? Math.max(0,Number(input.expiresIn)) : 0,
    issue: typeof input?.issue==='string' ? input.issue.slice(0,260) : '',
  };
};
export function createTwitchAccount({invoke, changed}) {
  let state=safe(null),generation=0,timer=0,displayed=false,working=false;
  const report=v=>{state=safe(v);changed(state);return state;};
  const guard=(ctx,fn)=>{if(generation===ctx)fn();};
  function schedule() {
    clearTimeout(timer);
    if(!displayed||state.phase!=='waiting')return;
    const ctx=generation;
    timer=setTimeout(async ()=>{
      try {
        const next=await invoke('studio_twitch_poll');
        guard(ctx,()=>report(next));
      } catch {
        guard(ctx,()=>report({phase:'error',issue:'Не удалось проверить вход. Запросите новый код.'}));
      } finally {guard(ctx,schedule);}
    },state.pollAfterMs);
  }
  async function refresh() {
    // Don't overwrite a transient user operation with a slower read.
    if(working)return state;
    const ctx=generation;
    try {
      const current=await invoke('studio_twitch_state');
      if(ctx===generation&&!working)report(current);
    } catch { if(ctx===generation&&!working)report(null); }
    return state;
  }
  async function present() {displayed=true;await refresh();schedule();}
  function dismiss() {
    displayed=false;
    clearTimeout(timer);
    if(state.phase==='waiting'||state.phase==='starting'){void cancel(false);}
  }
  async function begin(extended=false) {
    if(working||state.phase==='waiting'||state.phase==='signed'||state.phase==='unconfigured'||state.phase==='unsupported')return;
    clearTimeout(timer);
    const ctx=++generation;working=true;report({phase:'starting'});
    try {
      const result=await invoke('studio_twitch_begin',{extended:extended===true});
      guard(ctx,()=>report(result));
    } catch {guard(ctx,()=>report({phase:'error',issue:'Не удалось запросить код Twitch.'}));}
    finally {guard(ctx,()=>{working=false;schedule();});}
  }
  async function open() {
    if(state.phase==='waiting')await invoke('studio_twitch_open');
  }
  async function cancel(disconnect) {
    clearTimeout(timer);
    const ctx=++generation;working=true;
    report({phase:'idle'});
    try {
      const result=await invoke('studio_twitch_cancel',{disconnect:!!disconnect});
      guard(ctx,()=>report(result));
    } catch {guard(ctx,()=>report({phase:'error',issue:'Связь со Студией прервалась. Закройте и откройте окно приложения.'}));}
    finally {guard(ctx,()=>{working=false;});}
  }
  return {state:()=>state,refresh,present,dismiss,begin,open,cancel};
}

