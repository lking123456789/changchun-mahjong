// Explicit demo URL only. No WebSocket, room mutation or real score history.
export async function openEggDrawDemo(){
  const data=await fetch('fixtures/egg-draw-demo.json?v=full-process2',{cache:'no-store'}).then(r=>r.json());
  if(!data.synthetic)throw Error('Invalid synthetic fixture');
  const bar=document.createElement('div');bar.id='demo-controls';
  Object.assign(bar.style,{position:'fixed',right:'8px',top:'62px',width:'155px',maxWidth:'25vw',zIndex:2200,display:'flex',flexDirection:'column',gap:'6px',background:'#17372ded',padding:'8px',border:'1px solid #bca875',borderRadius:'7px',color:'#fff0d3',fontSize:'11px'});
  const label=document.createElement('span');label.textContent=`完整过程测试局 · ${data.events.length} 步\n牌河：${data.metadata.river_counts.join(' / ')} 张`;
  label.style.whiteSpace='pre-line';
  const replay=document.createElement('button');replay.textContent='从发牌开始播放';
  const slider=document.createElement('input');slider.type='range';slider.min='0';slider.max=String(data.frames.length-1);slider.value=slider.max;slider.setAttribute('aria-label','牌局过程进度');
  const stepLabel=document.createElement('span');
  bar.append(label,replay,slider,stepLabel);document.body.append(bar);
  const final=data.frames.at(-1);
  function showResult(){
    globalThis.RoundResult.show(final,data.result,{playerId:'demo_me',makeTileEl:globalThis.makeTileEl,canContinue:false,
      onReview:()=>globalThis.renderBoard(final),onLobby:()=>location.href='index.html'});
  }
  let position=data.frames.length-1,playing=false,timer=null;
  function display(index){position=index;slider.value=String(index);globalThis.RoundResult.clear();globalThis.handleGameState(data.frames[index]);
    const event=data.events[index];stepLabel.textContent=`${index+1}/${data.frames.length} · ${event.seat==null?'':data.frames[index].players[event.seat].display_name+' '}${event.action} · 余 ${event.wall} 张`;}
  function stop(){playing=false;clearTimeout(timer);replay.textContent='继续播放';}
  function tick(){if(!playing)return;if(position>=data.frames.length-1){stop();showResult();return;}display(position+1);timer=setTimeout(tick,350);}
  display(position);globalThis.setConnStatus?.('connected');
  replay.onclick=()=>{if(playing){stop();return;}if(position===data.frames.length-1)display(0);playing=true;replay.textContent='暂停';timer=setTimeout(tick,350);};
  slider.oninput=()=>{stop();display(Number(slider.value));};
  const next=document.createElement('button');next.textContent='下一步';next.onclick=()=>{stop();display(Math.min(position+1,data.frames.length-1));};bar.append(next);
  const end=document.createElement('button');end.textContent='查看最终牌河';end.onclick=()=>{stop();display(data.frames.length-1);};bar.append(end);
  const result=document.createElement('button');result.textContent='查看流局结算';result.onclick=showResult;bar.append(result);
}
