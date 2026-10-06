'use strict';
const MAX_RECENTS=20;
const cleanGame=(game,valid)=>{game=String(game||'');return valid.has(game)?game:null};
function normalize(raw={},valid=new Set()){
  const seen=new Set(),favorites=[];
  for(const item of Array.isArray(raw.favorites)?raw.favorites:[]){
    const value=typeof item==='string'?{game:item}:item||{},game=cleanGame(value.game,valid);
    if(!game||seen.has(game))continue;seen.add(game);favorites.push({game,favoritedAt:Number(value.favoritedAt)||Date.now(),pinned:!!value.pinned});
  }
  const recent=[];seen.clear();
  for(const item of Array.isArray(raw.recent)?raw.recent:[]){
    const game=cleanGame(item&&item.game,valid);if(!game||seen.has(game))continue;seen.add(game);
    recent.push({game,at:Number(item.at)||Date.now(),mode:String(item.mode||'Casual').slice(0,32)});
  }
  return{favorites,recent:recent.sort((a,b)=>b.at-a.at).slice(0,MAX_RECENTS)};
}
function favorite(raw,game,on,valid,at=Date.now()){
  const p=normalize(raw,valid),id=cleanGame(game,valid);if(!id)throw new Error('Unknown game.');
  const old=p.favorites.find(x=>x.game===id);p.favorites=p.favorites.filter(x=>x.game!==id);
  if(on)p.favorites.push(old||{game:id,favoritedAt:at,pinned:false});return p;
}
function pin(raw,game,on,valid){const p=normalize(raw,valid),item=p.favorites.find(x=>x.game===cleanGame(game,valid));if(!item)throw new Error('Favorite the game before pinning it.');item.pinned=!!on;return p}
function reorder(raw,games,valid){const p=normalize(raw,valid),byId=new Map(p.favorites.map(x=>[x.game,x])),ordered=[];for(const id of Array.isArray(games)?games:[]){const item=byId.get(id);if(item){ordered.push(item);byId.delete(id)}}p.favorites=[...ordered,...byId.values()];return p}
function played(raw,game,mode,valid,at=Date.now()){const p=normalize(raw,valid),id=cleanGame(game,valid);if(!id)throw new Error('Unknown game.');p.recent=[{game:id,at,mode:String(mode||'Casual').slice(0,32)},...p.recent.filter(x=>x.game!==id)].slice(0,MAX_RECENTS);return p}
module.exports={MAX_RECENTS,normalize,favorite,pin,reorder,played};
