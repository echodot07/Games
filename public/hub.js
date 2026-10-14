'use strict';
// Shared client for the arcade's pages: account, API calls, live notifications, reward toasts,
// party / match / tournament popups, and the site navigation.
// On game pages net.js owns the socket and forwards messages to Hub.handle().
const Hub = (() => {
  const H = {}, esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  H.esc = esc;
  let me = null, ws = null, retry = 0;
  H.me = () => me;
  H.setMe = u => { me = u };
  H.api = async (url, body, method) => {
    const opt = body === undefined && !method ? {} : { method: method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) };
    try { const r = await fetch(url, opt); const j = await r.json().catch(() => ({})); if (r.status === 401) j.login = true; if (!r.ok && !j.error) j.error = 'Something went wrong.'; return j }
    catch { return { error: 'Could not reach the server.' } }
  };
  H.load = async () => { const r = await H.api('/api/me'); if (r.user) me = r.user; return r };
  // ---- Names and avatars with cosmetics ----
  const frame = u => u && u.cos && u.cos.frame ? ' fr-' + u.cos.frame : '';
  H.avatar = (u, cls) => u && u.avatar ? `<img class="av${frame(u)} ${cls || ''}" src="${esc(u.avatar)}" alt="">` : `<span class="av${frame(u)} ${cls || ''}">${esc(((u && u.name) || '?')[0].toUpperCase())}</span>`;
  H.name = (u, extra) => `${u && u.clan ? `<span class="clanTag">${esc(u.clan)}</span>` : ''}<span class="${u && u.cos && u.cos.name ? 'nm-' + u.cos.name : ''}">${esc((u && u.name) || '')}${extra || ''}</span>${u && u.cos && u.cos.title ? `<em class="ttl">${esc(u.cos.title)}</em>` : ''}`;
  // Preview of any cosmetic on the player's own name and avatar (shop, season pass, rewards).
  H.preview = (it, u) => {
    u = u || me || { name: 'You' }; if (!it) return '';
    const av = cls => u.avatar ? `<img class="av ${cls || ''}" src="${esc(u.avatar)}" alt="">` : `<span class="av ${cls || ''}">${esc((u.name || '?')[0].toUpperCase())}</span>`;
    if (it.slot === 'name') return `${av()}<b class="nm-${esc(it.style)}">${esc(u.name)}</b>`;
    if (it.slot === 'frame') return `${av('fr-' + esc(it.style))}<b>${esc(u.name)}</b>`;
    if (it.slot === 'title') return `${av()}<b>${esc(u.name)}</b><em class="ttl">${esc(it.text)}</em>`;
    if (it.slot === 'banner') return `<span class="bnPrev bn-${esc(it.style)}">${it.emblem ? '<i>' + esc(it.emblem) + '</i>' : ''}${av()}<b>${esc(u.name)}</b></span>`;
    if (it.slot === 'token') return `<span class="tokPrev">${esc(it.emoji)}</span><span class="muted">your Monopoly piece</span>`;
    if (it.slot === 'dice') return `<span class="diePrev" style="background:${esc(it.color)}">${[1, 0, 1, 0, 1, 0, 1, 0, 1].map(k => `<i style="background:${k ? esc(it.pip) : 'transparent'}"></i>`).join('')}</span><span class="muted">your rolls</span>`;
    if (it.slot === 'victory') return `<span class="tokPrev">${(it.burst || []).map(esc).join(' ')}</span><span class="muted">when you win</span>`;
    if (it.emotes) return `<span class="tokPrev" style="font-size:1.3rem">${it.emotes.map(esc).join(' ')}</span>`;
    return `<span class="tokPrev">${esc(it.icon || '🎁')}</span>`;
  };
  // Which popups a player wants (Settings). Match, party and tournament calls always show.
  const PREF_KEY = 'hubNotify';
  H.prefs = () => { try { return Object.assign({ rewards: true, social: true }, JSON.parse(localStorage.getItem(PREF_KEY) || '{}')) } catch { return { rewards: true, social: true } } };
  H.setPrefs = p => { try { localStorage.setItem(PREF_KEY, JSON.stringify(p)) } catch { } };
  // ---- Time ----
  H.left = t => { let s = Math.max(0, Math.floor((t - Date.now()) / 1000)); const d = Math.floor(s / 86400); s -= d * 86400; const h = Math.floor(s / 3600); s -= h * 3600; const m = Math.floor(s / 60); return d ? d + 'd ' + h + 'h' : h ? h + 'h ' + m + 'm' : m + 'm ' + (s % 60) + 's' };
  H.when = t => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  // Live countdowns: <span data-until="1234567890"></span>
  setInterval(() => document.querySelectorAll('[data-until]').forEach(el => el.textContent = H.left(+el.dataset.until)), 1000);
  // ---- Toasts ----
  H.toast = text => { let el = document.getElementById('netToast'); if (!el) { el = document.createElement('div'); el.id = 'netToast'; el.setAttribute('role', 'status'); document.body.append(el) } el.textContent = text; el.hidden = false; clearTimeout(H.toast.t); H.toast.t = setTimeout(() => el.hidden = true, 2800) };
  const play = s => { try { if (typeof SFX !== 'undefined') SFX.play(s) } catch { } };
  // A richer card: icon, title, detail and optional buttons [{ label, href | on }].
  H.card = (icon, title, detail, opts = {}) => {
    let box = document.getElementById('rwStack'); if (!box) { box = document.createElement('div'); box.id = 'rwStack'; box.setAttribute('aria-live', 'polite'); document.body.append(box) }
    const el = document.createElement('div'); el.className = 'rw ' + (opts.cls || '');
    el.innerHTML = `<i>${icon}</i><div><b>${esc(title)}</b>${detail ? `<small>${esc(detail)}</small>` : ''}${(opts.buttons || []).length ? `<div class="row" style="margin-top:8px">${opts.buttons.map((b, i) => b.href ? `<a class="${i ? 'ghost' : 'primary'}" style="padding:7px 12px" href="${esc(b.href)}">${esc(b.label)}</a>` : `<button class="${i ? 'ghost' : 'primary'}" style="padding:7px 12px" data-b="${i}">${esc(b.label)}</button>`).join('')}</div>` : ''}</div><button class="rwX" aria-label="Dismiss">✕</button>`;
    el.querySelector('.rwX').onclick = () => el.remove();
    el.querySelectorAll('[data-b]').forEach(b => b.onclick = () => { opts.buttons[+b.dataset.b].on(); el.remove() });
    box.append(el); while (box.children.length > 4) box.firstChild.remove();
    setTimeout(() => el.remove(), opts.ms || 6000);
    return el;
  };
  // ---- Win celebration ----
  H.victory = (burst, who) => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const box = document.createElement('div'); box.className = 'vicBurst';
    for (let i = 0; i < 36; i++) { const s = document.createElement('span'); s.textContent = burst[i % burst.length]; s.style.left = Math.random() * 100 + '%'; s.style.animationDuration = 1.8 + Math.random() * 1.8 + 's'; s.style.animationDelay = Math.random() * .8 + 's'; box.append(s) }
    document.body.append(box); setTimeout(() => box.remove(), 4600);
    if (who) { const n = document.createElement('div'); n.className = 'vicName'; n.textContent = '🏆 ' + who + ' wins!'; document.body.append(n); setTimeout(() => n.remove(), 2700) }
  };
  // ---- Live messages ----
  const onGame = () => typeof Net !== 'undefined';
  const REWARD_TYPES = ['reward:earned', 'challenge:progress', 'achievement', 'season:levelup'], SOCIAL_TYPES = ['clan:notification', 'party:chat', 'gift'];
  H.handle = m => {
    window.dispatchEvent(new CustomEvent('hub:' + m.t, { detail: m }));
    const pr = H.prefs();
    if ((!pr.rewards && REWARD_TYPES.includes(m.t)) || (!pr.social && SOCIAL_TYPES.includes(m.t))) { if (m.t === 'reward:earned' && me && typeof m.wallet === 'number') { me.coins = m.wallet; H.paintCoins() } return true }
    switch (m.t) {
      case 'reward:earned': {
        if (m.farm) { H.card('🧊', 'Rewards paused for this matchup', m.msg, { ms: 7000 }); return true }
        if (m.held) { H.card('🛡️', 'Rewards paused', m.msg, { ms: 7000 }); return true }
        const parts = []; if (m.coins) parts.push('+' + m.coins + ' 🪙'); if (m.seasonXp) parts.push('+' + m.seasonXp + ' season XP');
        if (parts.length) H.card('🎁', 'Match rewards', parts.join(' · ') + (m.seasonLevel ? ' · Season level ' + m.seasonLevel + '!' : ''), { cls: m.coins ? 'gold' : '' });
        for (const x of m.mastery || []) H.card(x.items && x.items.length ? '🏅' : '⭐', 'Mastery level ' + x.level, (x.coins ? '+' + x.coins + ' 🪙' : '') + (x.items && x.items.length ? ' · new title unlocked' : ''), { cls: 'gold', ms: 8000 });
        if (me && typeof m.wallet === 'number') { me.coins = m.wallet; H.paintCoins() }
        if (m.coins) play('coin');
        return true;
      }
      case 'challenge:progress': for (const c of m.done || []) H.card('✅', 'Challenge complete!', c.text + ' · claim ' + c.coins + ' 🪙', { cls: 'gold', buttons: [{ label: 'Claim', href: '/hub.html#challenges' }], ms: 9000 }); play('win'); return true;
      case 'achievement': for (const a of m.list || []) H.card(a.icon, 'Achievement unlocked', a.name + (a.coins ? ' · +' + a.coins + ' 🪙' : ''), { cls: 'ach', ms: 8000 }); play('coin'); return true;
      case 'season:levelup': H.card('🎫', 'Season level ' + m.level + '!', 'New rewards are ready to claim.', { cls: 'gold', buttons: [{ label: 'Open pass', href: '/hub.html#pass' }] }); return true;
      case 'season:premium': H.card('👑', 'Premium pass unlocked', 'Thanks! Claim your premium rewards.', { cls: 'gold', buttons: [{ label: 'Open pass', href: '/hub.html#pass' }], ms: 10000 }); return true;
      case 'ranked:updated': {
        if (m.void) { H.card('⚖️', 'Match not rated', m.msg || '', { ms: 8000 }); return true }
        const d = m.profile && m.profile.division;
        H.card(m.won ? '📈' : m.draw ? '➖' : '📉', (m.won ? 'Victory' : m.draw ? 'Draw' : 'Defeat') + ' · ' + (m.delta >= 0 ? '+' : '') + m.delta + ' rating', (d ? d.icon + ' ' + d.label + ' · ' : '') + (m.profile ? m.profile.r + ' rating' : '') + (m.forfeit ? ' · by forfeit' : '') + (m.unrated ? ' · repeat matchup, not rated' : ''), { cls: m.won ? 'gold' : '', ms: 9000, buttons: [{ label: 'Play again', href: '/hub.html#ranked' }] });
        return true;
      }
      case 'matchmaking:found': {
        play('start');
        const go = () => location.href = '/games/' + m.game + '.html?room=' + m.code;
        H.card('⚔️', 'Match found!', 'vs ' + (m.opponent ? m.opponent.name : 'opponent') + (m.rating ? ' · ' + m.rating.division.label : ''), { cls: 'gold', buttons: [{ label: 'Go', on: go }], ms: 4000 });
        setTimeout(go, 1800); return true;
      }
      case 'matchmaking:status': H.card('⏳', 'Matchmaking', m.msg || ''); return true;
      case 'party:invite': H.card('🎉', (m.from ? m.from.name : 'A friend') + ' invited you to a party', 'Play together and move between games as a group.', { ms: 30000, buttons: [{ label: 'Join', on: async () => { const r = await H.api('/api/parties/join', { code: m.code }); if (r.error) H.toast(r.error); else location.href = '/hub.html#party' } }, { label: 'Not now', on: () => H.api('/api/parties/decline', { id: m.id }) }] }); play('turn'); return true;
      case 'party:launch': { const url = '/games/' + m.game + '.html?room=' + m.code; if (onGame() && Net.room && Net.room.code === m.code) return true; H.card('🚀', 'Your party is starting', 'Heading into the game…', { cls: 'gold', ms: 2500 }); setTimeout(() => location.href = url, 900); return true }
      case 'party:chat': if (!location.hash.includes('party')) H.card('💬', m.m.name, m.m.text, { ms: 4000 }); return true;
      case 'clan:notification': H.card('🛡️', 'Clan', m.text, { buttons: [{ label: 'Open', href: '/hub.html#clans' }], ms: 9000 }); return true;
      case 'tournament:started': H.card('🏆', m.cancelled ? m.name + ' was cancelled' : m.name + ' has started!', m.cancelled ? 'Not enough players checked in.' : 'Your first match is opening now.', { buttons: [{ label: 'Bracket', href: '/hub.html#tournaments/' + m.id }], ms: 10000 }); return true;
      case 'tournament:match': {
        if (m.finished) { H.card('🏆', m.name + ': you finished #' + m.place, [m.reward.coins ? '+' + m.reward.coins + ' 🪙' : '', m.reward.xp ? '+' + m.reward.xp + ' XP' : ''].filter(Boolean).join(' · '), { cls: 'gold', ms: 12000 }); return true }
        if (m.result) { H.card(m.result === 'win' ? '✅' : m.result === 'replay' ? '🔁' : '➖', m.result === 'win' ? 'You advance!' : m.result === 'replay' ? 'Draw: replay the match' : m.result === 'draw' ? 'Draw' : 'Knocked out', m.name, { buttons: m.code ? [{ label: 'Replay', href: '/games/' + m.game + '.html?room=' + m.code }] : [{ label: 'Bracket', href: '/hub.html#tournaments/' + m.id }], ms: 10000 }); return true }
        const url = '/games/' + m.game + '.html?room=' + m.code;
        if (onGame() && Net.room && Net.room.code === m.code) return true;
        H.card('⚔️', 'Tournament match ready', m.name + ' · vs ' + (m.opponent ? m.opponent.name : '') + '. Join within 5 minutes or it counts as a forfeit.', { cls: 'gold', ms: 60000, buttons: [{ label: 'Play now', href: url }] }); play('turn'); return true;
      }
      case 'gift': H.card('🎁', (m.from ? m.from.name : 'A friend') + ' sent you a gift!', m.item ? m.item.icon + ' ' + m.item.name : '', { cls: 'gold', buttons: [{ label: 'Wear it', href: '/shop.html#owned' }], ms: 10000 }); play('coin'); return true;
      case 'coins': if (me) { me.coins = m.coins; H.paintCoins() } if (!onGame()) H.card('🪙', m.why === 'purchase' ? m.n + ' coins added. Thanks!' : (m.n > 0 ? '+' : '') + m.n + ' coins', ''); return !onGame();
      case 'invite': if (onGame()) return false; H.card('🎮', m.inv.name + ' invited you to play', m.inv.game, { buttons: [{ label: 'Join', href: '/games/' + m.inv.game + '.html?room=' + m.inv.code }], ms: 30000 }); return true;
      case 'announce': H.announce(m.list || []); return true;
      case 'gift:admin': {
        if (me && typeof m.wallet === 'number') { me.coins = m.wallet; H.paintCoins() }
        const what = [m.coins ? '+' + m.coins + ' 🪙' : '', m.item ? m.item.icon + ' ' + m.item.name : ''].filter(Boolean).join(' · ');
        H.card('🎁', 'A gift from the arcade!', what + (m.message ? ' — ' + m.message : ''), { cls: 'gold', ms: 12000, buttons: m.item ? [{ label: 'See it', href: '/shop.html#owned' }] : [] }); play('coin'); return true;
      }
      case 'victory': return false;
    }
    return false;
  };
  // Announcements from admins: a banner at the top of the page. Dismissed ones stay hidden on this device.
  H.announce = list => {
    let gone = []; try { gone = JSON.parse(localStorage.getItem('annGone') || '[]') } catch { }
    const show = list.filter(a => !gone.includes(a.id)), icon = { info: '📣', event: '🎉', warning: '⚠️' };
    let bar = document.getElementById('annBar');
    if (!show.length) { if (bar) bar.remove(); return }
    if (!bar) { bar = document.createElement('div'); bar.id = 'annBar'; bar.setAttribute('role', 'status'); document.body.prepend(bar) }
    const safeLink = l => typeof l === 'string' && l.startsWith('/') && !l.startsWith('//');
    bar.innerHTML = show.map(a => `<div class="ann ${esc(a.kind)}"><i>${icon[a.kind] || '📣'}</i><span>${esc(a.text)}</span>${safeLink(a.link) ? `<a class="primary" href="${esc(a.link)}">Open</a>` : ''}<button type="button" aria-label="Dismiss" data-ann="${esc(a.id)}">✕</button></div>`).join('');
    bar.querySelectorAll('[data-ann]').forEach(b => b.onclick = () => { gone.push(b.dataset.ann); try { localStorage.setItem('annGone', JSON.stringify(gone.slice(-30))) } catch { } b.closest('.ann').remove(); if (!bar.children.length) bar.remove() });
  };
  H.paintCoins = () => document.querySelectorAll('.coinChip b, [data-coins]').forEach(el => el.textContent = (me && me.coins) || 0);
  // Socket for pages without a game (game pages already have one through net.js).
  H.connect = () => {
    if (onGame() || ws) return;
    const open = () => {
      ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
      ws.onopen = () => { retry = 0; window.dispatchEvent(new Event('hub:open')) };
      ws.onmessage = e => { let m; try { m = JSON.parse(e.data) } catch { return } H.handle(m) };
      ws.onclose = ev => { ws = null; if (ev.code === 4003) return; setTimeout(open, Math.min(10000, 800 * 2 ** retry++)); };
      H.ws = ws;
    };
    open();
  };
  H.send = m => { const s = onGame() ? null : ws; if (s && s.readyState === 1) s.send(JSON.stringify(m)) };

  // ---- Navigation ----
  const NAV = [['home', '/', '⌂', 'Home'], ['arcade', '/arcade.html', '🕹️', 'Arcade World'], ['ranked', '/hub.html#ranked', '⚔️', 'Ranked'], ['challenges', '/hub.html#challenges', '✅', 'Challenges'], ['pass', '/hub.html#pass', '🎫', 'Season Pass'], ['tournaments', '/hub.html#tournaments', '🏆', 'Tournaments'], ['party', '/hub.html#party', '🎉', 'Party'], ['clans', '/hub.html#clans', '🛡️', 'Clans'], ['leaderboards', '/hub.html#leaderboards', '📊', 'Leaderboards'], ['achievements', '/hub.html#achievements', '🏅', 'Achievements'], ['shop', '/shop.html', '🛒', 'Shop'], ['settings', '/hub.html#settings', '⚙️', 'Settings']];
  H.navHTML = active => `<nav class="siteNav" aria-label="Arcade sections">${NAV.map(([k, href, ic, label]) => `<a href="${href}" data-k="${k}"${k === active ? ' aria-current="page"' : ''}><i aria-hidden="true">${ic}</i><span>${label}</span></a>`).join('')}${me && me.admin ? `<a href="/admin.html" data-k="admin"${active === 'admin' ? ' aria-current="page"' : ''}><i aria-hidden="true">🛠️</i><span>Admin</span></a>` : ''}</nav>`;
  // Compact bottom bar for phones with a "More" sheet for everything else.
  H.mobileNav = active => {
    if (document.getElementById('hubMobile')) return;
    const main = [['home', '/', '⌂', 'Home'], ['ranked', '/hub.html#ranked', '⚔️', 'Ranked'], ['challenges', '/hub.html#challenges', '✅', 'Daily'], ['shop', '/shop.html', '🛒', 'Shop']];
    const el = document.createElement('nav'); el.id = 'hubMobile'; el.className = 'hubMobile'; el.setAttribute('aria-label', 'Main');
    el.innerHTML = main.map(([k, href, ic, label]) => `<a href="${href}"${k === active ? ' aria-current="page"' : ''}><i>${ic}</i>${label}</a>`).join('') + '<button type="button" id="hubMore" aria-expanded="false"><i>☰</i>More</button>';
    document.body.append(el); document.body.classList.add('hasHubMobile');
    el.querySelector('#hubMore').onclick = () => { const s = document.createElement('div'); s.className = 'modal-back'; s.innerHTML = `<div class="modal moreSheet" role="dialog" aria-modal="true" aria-label="All sections"><h2>All sections</h2>${H.navHTML(active)}<button class="ghost wide" id="moreClose">Close</button></div>`; document.body.append(s); s.onclick = e => { if (e.target === s || e.target.id === 'moreClose') s.remove() } };
  };
  return H;
})();
window.Hub = Hub;
