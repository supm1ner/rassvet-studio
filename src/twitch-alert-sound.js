const clips={
 reminder:[[523.25,0,.24,.68],[659.25,.085,.29,.45]],
 follower:[[440,0,.23,.65],[587.33,.075,.28,.54],[739.99,.155,.31,.36]],
};
export function playTwitchCue(context,destination,kind,volume=.12){
 const notes=clips[kind];
 if(!notes||!context||context.state!=='running'||!destination||!Number.isFinite(volume)||volume<=0)return false;
 const base=context.currentTime+.012;
 const level=Math.min(.35,volume);
 for(const [pitch,offset,duration,velocity] of notes){
  const begin=base+offset, end=begin+duration;
  const tone=context.createOscillator(), envelope=context.createGain();
  tone.type='sine';tone.frequency.value=pitch;
  envelope.gain.setValueAtTime(.0001,begin);
  envelope.gain.exponentialRampToValueAtTime(Math.max(.0002,velocity*level),begin+.024);
  envelope.gain.exponentialRampToValueAtTime(.0001,end);
  tone.connect(envelope);envelope.connect(destination);
  tone.onended=()=>{tone.disconnect();envelope.disconnect();};
  tone.start(begin);tone.stop(end+.015);
 }
 return true;
}
