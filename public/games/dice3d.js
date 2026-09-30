// 3D dice: CSS cubes that tumble and land on the rolled value.
// const tray = Dice3D.create(2, {size: 56}); parent.append(tray.el); tray.roll([3, 5]); tray.set([1, 1]);
const Dice3D = (() => {
  const PIPS = { 1: [5], 2: [1, 9], 3: [1, 5, 9], 4: [1, 3, 7, 9], 5: [1, 3, 5, 7, 9], 6: [1, 3, 4, 6, 7, 9] };
  // Which rotation brings each face to the front. Faces: 1 front, 6 back, 3 right, 4 left, 2 top, 5 bottom.
  const SHOW = { 1: [0, 0], 2: [-90, 0], 3: [0, -90], 4: [0, 90], 5: [90, 0], 6: [0, 180] };
  const FACE = { 1: 'translateZ(var(--h))', 6: 'rotateY(180deg) translateZ(var(--h))', 3: 'rotateY(90deg) translateZ(var(--h))', 4: 'rotateY(-90deg) translateZ(var(--h))', 2: 'rotateX(90deg) translateZ(var(--h))', 5: 'rotateX(-90deg) translateZ(var(--h))' };
  const css = `
.dtray{display:inline-flex;gap:calc(var(--s)*.45);align-items:center;justify-content:center;perspective:calc(var(--s)*9)}
.d3{width:var(--s);height:var(--s);position:relative;transform-style:preserve-3d}
.d3.drop{animation:d3drop .95s cubic-bezier(.3,.7,.4,1) both}
@keyframes d3drop{0%{transform:translate(calc(var(--s)*-1.4),calc(var(--s)*-1.6)) scale(.7)}55%{transform:translate(0,calc(var(--s)*.12)) scale(1.05)}72%{transform:translate(0,calc(var(--s)*-.18))}86%{transform:translate(0,0)}93%{transform:translate(0,calc(var(--s)*-.05))}100%{transform:none}}
.d3 .cube{--h:calc(var(--s)/2);position:absolute;inset:0;transform-style:preserve-3d;transition:transform 1s cubic-bezier(.15,.75,.3,1)}
.d3 .f{position:absolute;inset:0;border-radius:18%;background:radial-gradient(circle at 30% 25%,#fff,var(--dc,#f4efe2) 70%);box-shadow:inset 0 0 calc(var(--s)*.12) #0003;display:grid;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(3,1fr);padding:14%;backface-visibility:hidden}
.d3 .f i{width:62%;height:62%;margin:auto;border-radius:50%;background:radial-gradient(circle at 35% 35%,#555,var(--pc,#141414) 70%);box-shadow:inset 0 1px 2px #000a}
.d3 .f.f1 i{background:radial-gradient(circle at 35% 35%,#ff6a6a,#b3141d 70%);width:78%;height:78%}
.d3::after{content:"";position:absolute;left:8%;right:8%;bottom:-18%;height:16%;border-radius:50%;background:#0006;filter:blur(3px);transform:translateZ(calc(var(--s)*-.6))}`;
  if (!document.getElementById('dice3d-css')) { const st = document.createElement('style'); st.id = 'dice3d-css'; st.textContent = css; document.head.append(st) }
  function face(n) { let h = ''; for (let c = 1; c <= 9; c++) h += PIPS[n].includes(c) ? '<i></i>' : '<span></span>'; return `<div class="f f${n}" style="transform:${FACE[n]}">${h}</div>` }
  function create(count, opts = {}) {
    const el = document.createElement('div');
    el.className = 'dtray';
    el.style.setProperty('--s', (opts.size || 56) + 'px');
    if (opts.color) el.style.setProperty('--dc', opts.color);
    if (opts.pip) el.style.setProperty('--pc', opts.pip);
    el.setAttribute('role', 'img');
    const dice = [];
    for (let i = 0; i < count; i++) {
      const d = document.createElement('div'); d.className = 'd3';
      d.innerHTML = `<div class="cube">${[1, 2, 3, 4, 5, 6].map(face).join('')}</div>`;
      el.append(d); dice.push({ d, cube: d.firstChild, spins: 0 });
    }
    const orient = (x, v, extra) => { const [rx, ry] = SHOW[v]; x.cube.style.transform = `rotateX(${rx + extra * 360}deg) rotateY(${ry + extra * 360}deg) rotateZ(${extra ? (Math.random() * 20 - 10) : 0}deg)` };
    const api = {
      el,
      set(values) { values.forEach((v, i) => { const x = dice[i]; if (!x || !v) return; x.cube.style.transition = 'none'; orient(x, v, x.spins); void x.cube.offsetWidth; x.cube.style.transition = '' }); el.setAttribute('aria-label', 'Dice: ' + values.join(' and ')) },
      roll(values) {
        values.forEach((v, i) => {
          const x = dice[i]; if (!x || !v) return;
          x.spins += 2 + (Math.random() * 2 | 0);
          x.d.classList.remove('drop'); void x.d.offsetWidth; x.d.classList.add('drop');
          x.d.style.animationDelay = (i * 70) + 'ms';
          orient(x, v, x.spins);
        });
        el.setAttribute('aria-label', 'Rolled ' + values.join(' and '));
      },
    };
    api.set(Array(count).fill(1));
    return api;
  }
  return { create };
})();
