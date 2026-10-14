// Online play: login check, room lobby with join codes, and host-authoritative sync.
// The host's browser runs the game logic. Other players send actions to the host
// (Net.act) and render whatever state the host broadcasts (Net.sync).
//
// Games call Net.init({game,title,min,max,bots,extra,colors,onStart,onAction,onState,onResume,getState,redact}).
const Net = (() => {
  let ws = null, me = null, room = null, cfg = null, inGame = false, pendingStart = null, syncTimer = null, lastSync = 0, retry = 0;
  const lobbyOpts = { bots: 0 };
  let code = (new URLSearchParams(location.search).get('room') || '').toUpperCase() || null;
  // ?watch=1: admins join any room as a spectator (the server checks they are an admin).
  const watch = new URLSearchParams(location.search).has('watch');
  let quick = new URLSearchParams(location.search).has('quick'), resultArmed = true, confirmArmed = true, roundNo = 0, friendList = [], autoStartT = null;
  // Shared site client (reward toasts, party / match popups). Loaded on demand so game pages need no extra tag.
  if (typeof Hub === 'undefined') { const s = document.createElement('script'); s.src = '/hub.js'; document.head.append(s) }
  const hub = m => typeof Hub !== 'undefined' && Hub.handle(m);
  // Script errors are counted (no personal data) so broken games show up on the admin dashboard.
  let errSent = 0;
  addEventListener('error', () => { if (errSent++ < 3 && cfg) fetch('/api/telemetry/error', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ game: cfg.game }) }).catch(() => { }) });
  const N = {};
  Object.defineProperties(N, {
    me: { get: () => me },
    room: { get: () => room },
    isHost: { get: () => !!(room && me && room.host === me.id) },
    online: { get: () => !!(room && room.started) },
  });
  N.seatOf = uid => { const s = cfg && cfg.getState(); return s && s.players ? s.players.findIndex(p => p.uid === uid) : -1 };
  N.mySeat = () => me ? N.seatOf(me.id) : -1;

  N.init = async c => {
    cfg = c;
    try {
      const r = await fetch('/api/me');
      if (r.status === 401) { location.href = '/?next=' + encodeURIComponent(location.pathname + location.search); return }
      me = (await r.json()).user;
      if (typeof Hub !== 'undefined') Hub.setMe(me); else addEventListener('load', () => typeof Hub !== 'undefined' && Hub.setMe(me));
    } catch { return showLobby(true) }
    header();
    if(typeof GameFavorites!=='undefined')GameFavorites.mount(c.game,c.title);
    chatRoot(); placeChat(); measureTop();
    if (window.ResizeObserver) { const t = document.querySelector('.top'); if (t) new ResizeObserver(measureTop).observe(t) }
    connect();
  };

  function connect() {
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
    ws.onopen = () => { retry = 0; status(''); if (code) send({ t: 'join', code, game: cfg.game, watch: watch || undefined }); else if (quick) { overlay('Finding a game…'); send({ t: 'quick', game: cfg.game }) } else showLobby() };
    ws.onmessage = e => { let m; try { m = JSON.parse(e.data) } catch { return } handle(m) };
    ws.onclose = () => { status('Connection lost. Reconnecting…'); setTimeout(connect, Math.min(8000, 600 * 2 ** retry++)) };
  }
  function send(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)) }

  function handle(m) {
    if (m.t === 'room') {
      const was = room ? room.members.filter(x => x.online).length : -1;
      room = m.room; code = room.code; setUrl(code); header();
      if (was >= 0 && room.members.filter(x => x.online).length > was) SFX.play('join');
      if (!room.started) { inGame = false; showLobby(); return }
      // Nickname changed mid-game: the host updates the name in the game too.
      if (N.isHost && inGame) { const s = cfg.getState(); if (s && Array.isArray(s.players)) { let ch = false; s.players.forEach(p => { const m = p && room.members.find(x => x.id === p.uid); if (m && m.name && m.name !== p.name) { p.name = m.name; ch = true } }); if (ch) { cfg.onState(s); N.sync(true) } } }
      if (!inGame) {
        inGame = true; hideLobby(); SFX.play('start');
        if (N.isHost && pendingStart) { const p = pendingStart; pendingStart = null; cfg.onStart(p.players, Object.assign({}, p.opts, { boosts: room.boosts || {} })); N.sync(true) }
        const mine = me && room.boosts && room.boosts[me.id];
        if (mine && mine.length) setTimeout(() => toast('⚡ Boost active: ' + mine.map(id => BOOST_NAMES[id] || id).join(', ')), 900);
        else if (!N.isHost) overlay('Loading game…');
      }
      return;
    }
    if (m.t === 'state') { if (m.s) { hideLobby(); cfg.onState(m.s); watchPill(); confirmResult(m.s) } return }
    if (m.t === 'action') { if (N.isHost) cfg.onAction(N.seatOf(m.uid), m.a, m.uid); return }
    if (m.t === 'resume') { inGame = true; hideLobby(); cfg.onResume(m.state); N.sync(true); return }
    if (m.t === 'chatlog') { chatList = m.list || []; unread = 0; renderChat(); return }
    if (m.t === 'chat') { chatList.push(m.m); if (chatList.length > 60) chatList.shift(); if (cfg.onChat) cfg.onChat(m.m); gotChat(m.m); if (!(me && m.m.id === me.id)) SFX.play('chat'); return }
    if (m.t === 'quickRoom') { quick = false; if (m.code) { code = m.code; send({ t: 'join', code, game: cfg.game }) } else send({ t: 'create', game: cfg.game, friendsOnly: false }); return }
    if (m.t === 'invite') { showInvite(m.inv); return }
    if (m.t === 'progression') {
      const x=m.match||{},c=m.career||{},delta=Number(x.trophyDelta)||0;
      toast(`${x.result==='win'?'Victory':'Match complete'} · +${x.xp||25} XP · ${delta>=0?'+':''}${delta} trophies · Level ${c.level||1}`);
      if(x.result==='win'&&typeof GameFX!=='undefined')GameFX.emit('MATCH_FINISHED',{result:x.result,career:c,reward:x});
      return;
    }
    if (m.t === 'invited') { toast('Invite sent'); return }
    if (m.t === 'victory') { const who = room && room.members.find(x => x.id === m.id); if (typeof Hub !== 'undefined') Hub.victory(m.burst || ['🎉'], who && who.name); return }
    if (m.t === 'matchEnd') { matchEnd(m); return }
    if (m.t === 'reward:earned' && !m.farm && m.winCoins) { if (me) me.coins = m.wallet; coinChip() }
    if (hub(m)) return;
    if (m.t === 'coins') { if (me) me.coins = m.coins; coinChip(); toast(m.why === 'purchase' ? '🪙 ' + m.n + ' coins added. Thanks!' : m.why === 'admin' ? '🪙 ' + (m.n > 0 ? '+' : '') + m.n + ' coins' : '🪙 +' + m.n + ' coin' + (m.n > 1 ? 's' : '') + ' for the win!'); if (typeof SFX !== 'undefined') setTimeout(() => SFX.play('coin'), 400); return }
    if (m.t === 'react') { floatReact(m); return }
    if (m.t === 'redirect') { location.href = '/games/' + m.game + '.html?room=' + m.code; return }
    if (m.t === 'error') {
      toast(m.msg); SFX.play('error');
      if (m.code === 'no-room' || m.code === 'full' || m.code === 'friends-only') { code = null; room = null; setUrl(null); showLobby() }
    }
  }

  // The host reports results; everyone else's browser checks the same state and confirms what it saw.
  function confirmResult(s) {
    if (!cfg.result || N.isHost || N.mySeat() < 0) return;
    let w = null; try { w = cfg.result(s) } catch { }
    if (!w) { confirmArmed = true; return }
    if (!confirmArmed) return; confirmArmed = false;
    const P = s.players || []; send({ t: 'confirm', winners: w.map(i => P[i] && P[i].uid).filter(Boolean) });
  }
  // The server ended a ranked or tournament match (someone left).
  function matchEnd(m) {
    const won = me && (m.winners || []).includes(me.id);
    const el = lobbyEl(); el.innerHTML = `<div class="modal lobby"><div class="eyebrow">${room && room.ranked ? 'Ranked match' : room && room.tournament ? esc(room.tournament.name) : 'Match'}</div><h2>${won ? '🏆 You win!' : 'Match over'}</h2><p>${esc(m.msg || '')}</p><a class="primary wide" href="${room && room.tournament ? '/hub.html#tournaments/' + room.tournament.id : '/hub.html#ranked'}">${room && room.tournament ? 'Back to the bracket' : 'Find another match'}</a><a class="ghost wide" href="/">Main menu</a></div>`;
    inGame = false; if (typeof SFX !== 'undefined') SFX.play(won ? 'win' : 'error');
  }
  // ---- Reactions: tap an emoji and it floats up everyone's screen ----
  const REACTS = ['😂', '🔥', '😡', '👏', '😮', '❤️', '👍', '🎉'], EXTRA_REACTS = ['💀', '🤡', '🐐', '💸', '🫡', '🍿'];
  function floatReact(m) {
    const el = document.createElement('div'); el.className = 'reactFloat';
    el.style.left = (12 + Math.random() * 70) + '%';
    el.innerHTML = '<b>' + m.e + '</b><small>' + esc(m.name || '') + '</small>';
    document.body.append(el); setTimeout(() => el.remove(), 2600);
    if (typeof SFX !== 'undefined') SFX.play('pop', { gap: 120 });
  }
  // ---- Invites from friends: a card with a Join button, on any game page ----
  function showInvite(inv) {
    if (room && room.code === inv.code) return;
    let box = document.getElementById('invPops'); if (!box) { box = document.createElement('div'); box.id = 'invPops'; document.body.append(box) }
    const el = document.createElement('div'); el.className = 'invPop';
    el.innerHTML = avatar(inv) + '<div><b>' + esc(inv.name) + '</b> invited you to play <b>' + esc(GAME_NAMES[inv.game] || inv.game) + '</b></div><a class="primary" href="/games/' + inv.game + '.html?room=' + inv.code + '">Join</a><button class="ghost" aria-label="Dismiss">✕</button>';
    el.querySelector('button').onclick = () => el.remove(); box.append(el); setTimeout(() => el.remove(), 60e3);
    if (typeof SFX !== 'undefined') SFX.play('turn');
  }
  const BOOST_NAMES = { b_mono_cash: '+$500 starting cash', b_mono_jail: 'Jail-free card', b_chips: '+500 starting chips', b_trivia_5050: '50/50 lifeline', b_yz_roll: 'Bonus reroll', b_golf_pup: 'Power-up starter' };
  // Boosts a player brought into this game (seat's uid → list of boost ids).
  N.boostsOf = uid => (room && room.boosts && room.boosts[uid]) || [];
  const GAME_NAMES = { 'world-monopoly': 'World Monopoly', uno: 'Uno', ludo: 'Ludo', blackjack: 'Blackjack', holdem: "Texas Hold'em", minigolf: 'Minigolf', 'three-card': 'Three Card Poker', 'eight-ball': '8 Ball Pool', 'draw-guess': 'Draw & Guess', darts: 'Darts', 'block-baron': 'Block Baron', connect4: 'Connect 4', battleship: 'Battleship', codewords: 'Code Words', yahtzee: 'Yahtzee', trivia: 'Trivia', chess: 'Chess', checkers: 'Checkers', 'dots-boxes': 'Dots and Boxes', 'twenty-questions': '20 Questions', knockout: 'Knockout', tanks: 'Tanks', shuffleboard: 'Shuffleboard', mancala: 'Mancala' };
  // Spectators see a "Watching" tag in the header.
  function watchPill() {
    const bar = document.querySelector('.top .row'); if (!bar) return;
    let p = document.getElementById('watchPill');
    const watching = !!(room && room.started && inGame && N.mySeat() < 0);
    if (watching && !p) { p = document.createElement('span'); p.id = 'watchPill'; p.className = 'watchPill'; p.textContent = '👀 Watching'; p.title = 'You are watching this game'; bar.prepend(p) }
    if (!watching && p) p.remove();
  }

  // ---- Chat: everyone in the room (players and spectators) can talk, in the lobby and during the game ----
  let chatList = [], unread = 0, chatOpen = false, chatUI = null, peekT = null;
  N.chat = text => { text = String(text || '').trim(); if (text) send({ t: 'chat', text }) };
  function chatRoot() {
    if (chatUI || cfg.chat === false || !me) return chatUI;
    const inline = cfg.chatEl && document.getElementById(cfg.chatEl);
    const box = inline || document.createElement('div');
    box.classList.add('chatBox'); if (!inline) { box.classList.add('floating'); box.hidden = true }
    box.innerHTML = '<div class="chatHead"><b>Chat</b>' + (inline ? '' : '<button class="chatX" aria-label="Close chat">✕</button>') + '</div><div class="reacts" role="group" aria-label="Send a reaction">' + REACTS.concat(me && me.cos && me.cos.emotes ? me.cos.emotes : me && me.cos && me.cos.reacts ? EXTRA_REACTS : []).map(e => '<button type="button" class="nosfx" data-re="' + e + '" aria-label="React ' + e + '">' + e + '</button>').join('') + '</div><div class="chatMsgs" aria-live="polite"></div><form class="chatForm"><input maxlength="200" placeholder="Say something…" aria-label="Chat message" autocomplete="off"><button class="primary" aria-label="Send">➤</button></form>';
    if (!inline) {
      const btn = document.createElement('button'); btn.className = 'chatBtn'; btn.setAttribute('aria-label', 'Open chat'); btn.innerHTML = '💬<span class="chatBadge" hidden></span><span class="chatPeek" hidden></span>';
      btn.onclick = () => setOpen(!chatOpen); document.body.append(btn, box);
      box.querySelector('.chatX').onclick = () => setOpen(false);
      chatUI = { box, btn, inline: false }; btn.hidden = !room;
      wideMQ.addEventListener('change', placeChat);
    } else chatUI = { box, inline: true };
    box.querySelectorAll('[data-re]').forEach(b => b.onclick = () => send({ t: 'react', e: b.dataset.re }));
    const form = box.querySelector('form'), input = form.querySelector('input');
    form.onsubmit = e => { e.preventDefault(); N.chat(input.value); input.value = '' };
    input.addEventListener('keydown', e => e.stopPropagation());
    return chatUI;
  }
  // Wide screens get a side dock next to the game (room, players, chat).
  // Narrower screens get a chat button in the header that opens a drop-down sheet.
  const wideMQ = matchMedia('(min-width:1100px)');
  let dockEl = null, docked = false;
  function placeChat() {
    const u = chatUI; docked = !!(u && !u.inline && wideMQ.matches && room);
    if (u && !u.inline) {
      if (docked) {
        if (!dockEl) { dockEl = document.createElement('aside'); dockEl.id = 'gdock'; dockEl.className = 'gdock'; dockEl.innerHTML = '<section class="gdRoom" id="gdRoom"></section>'; document.body.append(dockEl) }
        if (u.box.parentNode !== dockEl) dockEl.append(u.box);
        u.box.classList.remove('floating'); u.box.hidden = false; u.btn.hidden = true; dockEl.hidden = false; unread = 0;
      } else {
        if (dockEl) dockEl.hidden = true;
        u.box.classList.add('floating'); if (u.box.parentNode !== document.body) document.body.append(u.box);
        const bar = document.querySelector('.top .row'); if (bar && u.btn.parentNode !== bar) { bar.prepend(u.btn); u.btn.classList.add('inHead') }
        u.btn.hidden = !room; u.box.hidden = !(room && chatOpen);
      }
      renderChat();
    }
    document.body.classList.toggle('docked', docked);
    document.documentElement.style.setProperty('--dockW', docked ? '316px' : '0px');
    renderDock();
  }
  function renderDock() {
    const el = document.getElementById('gdRoom'); if (!el || !docked || !room) return;
    el.innerHTML = `<div class="gdHead"><div><small>Room code</small><b>${room.code}</b></div><button class="ghost" id="gdCopy">Copy invite</button></div>
      <div class="gdMembers">${room.members.map(x => `<div class="gdm${x.online ? '' : ' off'}">${avatar(x)}<span class="nm">${nameHTML(x, x.id === me.id ? ' (you)' : '')}</span>${x.id === room.host ? '<b title="Host">👑</b>' : ''}<i title="${x.online ? 'Online' : 'Offline'}"></i></div>`).join('')}</div>`;
    document.getElementById('gdCopy').onclick = () => navigator.clipboard?.writeText(location.origin + location.pathname + '?room=' + room.code).then(() => toast('Invite link copied'));
  }
  // Games size themselves from --topH (header height) and --dockW (side dock width).
  function measureTop() { const t = document.querySelector('.top'); if (t) document.documentElement.style.setProperty('--topH', t.offsetHeight + 'px') }
  addEventListener('resize', measureTop);
  function setOpen(o) { chatOpen = o; const u = chatRoot(); if (!u || u.inline) return; u.box.hidden = !o; u.btn.classList.toggle('on', o); if (o) { unread = 0; u.btn.querySelector('.chatPeek').hidden = true; renderChat(); u.box.querySelector('input').focus() } else renderChat() }
  function renderChat() {
    const u = chatRoot(); if (!u) return;
    const list = u.box.querySelector('.chatMsgs'), atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    list.innerHTML = chatList.length ? chatList.map(m => `<div class="cm${me && m.id === me.id ? ' mine' : ''}">${avatar(m)}<div><b>${nameHTML(m)}</b><span>${esc(m.text)}</span></div></div>`).join('') : '<p class="muted chatEmpty">No messages yet. Say hi!</p>';
    if (atBottom || !list.dataset.seen) list.scrollTop = list.scrollHeight; list.dataset.seen = 1;
    if (!u.inline) { const b = u.btn.querySelector('.chatBadge'); b.hidden = !unread; b.textContent = unread > 9 ? '9+' : unread }
  }
  function gotChat(m) {
    const u = chatRoot(); if (!u) return;
    if (!u.inline && !docked && !chatOpen && !(me && m.id === me.id)) {
      unread++; const p = u.btn.querySelector('.chatPeek'); p.textContent = m.name + ': ' + m.text; p.hidden = false;
      clearTimeout(peekT); peekT = setTimeout(() => p.hidden = true, 4000);
    }
    renderChat();
  }

  // Send an action. The host applies it directly; others relay it to the host.
  N.act = a => {
    if (!room || !room.started) return;
    if (N.isHost) cfg.onAction(N.mySeat(), a, me.id); else send({ t: 'action', a });
  };
  // Host only: broadcast the current state (throttled to about 25 updates a second).
  N.sync = force => {
    if (!N.isHost || !room || !room.started) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(doSync, force ? 0 : Math.max(0, 40 - (Date.now() - lastSync)));
  };
  function doSync() {
    const full = cfg.getState();
    if (!full) return;
    lastSync = Date.now();
    const json = JSON.stringify(full);
    let views = null;
    if (cfg.redact) {
      views = {};
      for (const m of room.members) if (m.id !== me.id) views[m.id] = cfg.redact(JSON.parse(json), N.seatOf(m.id));
      views['*'] = cfg.redact(JSON.parse(json), -1);
    }
    send({ t: 'state', full: JSON.parse(json), views });
    // Each finished round is reported once: the result goes from 'not over' to winners (rematches count too).
    if (cfg.result) {
      let w = null; try { w = cfg.result(full) } catch { }
      if (!w) resultArmed = true;
      else if (resultArmed) { resultArmed = false; roundNo++; const P = full.players || []; send({ t: 'result', round: room.gameNo + ':' + roundNo, players: P.map(p => p && p.uid).filter(Boolean), winners: w.map(i => P[i] && P[i].uid).filter(Boolean), bots: P.filter(p => p && p.bot).length }) }
    }
  }
  N.toLobby = () => { if (N.isHost && confirm('End this game and send everyone back to the lobby?')) send({ t: 'lobby' }) };

  // ---- UI ----
  const frameCls = m => m && m.cos && m.cos.frame ? ' fr-' + m.cos.frame : '';
  const avatar = m => m.avatar ? `<img class="av${frameCls(m)}" src="${esc(m.avatar)}" alt="">` : `<span class="av${frameCls(m)}">${esc((m.name || '?')[0].toUpperCase())}</span>`;
  // A name with its color and title from the shop.
  const nameHTML = (m, extra) => `${m && m.clan ? `<span class="clanTag">${esc(m.clan)}</span>` : ''}<span class="nmc${m && m.cos && m.cos.name ? ' nm-' + m.cos.name : ''}">${esc(m.name || '')}${extra || ''}</span>${m && m.cos && m.cos.title ? `<em class="ttl">${esc(m.cos.title)}</em>` : ''}`;
  N.nameHTML = nameHTML; N.avatarHTML = m => avatar(m);
  // Cosmetics worn by a player in this room (games use this for tokens and dice).
  N.cosOf = uid => { const m = room && room.members.find(x => x.id === uid); return (m && m.cos) || {} };
  function setUrl(c) { history.replaceState(null, '', location.pathname + (c ? '?room=' + c : '')) }
  function lobbyEl() { let el = document.getElementById('netLobby'); if (!el) { el = document.createElement('div'); el.id = 'netLobby'; el.className = 'modal-back'; document.body.append(el) } return el }
  function hideLobby() { document.getElementById('netLobby')?.remove() }
  function overlay(text) { lobbyEl().innerHTML = `<div class="modal lobby"><h2>${esc(text)}</h2></div>` }

  function showLobby(offline) {
    const el = lobbyEl();
    if (offline) { el.innerHTML = `<div class="modal lobby"><h2>Can't reach the server</h2><p>Make sure the arcade server is running, then refresh.</p></div>`; return }
    if (!room) {
      el.innerHTML = `<div class="modal lobby"><div class="eyebrow">Online game</div><h2>${esc(cfg.title)}</h2><p>Create a room and share its code, or join a friend's room.</p><button class="primary wide" id="nlCreate">Create room</button><label class="check"><input type="checkbox" class="sw" id="nlFo"> 🔒 Friends only (only your friends can join)</label><div class="or">or join with a code</div><div class="row"><input id="nlCode" maxlength="6" placeholder="ABC123" autocomplete="off" aria-label="Room code"><button class="secondary" id="nlJoin">Join</button></div><a class="ghost wide" href="/">Back to menu</a></div>`;
      document.getElementById('nlCreate').onclick = () => send({ t: 'create', game: cfg.game, friendsOnly: document.getElementById('nlFo').checked });
      const join = () => { const c = document.getElementById('nlCode').value.trim().toUpperCase(); if (c.length < 4) return; code = c; send({ t: 'join', code: c, game: cfg.game }) };
      document.getElementById('nlJoin').onclick = join;
      document.getElementById('nlCode').onkeydown = e => { if (e.key === 'Enter') join() };
      return;
    }
    const fair = !!(room.ranked || room.tournament);
    if (fair) lobbyOpts.bots = 0;
    const host = N.isHost, online = room.members.filter(x => x.online && !x.spectator), bots = cfg.bots && !fair ? lobbyOpts.bots : 0, total = online.length + bots;
    const cap = Math.min(cfg.max, room.maxPlayers || cfg.max);
    const ok = total >= cfg.min && total <= cap;
    const link = location.origin + location.pathname + '?room=' + room.code;
    const why = total < cfg.min ? `Need at least ${cfg.min} player${cfg.min > 1 ? 's' : ''}${cfg.bots ? '. Invite friends or add bots.' : '. Invite friends with the code.'}` : total > cap ? `Too many players (max ${cap}).` : '';
    const keepScroll = el.querySelector('.modal')?.scrollTop || 0;
    el.innerHTML = `<div class="modal lobby${host ? ' wide' : ''}"><div class="eyebrow">${esc(cfg.title)} · Room code</div><button class="code" id="nlBig" title="Copy code">${room.code}</button>
      <div class="row" style="justify-content:center"><button class="secondary" id="nlLink">Copy invite link</button></div>
      <div class="eyebrow" style="margin-top:16px">Players · ${total} of ${cap}</div>
      ${!host && (room.friendsOnly || room.private) ? `<div class="muted" style="text-align:center;font-size:.85rem">${room.private ? '🔒 Private room (link only)' : ''}${room.friendsOnly && room.private ? ' · ' : ''}${room.friendsOnly ? '🔒 Friends only' : ''}</div>` : ''}
      ${inviteHTML()}
      ${fair ? fairBanner(host) : ''}
      <div class="members">${room.members.map(x => `<div class="member${x.online ? '' : ' off'}">${avatar(x)}<span>${nameHTML(x, x.id === me.id ? ' (you)' : '')}</span>${x.id === room.host ? '<b title="Host">👑</b>' : ''}${x.spectator ? '<small>👀 watching</small>' : ''}${x.online ? '' : '<small>offline</small>'}${friendBtn(x)}${x.id !== me.id ? `<button class="memberMenu" data-mm="${esc(x.id)}" aria-label="More for ${esc(x.name)}" title="Mute, block or report">⋯</button>` : ''}</div>`).join('')}${Array.from({ length: bots }, (_, i) => `<div class="member"><span class="av">🤖</span><span>Bot ${i + 1}</span></div>`).join('')}</div>
      ${host && fair ? `<div hidden>${cfg.extra || ''}</div><div class="msg">${why}</div>` : host ? `<div class="gs"><h3>Room settings</h3>
        ${gsRow('Maximum players', 'How many players can join the game', `<select id="nlMax">${Array.from({ length: cfg.max - cfg.min + 1 }, (_, i) => cfg.min + i).map(n => `<option value="${n}"${n === cap ? ' selected' : ''}>${n}</option>`).join('')}</select>`)}
        ${gsRow('Private room', 'Private rooms can only be joined with the room link or code. Friends won\'t see a Join button.', `<input type="checkbox" class="sw" id="nlPrivate"${room.private ? ' checked' : ''}>`)}
        ${gsRow('Friends only', 'Only the host\'s friends can join', `<input type="checkbox" class="sw" id="nlPriv"${room.friendsOnly ? ' checked' : ''}>`)}
        ${cfg.bots ? gsRow('Bots', 'Computer players fill empty seats', `<select id="nlBots">${Array.from({ length: cap }, (_, i) => `<option value="${i}"${i === bots ? ' selected' : ''}>${i}</option>`).join('')}</select>`) : ''}
        ${gsRow('Only logged-in users', 'Everyone signs in with Discord to play', '<input type="checkbox" class="sw" checked disabled>')}</div>${cfg.extra || ''}<div class="msg">${why}</div><button class="primary wide" id="nlStart"${ok ? '' : ' disabled'}>Start game</button>` : `<div class="msg">Waiting for the host to start…</div>`}
      <button class="ghost wide" id="nlLeave">Leave room</button></div>`;
    el.querySelector('.modal').scrollTop = keepScroll;
    const copy = (t, what) => navigator.clipboard?.writeText(t).then(() => toast(what + ' copied'), () => prompt('Copy this:', t));
    document.getElementById('nlBig').onclick = () => copy(room.code, 'Code');
    document.getElementById('nlLink').onclick = () => copy(link, 'Invite link');
    document.getElementById('nlLeave').onclick = () => { send({ t: 'leave' }); room = null; code = null; setUrl(null); header(); showLobby() };
    el.querySelectorAll('[data-opt]').forEach(i => { const k = i.dataset.opt; if (lobbyOpts[k] !== undefined) { if (i.type === 'checkbox') i.checked = lobbyOpts[k]; else i.value = lobbyOpts[k] } i.onchange = () => lobbyOpts[k] = i.type === 'checkbox' ? i.checked : i.value });
    el.querySelectorAll('[data-friend]').forEach(b => b.onclick = () => addFriend(b.dataset.friend));
    el.querySelectorAll('[data-mm]').forEach(b => b.onclick = () => memberMenu(room.members.find(x => x.id === b.dataset.mm)));
    if (fair) autoStart();
    el.querySelectorAll('[data-inv]').forEach(b => b.onclick = () => { send({ t: 'invite', to: b.dataset.inv }); b.disabled = true; b.textContent = 'Invited ✓' });
    if (!friendState) loadFriends();
    if (!host || fair) return;
    const pv = document.getElementById('nlPriv'); if (pv) pv.onchange = () => send({ t: 'settings', friendsOnly: pv.checked });
    const pr = document.getElementById('nlPrivate'); if (pr) pr.onchange = () => send({ t: 'settings', private: pr.checked });
    const mx = document.getElementById('nlMax'); if (mx) mx.onchange = () => { const n = +mx.value; if (lobbyOpts.bots > n - online.length) lobbyOpts.bots = Math.max(0, n - online.length); send({ t: 'settings', maxPlayers: n }) };
    if (cfg.onLobby) cfg.onLobby(el);
    const b = document.getElementById('nlBots'); if (b) b.onchange = () => { lobbyOpts.bots = +b.value; showLobby() };
    document.getElementById('nlStart').onclick = () => startGame(online, bots, el);
  }
  function startGame(online, bots, el) {
    {
      const colors = cfg.colors || COLORS;
      const players = online.map((x, i) => ({ name: x.name, uid: x.id, avatar: x.avatar, bot: false, color: colors[i % colors.length] }));
      for (let i = 0; i < bots; i++) players.push({ name: 'Bot ' + (i + 1), uid: null, bot: true, color: colors[players.length % colors.length] });
      const opts = {}; el.querySelectorAll('[data-opt]').forEach(i => opts[i.dataset.opt] = i.type === 'checkbox' ? i.checked : i.value);
      pendingStart = { players, opts };
      send({ t: 'start' });
    }
  }
  // Ranked and tournament matches: same settings for both players, no bots, and they start by themselves.
  function fairBanner(host) {
    const done = (room.ranked && room.ranked.done) || (room.tournament && room.tournament.done);
    const seats = room.seats || [], here = seats.filter(id => (room.members.find(m => m.id === id) || {}).online).length;
    const label = room.ranked ? '⚔️ Ranked match' : '🏆 ' + esc(room.tournament.name);
    if (done) return `<div class="rkBan">${label} · finished</div><a class="primary wide" href="${room.tournament ? '/hub.html#tournaments/' + room.tournament.id : '/hub.html#ranked'}">${room.tournament ? 'Back to the bracket' : 'Find another match'}</a>`;
    return `<div class="rkBan">${label} · standard rules · no boosts</div><div class="rkCount" id="rkCount">${here < seats.length ? 'Waiting for your opponent… (' + here + '/' + seats.length + ')' : 'Starting…'}</div>`;
  }
  function autoStart() {
    clearTimeout(autoStartT);
    const done = (room.ranked && room.ranked.done) || (room.tournament && room.tournament.done);
    if (!N.isHost || done || room.started || !(room.seats || []).every(id => (room.members.find(m => m.id === id) || {}).online)) return;
    let n = 3; const tick = () => { const c = document.getElementById('rkCount'); if (c) c.textContent = 'Starting in ' + n + '…'; if (n-- <= 0) { const el = lobbyEl(), online = room.members.filter(x => x.online && !x.spectator && room.seats.includes(x.id)); startGame(online, 0, el); return } autoStartT = setTimeout(tick, 1000) };
    tick();
  }
  // Mute, block or report another player.
  function memberMenu(x) {
    if (!x) return;
    const box = document.createElement('div'); box.className = 'modal-back';
    box.innerHTML = `<div class="modal" role="dialog" aria-modal="true"><h2>${esc(x.name)}</h2><div class="row" style="flex-direction:column;align-items:stretch">
      <button class="secondary" data-act="mute">🔇 Mute in chat</button><button class="secondary" data-act="block">⛔ Block (no chat, invites or gifts)</button>
      <label>Report a problem<select id="rpWhy">${['harassment', 'cheating', 'spam', 'inappropriate name', 'hate speech', 'other'].map(r => `<option>${r}</option>`).join('')}</select></label><input id="rpTxt" maxlength="300" placeholder="What happened? (optional)"><button class="danger" data-act="report">🚩 Send report</button>
      <button class="ghost" data-act="close">Close</button></div></div>`;
    document.body.append(box);
    const post = (u, b) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json()).catch(() => ({ error: 'Could not reach the server.' }));
    box.onclick = async e => {
      const a = e.target.dataset && e.target.dataset.act; if (e.target === box || a === 'close') return box.remove(); if (!a) return;
      const r = a === 'report' ? await post('/api/safety/report', { id: x.id, reason: box.querySelector('#rpWhy').value, details: box.querySelector('#rpTxt').value, room: room && room.code }) : await post('/api/safety/' + a, { id: x.id, on: true });
      toast(r.error || r.msg || (a === 'mute' ? 'Muted. You won\'t see their messages.' : 'Blocked.')); box.remove();
      if (a !== 'report' && !r.error) { chatList = chatList.filter(m => m.id !== x.id); renderChat() }
    };
  }

  // Online friends who aren't in the room yet get an Invite button in the lobby.
  function inviteHTML() {
    // Online friends first; friends on the home page get the invite there too.
    const list = friendList.filter(f => !(room && room.members.some(m => m.id === f.id))).sort((a, b) => b.online - a.online).slice(0, 8);
    if (!list.length) return '';
    return `<div class="invList"><div class="eyebrow">Invite friends</div>${list.map(f => `<div class="invRow">${avatar(f)}<span>${esc(f.name)}<small class="invSt">${f.online ? ' · in a game' : ''}</small></span><button class="secondary" data-inv="${esc(f.id)}">Invite</button></div>`).join('')}</div>`;
  }
  setInterval(() => { if (room && !room.started && document.getElementById('netLobby') && !document.hidden) loadFriends() }, 10000);
  // Friend buttons next to other players in the lobby
  let friendState = null;
  function friendBtn(x) {
    if (!friendState || x.id === me.id) return '';
    if (friendState.friends.has(x.id)) return '<small title="Friend">★ friend</small>';
    if (friendState.outgoing.has(x.id)) return '<small>request sent</small>';
    return `<button class="ghost addf" data-friend="${esc(x.id)}">${friendState.incoming.has(x.id) ? 'Accept friend' : '+ Friend'}</button>`;
  }
  async function loadFriends() {
    try {
      const f = await fetch('/api/friends').then(r => r.json());
      friendState = { friends: new Set(f.friends.map(x => x.id)), incoming: new Set(f.incoming.map(x => x.id)), outgoing: new Set(f.outgoing.map(x => x.id)) };
      friendList = f.friends || [];
      if (room && !room.started) showLobby();
    } catch { }
  }
  async function addFriend(id) {
    const r = await fetch('/api/friends/add', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) }).then(r => r.json()).catch(() => ({}));
    toast(r.msg || r.error || 'Could not send the request.');
    loadFriends();
  }

  const gsRow = (title, desc, control) => `<div class="gsRow"><div><b>${title}</b><small>${desc}</small></div>${control}</div>`;
  N.gsRow = gsRow;

  function header() {
    const brand = document.querySelector('.top .brand');
    if (brand && !brand.querySelector('.home')) brand.insertAdjacentHTML('afterbegin', '<a class="home" href="/" title="Game Night Arcade home"><img src="/logo.svg" alt="Game Night Arcade"></a>');
    if (chatUI && !chatUI.inline && !room) chatOpen = false;
    placeChat(); watchPill();
    const bar = document.querySelector('.top .row');
    if (!bar || !me) return;
    if (!document.getElementById('sfxBtn')) {
      const sb = document.createElement('button'); sb.id = 'sfxBtn'; sb.className = 'ghost sfxBtn nosfx';
      const paint = () => { sb.textContent = SFX.muted ? '🔇' : '🔊'; sb.title = SFX.muted ? 'Sound off' : 'Sound on'; sb.setAttribute('aria-label', sb.title) };
      sb.onclick = () => { SFX.muted = !SFX.muted; paint(); SFX.play('click') }; paint(); bar.prepend(sb);
    }
    coinChip();
    let chip = document.getElementById('netChip');
    if (!chip) { chip = document.createElement('button'); chip.id = 'netChip'; chip.className = 'ghost netchip'; bar.prepend(chip) }
    chip.innerHTML = (room ? `Room <b>${room.code}</b><span class="ncOn"> · ${room.members.filter(x => x.online).length} online</span>` : 'Not in a room') + ' ' + avatar(me);
    chip.onclick = () => { if (room) navigator.clipboard?.writeText(location.origin + location.pathname + '?room=' + room.code).then(() => toast('Invite link copied')) };
    const ng = document.getElementById('newGame');
    if (ng) { ng.textContent = 'Back to lobby'; ng.hidden = !(N.isHost && room && room.started); ng.onclick = N.toLobby }
  }
  function coinChip() {
    const bar = document.querySelector('.top .row'); if (!bar || !me) return;
    let c = document.getElementById('coinChip');
    if (!c) { c = document.createElement('a'); c.id = 'coinChip'; c.className = 'ghost coinChip'; c.href = '/shop.html'; c.title = 'Coins · open the shop'; bar.prepend(c) }
    c.innerHTML = '🪙 <b>' + (me.coins || 0) + '</b>';
  }
  function status(text) {
    let el = document.getElementById('netStatus');
    if (!text) { el?.remove(); return }
    if (!el) { el = document.createElement('div'); el.id = 'netStatus'; document.body.append(el) }
    el.textContent = text;
  }
  let toastT = null;
  function toast(text) {
    let el = document.getElementById('netToast');
    if (!el) { el = document.createElement('div'); el.id = 'netToast'; el.setAttribute('role', 'status'); document.body.append(el) }
    el.textContent = text; el.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(() => el.hidden = true, 2600);
  }
  N.toast = toast;
  return N;
})();
