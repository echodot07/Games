// Shared helpers for every game page.
const $=id=>document.getElementById(id);
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const COLORS=['#ef5b5b','#4fb3ff','#5fd39a','#f8bd59','#c38bff','#ff9a5a','#5de0e6','#ff7eb6'];
function shuffle(a){for(let i=a.length-1;i>0;i--){const j=Math.random()*(i+1)|0;[a[i],a[j]]=[a[j],a[i]]}return a}

function modal(html){let root=$('modalRoot');if(!root){root=document.createElement('div');root.id='modalRoot';document.body.append(root)}root.innerHTML='<div class="modal-back"><div class="modal" role="dialog" aria-modal="true">'+html+'</div></div>';return root.querySelector('.modal')}
function closeModal(){const r=$('modalRoot');if(r)r.innerHTML=''}

// Playing cards: r 0=A … 12=K.
const SUITS=['♠','♥','♦','♣'],RANKS=['A','2','3','4','5','6','7','8','9','10','J','Q','K'];
function makeDeck(n=1){const d=[];for(let k=0;k<n;k++)for(const s of SUITS)for(let r=0;r<13;r++)d.push({r,s});return shuffle(d)}
function cardHTML(c,hidden){if(hidden)return '<div class="card back" aria-label="Face-down card"></div>';const red=c.s==='♥'||c.s==='♦';return `<div class="card${red?' red':''}" aria-label="${RANKS[c.r]} ${c.s}"><span>${RANKS[c.r]}${c.s}</span><b>${c.s}</b></div>`}

// ---- Sound effects: synthesized with Web Audio, so there are no files to load. SFX.play('coin') ----
const SFX=(()=>{
  let ctx=null,master=null,muted=false;const last={};
  try{muted=localStorage.getItem('sfxMuted')==='1'}catch{}
  function ac(){if(!ctx){const A=window.AudioContext||window.webkitAudioContext;if(!A)return null;ctx=new A();master=ctx.createGain();master.gain.value=.45;master.connect(ctx.destination)}if(ctx.state==='suspended')ctx.resume();return ctx}
  // Browsers only allow audio after the first click or key press.
  ['pointerdown','keydown'].forEach(e=>addEventListener(e,()=>ac(),{once:true,capture:true}));
  function tone(f,d,type='sine',v=.2,to=null,at=0){const c=ctx,t=c.currentTime+at,o=c.createOscillator(),g=c.createGain();o.type=type;o.frequency.setValueAtTime(f,t);if(to)o.frequency.exponentialRampToValueAtTime(to,t+d);g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(v,t+.006);g.gain.exponentialRampToValueAtTime(.0005,t+d);o.connect(g).connect(master);o.start(t);o.stop(t+d+.02)}
  let nbuf=null;
  function noise(d,v=.2,freq=2000,ftype='bandpass',at=0,to=null){const c=ctx,t=c.currentTime+at;if(!nbuf){nbuf=c.createBuffer(1,c.sampleRate,c.sampleRate);const a=nbuf.getChannelData(0);for(let i=0;i<a.length;i++)a[i]=Math.random()*2-1}
    const s=c.createBufferSource(),f=c.createBiquadFilter(),g=c.createGain();s.buffer=nbuf;f.type=ftype;f.frequency.setValueAtTime(freq,t);if(to)f.frequency.exponentialRampToValueAtTime(to,t+d);g.gain.setValueAtTime(v,t);g.gain.exponentialRampToValueAtTime(.0005,t+d);s.connect(f).connect(g).connect(master);s.start(t,Math.random()*.5);s.stop(t+d+.02)}
  const arp=(notes,step,d,type,v)=>notes.forEach((f,i)=>tone(f,d,type,v,null,i*step));
  const S={
    click:()=>tone(620,.05,'triangle',.07),
    tick:()=>tone(1100,.035,'square',.04),
    step:()=>tone(540+Math.random()*60,.06,'triangle',.07,700),
    dice:()=>{for(let i=0;i<7;i++)noise(.05,.35,2200+Math.random()*1500,'bandpass',i*.07+Math.random()*.03);tone(160,.08,'triangle',.15,null,.5)},
    coin:()=>{tone(988,.08,'square',.06);tone(1319,.3,'square',.06,null,.08)},
    pay:()=>{tone(392,.12,'triangle',.14,300);tone(294,.2,'triangle',.12,220,.1)},
    buy:()=>{arp([523,659,784,1047],.07,.18,'triangle',.13);tone(1568,.35,'square',.05,null,.3)},
    build:()=>{noise(.06,.5,900,'lowpass');tone(170,.09,'square',.1,120);noise(.06,.5,900,'lowpass',.14);tone(170,.09,'square',.1,120,.14);arp([784,1047],.08,.15,'triangle',.1)},
    card:()=>{noise(.22,.25,1500,'bandpass',0,5000);tone(880,.12,'sine',.08,null,.18);tone(1175,.2,'sine',.08,null,.26)},
    deal:()=>noise(.07,.3,3500,'bandpass',0,1500),
    flip:()=>{noise(.05,.3,4000,'highpass');tone(1400,.04,'triangle',.05,null,.03)},
    shuffle:()=>{for(let i=0;i<10;i++)noise(.04,.22,3000+Math.random()*2000,'bandpass',i*.045)},
    chip:()=>{tone(2300,.05,'triangle',.08);tone(2800,.07,'triangle',.07,null,.04)},
    chips:()=>{for(let i=0;i<4;i++){tone(2000+Math.random()*900,.05,'triangle',.07,null,i*.05)}},
    jail:()=>{tone(220,.35,'sawtooth',.1,110);noise(.12,.4,700,'lowpass',.3);tone(90,.2,'square',.1,null,.3)},
    turn:()=>{tone(784,.14,'sine',.16);tone(1175,.3,'sine',.14,null,.12)},
    win:()=>{arp([523,659,784,1047,784,1047],.11,.22,'square',.07);tone(1319,.6,'triangle',.12,null,.66)},
    lose:()=>arp([392,349,311,262],.16,.3,'triangle',.12),
    chat:()=>{tone(1250,.06,'sine',.08);tone(1650,.1,'sine',.07,null,.06)},
    join:()=>tone(440,.18,'sine',.12,880),
    start:()=>arp([392,523,659,784],.08,.18,'triangle',.12),
    error:()=>{tone(220,.12,'square',.06);tone(180,.18,'square',.06,null,.1)},
    whoosh:()=>noise(.35,.25,400,'bandpass',0,3000),
    tp:()=>{tone(300,.45,'sine',.12,2400);for(let i=0;i<5;i++)tone(1500+i*300,.08,'triangle',.05,null,.3+i*.05)},
    thud:()=>{noise(.08,.6,700,'lowpass');tone(130,.12,'sine',.25,70)},
    clack:()=>{tone(2100,.03,'triangle',.18);noise(.03,.3,5000,'highpass')},
    pocket:()=>{tone(260,.22,'sine',.2,80);noise(.18,.3,500,'lowpass',.04)},
    putt:()=>{tone(320,.05,'triangle',.18);noise(.04,.35,1500,'bandpass')},
    bounce:()=>tone(260,.07,'sine',.15,180),
    cup:()=>{tone(700,.08,'sine',.2,400);tone(500,.12,'sine',.18,250,.1);arp([784,988,1175,1568],.08,.2,'triangle',.1)},
    place:()=>{tone(420,.08,'triangle',.14,560);noise(.04,.25,1200,'bandpass')},
    correct:()=>arp([660,880,1320],.07,.2,'triangle',.13),
    pop:()=>tone(700,.07,'sine',.14,1500),
    gavel:()=>{noise(.05,.6,800,'lowpass');tone(200,.1,'square',.1,140)},
    jackpot:()=>{for(let i=0;i<8;i++)tone(1047+(i%2)*262,.08,'square',.05,null,i*.06);tone(2093,.5,'triangle',.08,null,.5)},
  };
  return{
    play(n,opts){if(muted||!S[n])return;const now=performance.now();if(last[n]&&now-last[n]<(opts&&opts.gap||45))return;last[n]=now;if(!ac()||ctx.state!=='running')return;try{S[n]()}catch{}},
    get muted(){return muted},
    set muted(v){muted=!!v;try{localStorage.setItem('sfxMuted',muted?'1':'0')}catch{}},
  };
})();
// Soft click on every button press.
addEventListener('click',e=>{const b=e.target.closest&&e.target.closest('button');if(b&&!b.disabled&&!b.closest('.nosfx'))SFX.play('click')},true);
// Compare a summary of a game's state with the previous one; fn(prev, now) plays sounds for what changed.
const _sfxPrev={};SFX.diff=(key,now,fn)=>{const prev=_sfxPrev[key];_sfxPrev[key]=now;if(prev)try{fn(prev,now)}catch{}};
