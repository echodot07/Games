(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.MancalaRules=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  const side=seat=>seat===0?[0,1,2,3,4,5]:[7,8,9,10,11,12];
  const store=seat=>seat===0?6:13;
  const opposite=pit=>12-pit;
  function isLegal(state,seat,pit){return !!state&&state.phase==='play'&&!state.locked&&seat===state.turn&&side(seat).includes(pit)&&state.pits[pit]>0}
  function plan(state,seat,from,moveId){
    if(!isLegal(state,seat,from))return null;
    const before=[...state.pits],working=[...before],drops=[],count=working[from];working[from]=0;let cursor=from;
    for(let n=0;n<count;n++){do cursor=(cursor+1)%14;while(cursor===store(1-seat));working[cursor]++;drops.push({type:'STONE_MOVE',stoneId:`${moveId}-stone-${n+1}`,from,to:cursor,order:n})}
    const extraTurn=cursor===store(seat);let capture=null;
    if(!extraTurn&&side(seat).includes(cursor)&&working[cursor]===1){const across=opposite(cursor),captured=working[across];if(captured>0){capture={type:'CAPTURE',landingPit:cursor,oppositePit:across,to:store(seat),count:captured+1};working[store(seat)]+=captured+1;working[cursor]=working[across]=0}}
    const gameOver=side(0).every(i=>working[i]===0)||side(1).every(i=>working[i]===0);
    const collection=gameOver?[0,1].flatMap(owner=>side(owner).filter(pit=>working[pit]>0).map(pit=>({type:'COLLECT_PIT',seat:owner,from:pit,to:store(owner),count:working[pit]}))):[];
    return{id:moveId,seat,from,before,after:working,last:cursor,drops,capture,extraTurn,gameOver,collection,events:[{type:'PIT_SELECTED',pit:from},{type:'STONES_PICKED_UP',pit:from,count},...drops,...(capture?[{type:'CAPTURE_STARTED',...capture},{type:'CAPTURE_FINISHED',...capture}]:[]),...collection,...(gameOver?[{type:'GAME_FINISHED'}]:extraTurn?[{type:'EXTRA_TURN',seat}]:[{type:'TURN_CHANGED',seat:1-seat}])]}
  }
  function finish(state,move){
    const next={...state,pits:[...move.after],anim:null,locked:false};
    if(side(0).every(i=>next.pits[i]===0)||side(1).every(i=>next.pits[i]===0)){for(const seat of[0,1])for(const pit of side(seat)){next.pits[store(seat)]+=next.pits[pit];next.pits[pit]=0}next.phase='over';const a=next.pits[6],b=next.pits[13];next.winners=a===b?[0,1]:[a>b?0:1];next.winner=next.winners.length===1?next.winners[0]:-1;next.score=[...next.score];if(next.winner>=0)next.score[next.winner]++}else if(!move.extraTurn)next.turn=1-move.seat;return next
  }
  return{side,store,opposite,isLegal,plan,finish};
});
