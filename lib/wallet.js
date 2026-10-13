'use strict';
// Coins, the shop catalog, cosmetics and boosts. All prices and rewards are decided here, on the server.
// Every coin change goes through credit()/debit(), which also writes an entry to the append-only ledger.
const crypto=require('crypto');
// Wins against at least one other person pay 1 coin, or 2 for longer games.
const TWO_COIN_LIST=['world-monopoly','block-baron','holdem','chess','minigolf','ludo','codewords','draw-guess','mancala','tanks'],TWO_COIN=new Set(TWO_COIN_LIST);
const coinReward=game=>TWO_COIN.has(game)?2:1;
// Cosmetic slots: one item worn per slot.
const SLOTS=['name','frame','title','token','dice','banner','victory'];
// slot: where a cosmetic is worn (one per slot). kind 'boost' items are used up when a game starts.
// rarity: common · rare · epic · legendary. rotation: only sold while featured in the daily or weekly shop.
const CATALOG=[
  {id:'name_gold',slot:'name',name:'Gold name',desc:'Your name shines gold in chat, lobbies and leaderboards',price:15,icon:'✨',style:'gold',rarity:'common'},
  {id:'name_neon',slot:'name',name:'Neon pink name',desc:'A glowing pink name',price:15,icon:'💗',style:'neon',rarity:'common'},
  {id:'name_ice',slot:'name',name:'Ice blue name',desc:'A frosty blue name',price:15,icon:'🧊',style:'ice',rarity:'common'},
  {id:'name_rainbow',slot:'name',name:'Rainbow name',desc:'An animated rainbow name',price:40,icon:'🌈',style:'rainbow',rarity:'epic'},
  {id:'frame_gold',slot:'frame',name:'Gold frame',desc:'A gold ring around your avatar',price:20,icon:'🟡',style:'gold',rarity:'common'},
  {id:'frame_fire',slot:'frame',name:'Fire frame',desc:'A blazing orange ring',price:30,icon:'🔥',style:'fire',rarity:'rare'},
  {id:'frame_rainbow',slot:'frame',name:'Rainbow frame',desc:'A spinning rainbow ring',price:40,icon:'🌈',style:'rainbow',rarity:'epic'},
  {id:'frame_diamond',slot:'frame',name:'Diamond frame',desc:'An icy diamond ring that sparkles',price:60,icon:'💎',style:'diamond',rarity:'legendary'},
  {id:'title_gamer',slot:'title',name:'Gamer title',desc:'Shows “🎮 Gamer” next to your name',price:10,icon:'🎮',text:'🎮 Gamer',rarity:'common'},
  {id:'title_king',slot:'title',name:'King title',desc:'Shows “👑 King” next to your name',price:35,icon:'👑',text:'👑 King',rarity:'rare'},
  {id:'title_legend',slot:'title',name:'Legend title',desc:'Shows “🔥 Legend” next to your name',price:50,icon:'🔥',text:'🔥 Legend',rarity:'epic'},
  {id:'title_whale',slot:'title',name:'Whale title',desc:'Shows “💎 Whale” next to your name',price:100,icon:'💎',text:'💎 Whale',rarity:'legendary'},
  {id:'token_car',slot:'token',name:'Race car token',desc:'Your Monopoly piece becomes a race car',price:20,icon:'🚗',emoji:'🚗',rarity:'common'},
  {id:'token_hat',slot:'token',name:'Top hat token',desc:'Your Monopoly piece becomes a top hat',price:20,icon:'🎩',emoji:'🎩',rarity:'common'},
  {id:'token_dog',slot:'token',name:'Dog token',desc:'Your Monopoly piece becomes a dog',price:20,icon:'🐶',emoji:'🐶',rarity:'common'},
  {id:'token_rocket',slot:'token',name:'Rocket token',desc:'Your Monopoly piece becomes a rocket',price:25,icon:'🚀',emoji:'🚀',rarity:'rare'},
  {id:'token_dino',slot:'token',name:'Dino token',desc:'Your Monopoly piece becomes a dinosaur',price:25,icon:'🦖',emoji:'🦖',rarity:'rare'},
  {id:'token_ufo',slot:'token',name:'UFO token',desc:'Your Monopoly piece becomes a UFO',price:30,icon:'🛸',emoji:'🛸',rarity:'epic'},
  {id:'dice_gold',slot:'dice',name:'Golden dice',desc:'Your rolls use gold dice in Monopoly, Block Baron and Yahtzee',price:25,icon:'🟨',color:'#ffd34d',pip:'#5a3a00',rarity:'rare'},
  {id:'dice_ruby',slot:'dice',name:'Ruby dice',desc:'Deep red dice with white pips',price:25,icon:'🟥',color:'#d6283a',pip:'#ffffff',rarity:'rare'},
  {id:'dice_emerald',slot:'dice',name:'Emerald dice',desc:'Green gemstone dice',price:25,icon:'🟩',color:'#1f9d55',pip:'#ffffff',rarity:'rare'},
  {id:'dice_galaxy',slot:'dice',name:'Galaxy dice',desc:'Dark purple dice with starry pips',price:35,icon:'🌌',color:'#3a1f8a',pip:'#ffe27a',rarity:'epic'},
  {id:'react_pack',slot:null,name:'Reaction pack',desc:'Unlocks 💀 🤡 🐐 💸 🫡 🍿 reactions in every game',price:20,icon:'🍿',emotes:['💀','🤡','🐐','💸','🫡','🍿'],rarity:'rare'},
  // Rotation items: sold only while they are in the daily deals or the weekly featured bundle.
  {id:'name_sunset',slot:'name',rotation:true,name:'Sunset name',desc:'An orange-to-pink gradient name',price:30,icon:'🌅',style:'sunset',rarity:'rare'},
  {id:'name_toxic',slot:'name',rotation:true,name:'Toxic name',desc:'A radioactive green glow',price:30,icon:'☢️',style:'toxic',rarity:'rare'},
  {id:'name_royal',slot:'name',rotation:true,name:'Royal name',desc:'Purple and gold, fit for royalty',price:45,icon:'👑',style:'royal',rarity:'epic'},
  {id:'frame_neon',slot:'frame',rotation:true,name:'Neon frame',desc:'A buzzing cyan neon ring',price:35,icon:'💠',style:'neon',rarity:'rare'},
  {id:'frame_sakura',slot:'frame',rotation:true,name:'Sakura frame',desc:'Soft pink cherry blossom ring',price:35,icon:'🌸',style:'sakura',rarity:'rare'},
  {id:'banner_sunset',slot:'banner',rotation:true,name:'Sunset banner',desc:'A warm sunset behind your profile',price:25,icon:'🌇',style:'sunset',rarity:'common'},
  {id:'banner_ocean',slot:'banner',rotation:true,name:'Ocean banner',desc:'Deep blue waves behind your profile',price:25,icon:'🌊',style:'ocean',rarity:'common'},
  {id:'banner_retro',slot:'banner',rotation:true,name:'Retro grid banner',desc:'An 80s synthwave grid behind your profile',price:40,icon:'🕹️',style:'retro',rarity:'epic'},
  {id:'victory_fireworks',slot:'victory',rotation:true,name:'Fireworks win',desc:'Fireworks burst on everyone\'s screen when you win',price:45,icon:'🎆',style:'fireworks',burst:['🎆','🎇','✨'],rarity:'epic'},
  {id:'victory_coins',slot:'victory',rotation:true,name:'Coin rain win',desc:'Coins rain down when you win',price:35,icon:'💰',style:'coins',burst:['🪙','💰','✨'],rarity:'rare'},
  {id:'victory_hearts',slot:'victory',rotation:true,name:'Hearts win',desc:'Hearts float up when you win',price:30,icon:'💖',style:'hearts',burst:['💖','💕','💗'],rarity:'rare'},
  {id:'token_crown',slot:'token',rotation:true,name:'Crown token',desc:'Your Monopoly piece becomes a crown',price:40,icon:'👑',emoji:'👑',rarity:'epic'},
  {id:'token_ghost',slot:'token',rotation:true,name:'Ghost token',desc:'Your Monopoly piece becomes a ghost',price:30,icon:'👻',emoji:'👻',rarity:'rare'},
  {id:'dice_neon',slot:'dice',rotation:true,name:'Neon dice',desc:'Black dice with glowing cyan pips',price:35,icon:'🔷',color:'#101828',pip:'#3ef0ff',rarity:'epic'},
  {id:'emote_party',slot:null,rotation:true,name:'Party emotes',desc:'Unlocks 🥳 🕺 💃 🪩 🎊 🍕 reactions',price:25,icon:'🥳',emotes:['🥳','🕺','💃','🪩','🎊','🍕'],rarity:'rare'},
  {id:'b_mono_cash',kind:'boost',games:['world-monopoly'],name:'+$500 starting cash',desc:'Start your next casual World Monopoly game with $500 extra',price:8,icon:'💵',rarity:'common'},
  {id:'b_mono_jail',kind:'boost',games:['world-monopoly'],name:'Jail-free card',desc:'Start your next casual World Monopoly game with a get out of jail free card',price:5,icon:'🎟️',rarity:'common'},
  {id:'b_chips',kind:'boost',games:['blackjack','holdem','three-card'],name:'+500 starting chips',desc:'Start your next casual Blackjack, Hold\'em or Three Card game with 500 extra chips',price:6,icon:'🪙',rarity:'common'},
  {id:'b_trivia_5050',kind:'boost',games:['trivia'],name:'50/50 lifeline',desc:'Once in your next casual Trivia game, remove two wrong answers',price:4,icon:'🌓',rarity:'common'},
  {id:'b_yz_roll',kind:'boost',games:['yahtzee'],name:'Bonus reroll',desc:'One extra roll to use any time in your next casual Yahtzee game',price:4,icon:'🎲',rarity:'common'},
  {id:'b_golf_pup',kind:'boost',games:['minigolf'],name:'Power-up starter',desc:'Start your next casual Minigolf round holding 2 helpful power-ups',price:5,icon:'⛳',rarity:'common'},
];
const ITEMS=Object.fromEntries(CATALOG.map(x=>[x.id,x]));
// Reward-only items (season pass, mastery, streaks, tournaments) are added by other modules.
// A resolver turns an id like "s3_frame" into its item on demand.
const resolvers=[];
function register(items){for(const it of items)ITEMS[it.id]=Object.assign({reward:true},it)}
function addResolver(fn){resolvers.push(fn)}
function itemOf(id){if(typeof id!=='string')return null;if(ITEMS[id])return ITEMS[id];for(const f of resolvers){const it=f(id);if(it){ITEMS[id]=Object.assign({reward:true},it);return ITEMS[id]}}return null}
const EXTRA_REACTS=ITEMS.react_pack.emotes;
// Coin packs bought with real money (only offered when Stripe is set up).
const PACKS=[{id:'p100',coins:100,cents:99,label:'100 coins'},{id:'p550',coins:550,cents:499,label:'550 coins',tag:'+10% bonus'},{id:'p1200',coins:1200,cents:999,label:'1,200 coins',tag:'Best value'}];

// The ledger hook is set by the server: fn({uid,kind,delta,balance,ref,item}).
let ledgerFn=null;
function setLedger(fn){ledgerFn=fn}
function log(w,entry){if(ledgerFn)try{ledgerFn(Object.assign({uid:w.uid,balance:w.coins},entry))}catch{}}

function ensure(w,uid){w=w||{};const o={uid:uid||w.uid||null,coins:Math.max(0,Math.floor(w.coins||0)),
  // Unknown ids are kept (never silently delete something a player owns), they just don't render.
  owned:Array.isArray(w.owned)?[...new Set(w.owned.filter(id=>typeof id==='string'))]:[],
  equipped:Object.assign({},w.equipped),boosts:Object.assign({},w.boosts),armed:Object.assign({},w.armed),
  paid:Array.isArray(w.paid)?w.paid:[],payments:Object.assign({},w.payments),earned:w.earned||0,spent:w.spent||0,debt:Math.max(0,Math.floor(w.debt||0)),
  keys:Array.isArray(w.keys)?w.keys.slice(-300):[],history:Array.isArray(w.history)?w.history.slice(-100):[],granted:Object.assign({},w.granted)};
  return o}
// Coins in. Anything owed from a refunded purchase is paid back first.
function credit(w,n,kind,ref){n=Math.max(0,Math.floor(n));if(!n)return 0;let paid=0;if(w.debt){paid=Math.min(w.debt,n);w.debt-=paid}
  const got=n-paid;w.coins+=got;if(kind==='win'||kind==='reward')w.earned+=got;log(w,{kind,delta:got,ref,debtPaid:paid||undefined});return got}
// Coins out. Never goes below zero.
function debit(w,n,kind,ref){n=Math.max(0,Math.floor(n));if(w.coins<n)return false;w.coins-=n;if(kind==='buy'||kind==='gift')w.spent+=n;log(w,{kind,delta:-n,ref});return true}
function remember(w,key){if(!key)return;w.keys.push(key);if(w.keys.length>300)w.keys.shift()}
function pushHistory(w,h){w.history.push(Object.assign({at:Date.now()},h));if(w.history.length>100)w.history.shift()}

function award(w,game){return credit(w,coinReward(game),'win',game)}
// Buy with coins. `price` may be lower than the list price for a shop offer (the server works it out, never the client).
// `key` makes the call idempotent: retrying the same purchase never charges twice.
function buy(w,id,opts={}){const it=itemOf(id);if(!it||it.reward)return{error:'That item does not exist.'};
  if(opts.key&&w.keys.includes(opts.key))return{ok:true,dup:true,item:it};
  if(it.rotation&&!opts.offer)return{error:'That item is only sold while it is in the shop rotation.'};
  if(it.kind!=='boost'&&w.owned.includes(id))return{error:'You already own this.'};
  const price=Number.isInteger(opts.price)?opts.price:it.price;
  if(w.coins<price)return{error:'You need '+(price-w.coins)+' more coins.'};
  debit(w,price,'buy',id);remember(w,opts.key);
  if(it.kind==='boost'){w.boosts[id]=(w.boosts[id]||0)+1;if(w.armed[id]===undefined)w.armed[id]=true}
  else{w.owned.push(id);if(it.slot&&!w.equipped[it.slot])w.equipped[it.slot]=id}
  pushHistory(w,{kind:'buy',item:id,price,offer:opts.offer||null});
  return{ok:true,item:it,price}}
// A free unlock (season pass, mastery, achievements, gifts). `ref` keeps it exactly-once.
function grant(w,id,ref){const it=itemOf(id);if(!it)return{error:'Unknown item.'};
  if(ref&&w.granted[ref])return{ok:true,dup:true,item:it};if(ref)w.granted[ref]=Date.now();
  if(w.owned.includes(id))return{ok:true,already:true,item:it};
  w.owned.push(id);if(it.slot&&!w.equipped[it.slot])w.equipped[it.slot]=id;log(w,{kind:'grant',delta:0,item:id,ref});return{ok:true,item:it}}
function equip(w,slot,id){if(!SLOTS.includes(slot))return{error:'Unknown slot.'};
  if(!id){delete w.equipped[slot];return{ok:true}}
  const it=itemOf(id);if(!it||it.slot!==slot||!w.owned.includes(id))return{error:'You do not own that item.'};w.equipped[slot]=id;return{ok:true}}
function arm(w,id,on){const it=itemOf(id);if(!it||it.kind!=='boost')return{error:'Not a boost.'};w.armed[id]=!!on;return{ok:true}}
// Called when a casual game starts: uses up one of each armed boost that fits this game.
function takeBoosts(w,game){const used=[];for(const it of CATALOG)if(it.kind==='boost'&&it.games.includes(game)&&w.armed[it.id]!==false&&(w.boosts[it.id]||0)>0){w.boosts[it.id]--;used.push(it.id)}return used}
// Extra reaction emoji this player owns.
function emotesOf(w){const out=[];for(const id of (w&&w.owned)||[]){const it=itemOf(id);if(it&&it.emotes)for(const e of it.emotes)if(!out.includes(e))out.push(e)}return out}
// What other players see: the cosmetics you are wearing.
function publicCos(w){if(!w)return{};const e=w.equipped||{},g=s=>{const it=itemOf(e[s]);return it&&it.slot===s&&(w.owned||[]).includes(e[s])?it:null},c={};
  if(g('name'))c.name=g('name').style;if(g('frame'))c.frame=g('frame').style;if(g('title'))c.title=g('title').text;if(g('token'))c.token=g('token').emoji;
  if(g('dice'))c.dice={color:g('dice').color,pip:g('dice').pip};if(g('banner'))c.banner=g('banner').style;if(g('victory'))c.victory=g('victory').burst||['🎉'];
  const em=emotesOf(w);if(em.length){c.emotes=em;c.reacts=true}return c}
function creditPack(w,sessionId,packId,info={}){const p=PACKS.find(x=>x.id===packId);if(!p)return{error:'Unknown pack.'};if(w.paid.includes(sessionId))return{ok:true,dup:true,coins:0};w.paid.push(sessionId);
  w.payments[sessionId]={kind:'pack',pack:packId,coins:p.coins,cents:p.cents,pi:info.paymentIntent||null,at:Date.now(),status:'paid'};
  const got=credit(w,p.coins,'purchase',sessionId);pushHistory(w,{kind:'pack',pack:packId,coins:p.coins,ref:sessionId});return{ok:true,coins:p.coins,got}}
// A refund or chargeback takes the coins back. If they were already spent, the rest is owed and repaid from future coins.
function reversePayment(w,sessionId,status){const pay=w.payments[sessionId];if(!pay||pay.status!=='paid')return{ok:true,dup:true};pay.status=status;pay.reversedAt=Date.now();
  if(pay.kind==='pack'){const take=Math.min(w.coins,pay.coins);w.coins-=take;w.debt+=pay.coins-take;log(w,{kind:status,delta:-take,ref:sessionId,owed:pay.coins-take||undefined})}
  pushHistory(w,{kind:status,ref:sessionId});return{ok:true,payment:pay}}
// Stripe webhook signature: header "t=…,v1=…", HMAC-SHA256 of "t.payload" with the endpoint secret.
function verifyStripe(payload,header,secret,now=Date.now()){if(!header||!secret)return false;const parts=Object.fromEntries(String(header).split(',').map(x=>x.split('=')).filter(x=>x.length===2).map(([k,v])=>[k.trim(),v.trim()]));
  const sigs=String(header).split(',').filter(x=>x.trim().startsWith('v1=')).map(x=>x.trim().slice(3));const t=+parts.t;if(!t||!sigs.length||Math.abs(now/1000-t)>300)return false;
  const want=crypto.createHmac('sha256',secret).update(t+'.'+payload).digest('hex');return sigs.some(s=>s.length===want.length&&crypto.timingSafeEqual(Buffer.from(s),Buffer.from(want)))}
module.exports={TWO_COIN:TWO_COIN_LIST,SLOTS,CATALOG,ITEMS,PACKS,EXTRA_REACTS,coinReward,register,addResolver,itemOf,setLedger,ensure,credit,debit,award,buy,grant,equip,arm,takeBoosts,emotesOf,publicCos,creditPack,reversePayment,verifyStripe,pushHistory,remember};
