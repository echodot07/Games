// Illustrated table dealer. dealerSVG({style:'fantasy'|'casino', hair, glow})
function dealerSVG(o = {}) {
  const fantasy = o.style !== 'casino';
  const hair = o.hair || (fantasy ? ['#f6dd9c', '#c89b4a'] : ['#6b3a22', '#3a1d10']);
  const glow = o.glow || (fantasy ? '#b04dff' : '#ffd27a');
  const id = 'dl' + Math.random().toString(36).slice(2, 7);
  const dress = fantasy
    ? `<path d="M52 262 C 56 196 92 164 130 152 L 170 152 C 208 164 244 196 248 262 Z" fill="url(#${id}d)"/>
       <path d="M130 152 L150 196 L170 152 C 164 170 136 170 130 152 Z" fill="#f0c2a2"/>
       <path d="M122 156 L150 206 L178 156" fill="none" stroke="#f3c969" stroke-width="3"/>
       <path d="M58 214 C 64 176 96 160 122 160 C 104 176 92 196 84 226 Z" fill="#3a1c63"/><path d="M242 214 C 236 176 204 160 178 160 C 196 176 208 196 216 226 Z" fill="#3a1c63"/>
       <path d="M66 204 C 76 180 98 168 116 166" fill="none" stroke="${glow}" stroke-width="3" opacity=".9"/><path d="M234 204 C 224 180 202 168 184 166" fill="none" stroke="${glow}" stroke-width="3" opacity=".9"/>
       <circle cx="150" cy="214" r="6" fill="${glow}"/><circle cx="150" cy="214" r="10" fill="none" stroke="#f3c969" stroke-width="2"/>`
    : `<path d="M52 262 C 56 196 92 164 130 152 L 170 152 C 208 164 244 196 248 262 Z" fill="#1b1b22"/>
       <path d="M128 154 L150 262 L172 154 C 164 160 136 160 128 154 Z" fill="#f7f4ee"/>
       <path d="M150 170 L150 262" stroke="#d9d4ca" stroke-width="1.5"/><circle cx="150" cy="200" r="2.4" fill="#222"/><circle cx="150" cy="222" r="2.4" fill="#222"/><circle cx="150" cy="244" r="2.4" fill="#222"/>
       <path d="M136 160 L150 166 L136 174 Z M164 160 L150 166 L164 174 Z" fill="#c8102e"/><circle cx="150" cy="167" r="3.5" fill="#9e0c24"/>
       <path d="M118 160 L140 262 M182 160 L160 262" stroke="#2c2c36" stroke-width="3"/>`;
  const crown = fantasy ? `<path d="M126 52 L134 36 L142 48 L150 30 L158 48 L166 36 L174 52 Z" fill="#f3c969" stroke="#b8872f" stroke-width="1.5"/><circle cx="150" cy="40" r="3.2" fill="${glow}"/>` : '';
  return `<svg viewBox="0 0 300 262" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Dealer">
  <defs>
    <radialGradient id="${id}g" cx="50%" cy="45%" r="50%"><stop offset="0" stop-color="${glow}" stop-opacity=".55"/><stop offset="1" stop-color="${glow}" stop-opacity="0"/></radialGradient>
    <linearGradient id="${id}h" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${hair[0]}"/><stop offset="1" stop-color="${hair[1]}"/></linearGradient>
    <linearGradient id="${id}s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f7d3b5"/><stop offset="1" stop-color="#e2a987"/></linearGradient>
    <linearGradient id="${id}d" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6a2fb0"/><stop offset="1" stop-color="#2a124d"/></linearGradient>
  </defs>
  <ellipse cx="150" cy="130" rx="150" ry="130" fill="url(#${id}g)"/>
  <path d="M100 96 C 92 30 208 30 200 96 C 206 140 214 176 222 214 C 196 230 104 230 78 214 C 86 176 94 140 100 96 Z" fill="url(#${id}h)"/>
  <path d="M136 118 L164 118 L167 156 L133 156 Z" fill="url(#${id}s)"/>
  ${dress}
  <ellipse cx="150" cy="92" rx="31" ry="38" fill="url(#${id}s)"/>
  <path d="M117 92 C 112 48 190 44 184 92 C 178 66 160 58 146 60 C 136 70 126 78 117 92 Z" fill="url(#${id}h)"/>
  <path d="M117 86 C 110 120 112 150 104 176" stroke="url(#${id}h)" stroke-width="9" fill="none" stroke-linecap="round"/><path d="M183 86 C 190 120 188 150 196 176" stroke="url(#${id}h)" stroke-width="9" fill="none" stroke-linecap="round"/>
  ${crown}
  <path d="M129 86 q8 -5 15 -1 M157 85 q7 -4 15 1" stroke="#5a3322" stroke-width="2.2" fill="none" stroke-linecap="round"/>
  <ellipse cx="137" cy="96" rx="6" ry="4.4" fill="#fff"/><ellipse cx="163" cy="96" rx="6" ry="4.4" fill="#fff"/>
  <circle cx="137.5" cy="96.3" r="3.1" fill="${fantasy ? '#6b3fd6' : '#5a3a22'}"/><circle cx="162.5" cy="96.3" r="3.1" fill="${fantasy ? '#6b3fd6' : '#5a3a22'}"/>
  <circle cx="138.4" cy="95.3" r="1" fill="#fff"/><circle cx="163.4" cy="95.3" r="1" fill="#fff"/>
  <path d="M130 93 q7 -6 14 -1 M156 92 q7 -5 14 1" stroke="#2a1a12" stroke-width="1.8" fill="none" stroke-linecap="round"/>
  <path d="M149 101 q-2 7 2 8" stroke="#c98a6c" stroke-width="1.6" fill="none" stroke-linecap="round"/>
  <ellipse cx="129" cy="108" rx="6" ry="3.4" fill="#f08a8a" opacity=".35"/><ellipse cx="171" cy="108" rx="6" ry="3.4" fill="#f08a8a" opacity=".35"/>
  <path d="M141 115 q9 6 18 0 q-9 4 -18 0 Z" fill="#c9566a"/>
  <path d="M70 262 C 76 228 92 214 108 222 L 130 252 L 126 262 Z" fill="${fantasy ? '#3a1c63' : '#1b1b22'}"/><path d="M230 262 C 224 228 208 214 192 222 L 170 252 L 174 262 Z" fill="${fantasy ? '#3a1c63' : '#1b1b22'}"/>
  <ellipse cx="136" cy="254" rx="14" ry="8" fill="url(#${id}s)"/><ellipse cx="164" cy="254" rx="14" ry="8" fill="url(#${id}s)"/>
</svg>`;
}
