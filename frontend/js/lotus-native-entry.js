import {createApp,h,shallowRef,ref} from 'vue';
import MahjongTable3D from '../vendor/lianhua-native/src/components/MahjongTable3D.vue';
import PlayerSeat from '../vendor/lianhua-native/src/components/PlayerSeat.vue';
import {circleLabel} from './circle-label.js';
const code=t=>({EAST:'east',SOUTH:'south',WEST:'west',NORTH:'north',RED:'red',GREEN:'green',WHITE:'white'}[t]||t?.replace('CHARACTERS_','m').replace('CIRCLES_','p').replace('BAMBOO_','s'));
const state=shallowRef(null), revision=ref(0), ready=ref(false);
let viewer=0, serial=0, lastKey='', faces=[],lastMapped=null;
let seatAnchorKey='';
const lockedSeatPositions=new Map();
let circleText='',circleRound=null;
const host=document.createElement('div');host.id='lotus-native';host.className='game-app has-three-scene';host.dataset.tableTheme='llmAnime';document.body.prepend(host);
function mapped(s){
  const n=s.players.length, slot=i=>{const r=(i-viewer+n)%n;return n===3&&r===2?3:r;};
  const players=Array.from({length:4},(_,i)=>({name:'',avatar:'',score:0,seat:i,hand:[],concealedTileCount:0,discards:[],melds:[],eggs:[],redCount:0,drawnTileIndex:-1,absent:true}));
  s.players.forEach((p,i)=>{
    const at=slot(i),known=p.hand?.hidden!==true,hand=Array.isArray(p.hand)?p.hand:p.hand?.tiles||[];
    players[at]={name:p.display_name||p.id,avatar:'/lotus/img/llm/deepseek/llm-avatar-wenjian.png',characterId:'deepseek',playerKind:'human',
      score:s.cumulative_scores?.[p.id]??p.score??0,seat:at,hand:known?hand.map(code):[],concealedTileCount:p.hand?.count??hand.length,
      revealed:at!==0&&known&&s.phase==='ended'&&s.winner===p.id, readyDiscard:p.declared_ready?p.ready_discard_index:-1,
      discards:(s.discards?.[i]||[]).map(code),eggs:(p.eggs||[]).map(e=>({...e,tiles:e.tiles.map(code)})),
      melds:(p.melds||[]).map((tiles,k)=>{const meta=p.meld_sources?.[k]||{};return {type:tiles.includes(null)||(meta.kind==='concealed_kong'&&s.phase!=='ended')?'angang':meta.kind==='chow'?'chi':tiles.length===4?'gang':'peng',
        tile:code(tiles[0])||'white',tiles:tiles.map(t=>code(t)||'white'),from:Number.isInteger(meta.from_player)?slot(meta.from_player):undefined,added:meta.kind==='added_kong',concealed:tiles.includes(null)||(meta.kind==='concealed_kong'&&at!==0&&s.phase!=='ended')};}),
      redCount:0,drawnTileIndex:-1,declaredReady:p.declared_ready,absent:false,
      resultRole:s.phase==='ended'?(s.winner===p.id?'胡牌':s.win_discarder_idx===i?'点炮':''):''};
  });
  const key=`${s.round_number}:${s.last_discard_player}:${s.discards?.map(p=>p.length).join(',')}:${s.last_discard}`;
  if(key!==lastKey){serial++;lastKey=key;}
  const winds=Array(4).fill('');s.players.forEach((_,i)=>{winds[slot(i)]=['东','南','西','北'][i];});
  return {players,winds,current:slot(s.current_turn??0),dealer:slot(s.dealer_idx??0),
    discard:s.last_discard?{id:serial,from:slot(s.last_discard_player??0),tile:code(s.last_discard)}:null};
}
globalThis.LotusBridge={
  update(s,v){
    if(s.phase!=='ended'||circleRound!==s.round_number||!circleText){circleText=circleLabel(s);circleRound=s.round_number;}
    viewer=v;state.value=s;lastMapped=mapped(s);revision.value++;
  },
  highlightFaces(){return faces;},
  positionSeats(rects){
    const treasure=document.getElementById('treasure-panel')?.getBoundingClientRect();
    const round=host.querySelector('.lotus-native-round');
    if(treasure?.height&&round)Object.assign(round.style,{left:`${Math.round(treasure.left)}px`,top:`${Math.round(treasure.bottom)}px`,transform:'none'});
    if(!ready.value || document.body.classList.contains('lotus-loading'))return;
    const key=JSON.stringify([state.value?.room_id,state.value?.round_number,viewer,state.value?.players?.map(p=>p.id),innerWidth,innerHeight]);
    if(key!==seatAnchorKey){seatAnchorKey=key;lockedSeatPositions.clear();}
    const bounds=new Map();
    for(const r of rects){
      const b=bounds.get(r.seat)||{left:1,right:0,top:1,bottom:0};
      b.left=Math.min(b.left,r.left);b.right=Math.max(b.right,r.right);b.top=Math.min(b.top,r.top);b.bottom=Math.max(b.bottom,r.bottom);bounds.set(r.seat,b);
    }
    for(const [seat,b] of bounds)bounds.set(seat,{left:b.left*innerWidth,right:b.right*innerWidth,top:b.top*innerHeight,bottom:b.bottom*innerHeight});
    const hand=document.getElementById('my-hand')?.getBoundingClientRect();if(hand?.width)bounds.set(0,hand);
    const blocked=[...document.querySelectorAll('#player-controls,#hand-requirements')].filter(el=>!el.hidden).map(el=>el.getBoundingClientRect());
    for(const [seat,b] of bounds){
      const el=host.querySelector(`.player-seat[data-table-seat="${seat}"]`);if(!el)continue;
      const locked=lockedSeatPositions.get(seat);
      if(locked){Object.assign(el.style,locked);continue;}
      const card=el.querySelector('.avatar-wrap').getBoundingClientRect(),gap=10;
      let left=seat===3||seat===0?b.left-card.width-gap:b.right+gap;
      let top=seat===2?b.top:(b.top+b.bottom-card.height)/2;
      if(seat===2)top=b.bottom+10;
      if(seat===1){
        const peer=bounds.get(3);
        top=peer?(peer.top+peer.bottom-card.height)/2:b.top+(b.bottom-b.top)*.18-card.height/2;
        const beside=rects.filter(r=>r.seat===seat&&r.bottom*innerHeight>top&&r.top*innerHeight<top+card.height);
        left=(beside.length?Math.max(...beside.map(r=>r.right*innerWidth)):b.right)+gap;
      }
      if(seat===0){
        left=b.left;
        top=b.top-card.height-12;
      }
      left=Math.max(8,Math.min(innerWidth-card.width-8,left));top=Math.max(8,Math.min(innerHeight-card.height-8,top));
      const position={left:`${Math.round(left)}px`,top:`${Math.round(top)}px`,right:'auto',bottom:'auto',transform:'none'};
      lockedSeatPositions.set(seat,position);Object.assign(el.style,position);
    }
  },
  eggAnchor:null,
  setEggAnchor(anchor){
    if(JSON.stringify(anchor)===JSON.stringify(this.eggAnchor))return;
    this.eggAnchor=anchor;globalThis.ListeningTiles?.reposition();
  },
};
createApp({setup(){return()=>{
  if(!state.value||!lastMapped)return null;
  const s=state.value,m=lastMapped;
  return h('div',{class:'game-table-hud','data-table-theme':'llmAnime'},[
    h(MahjongTable3D,{themeName:'llmAnime',players:m.players,seatWinds:m.winds,playerCount:s.players.length,localSeat:0,currentPlayer:m.current,dealerIndex:m.dealer,
      wall:[],wallCount:s.wall_remaining??0,wallHeadDrawn:0,lastDiscard:m.discard,
      revealHands:false,openingStage:null,highlightRevision:revision.value,
      onReady(){ready.value=true;document.body.classList.add('lotus-native-ready');refreshFaces();
        requestAnimationFrame(()=>{document.body.classList.remove('lotus-loading');document.getElementById('lotus-loading').hidden=true;revision.value++;});},
      onLoadError(){document.body.classList.remove('lotus-native-ready');globalThis.lotusBootError?.();}}),
    ...m.players.filter(p=>!p.absent).map(p=>h(PlayerSeat,{player:p,themeName:'llmAnime',position:['bottom','right','top','left'][p.seat],active:m.current===p.seat,dealer:m.dealer===p.seat,nicknameOnTap:true},
      {footer:()=>p.resultRole||p.declaredReady?h('span',{class:'lotus-ready-label'},p.resultRole||'已报听'):null})),
    h('div',{class:'lotus-native-round'},`${circleText} · 余牌 ${s.wall_remaining??0}`),
  ]);
}}}).mount(host);
let pending=false;
function refreshFaces(){
  if(!ready.value)return;
  const honors={east:1,south:2,west:3,north:4,red:5,green:6,white:7};
  document.querySelectorAll('#my-hand > .tile').forEach(el=>{
    const tile=code(el.dataset.tile),file=honors[tile]?`${honors[tile]}z`:tile?.slice(1)+tile?.[0];
    const img=el.querySelector('.tile-img'),url=`/lotus/themes/llm-anime/v1/tiles/${file}.png`;
    if(img&&img.getAttribute('src')!==url)img.src=url;
  });
}
new MutationObserver(()=>{
  if(pending)return;pending=true;
  requestAnimationFrame(()=>{pending=false;refreshFaces();
    const next=[...new Set([...document.querySelectorAll('.river-inspect-match')].map(el=>code(el.dataset.tile)).filter(Boolean))];
    if(next.join()!==faces.join()){faces=next;revision.value++;}
  });
}).observe(document.querySelector('.board-wrapper'),{attributes:true,childList:true,subtree:true,attributeFilter:['class']});
// A module may finish loading after the first WebSocket snapshot.
if(globalThis.__lotusSnapshot)globalThis.LotusBridge.update(...globalThis.__lotusSnapshot);
