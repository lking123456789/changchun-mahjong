import {describe,it,expect,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../js/game.js',import.meta.url),'utf8');
function setup(){
  const nodes=new Map();
  function tile(face){const names=new Set();return{dataset:{tile:face},attributes:{},isConnected:true,
    classList:{add:n=>names.add(n),remove:n=>names.delete(n),contains:n=>names.has(n),toggle(n,on){on?names.add(n):names.delete(n);}},setAttribute(n,v){this.attributes[n]=v;}};}
  const cards=[tile('RED'),tile('BAMBOO_2'),tile('RED')];
  const hand={dataset:{},classList:{remove:vi.fn()},querySelectorAll:()=>cards};nodes.set('my-hand',hand);
  for(const id of ['btn-discard','btn-win'])nodes.set(id,{disabled:true,classList:{toggle:vi.fn()}});
  const context=vm.createContext({URLSearchParams,setTimeout,clearTimeout,console,WebSocket:{OPEN:1},
    document:{addEventListener:vi.fn(),querySelector:()=>null,getElementById:id=>nodes.get(id)||null},
    window:{location:{protocol:'http:',host:'localhost',search:'?player=me'}}});
  vm.runInContext(source,context);
  const run=code=>vm.runInContext(code,context);
  run("myPlayerIdx=0;gameState={phase:'discarding',current_turn:0,last_drawn_tile:'RED',available_actions:['discard','win'],self_controls:{auto_play:false},players:[{id:'me',declared_ready:true,hand:{tiles:['RED','BAMBOO_2','RED']}}]};pendingActions=['discard','win'];lastDrawnTile='RED';globalThis.packets=[];ws={readyState:1,send:raw=>packets.push(JSON.parse(raw))};getSpeech=()=>({isSpeaking:()=>true,onSilent:()=>{throw Error('ready must not wait for speech')}});playDiscardEffect=()=>{};setStatus=()=>{};syncChangchunState=()=>{};");
  return{run,context,cards,nodes};
}
describe('declared-ready draw selection',()=>{
  it('selects only the latest physical copy and enables one-click discard without sending',()=>{
    const e=setup();e.run('syncReadyDrawSelection();updateActionButtons(pendingActions)');
    expect(e.cards.map(t=>t.classList.contains('selected'))).toEqual([false,false,true]);
    expect(e.nodes.get('btn-discard').disabled).toBe(false);expect(e.run('packets')).toEqual([]);
    e.run('getSpeech=()=>null;sendDiscard();sendDiscard()');
    expect(e.run('packets')).toEqual([{type:'discard',tile:'RED'}]);
  });
  it('does not allow an old identical copy to become the selected tile',()=>{
    const e=setup();e.context.old=e.cards[0];e.context.drawn=e.cards[2];e.run('syncReadyDrawSelection();selectTile("RED",old,false)');
    expect(e.run('canUseHandTileElement("RED",old)')).toBe(false);
    expect(e.run('canUseHandTileElement("RED",drawn)')).toBe(true);
    expect(e.cards.map(t=>t.classList.contains('selected'))).toEqual([false,false,true]);
  });
  it('keeps selection across repeated action messages without waiting for narration',()=>{
    const e=setup();e.run("handleActionRequired({player_idx:0,actions:['discard','win'],drawn_tile:'RED',listening_waits:['RED']});handleActionRequired({player_idx:0,actions:['discard','win'],drawn_tile:'RED'})");
    expect(e.cards.map(t=>t.classList.contains('selected'))).toEqual([false,false,true]);
    expect(e.run('gameState.listening_waits')).toEqual(['RED']);expect(e.run('packets')).toEqual([]);
  });
  it('reselects the same drawn entity on unrelated authoritative state broadcasts',()=>{
    const e=setup();
    e.run('renderBoard=()=>syncReadyDrawSelection(gameState,pendingActions);updateActionButtonsForState=()=>{};syncClaimPrompt=()=>{};refreshHandActionPreview=()=>{};getSpeech=()=>null;handleGameState({...gameState});handleGameState({...gameState})');
    expect(e.run('selectedTile')).toBe('RED');
    expect(e.cards.map(t=>t.classList.contains('selected'))).toEqual([false,false,true]);
    expect(e.nodes.get('btn-discard').disabled).toBe(false);expect(e.run('packets')).toEqual([]);
  });
  it('ignores a delayed draw packet instead of selecting the wrong face',()=>{
    const e=setup();e.run("syncReadyDrawSelection();handleActionRequired({player_idx:0,actions:['discard'],drawn_tile:'BAMBOO_2',listening_waits:['BAMBOO_2']})");
    expect(e.run('lastDrawnTile')).toBe('RED');expect(e.run('selectedTile')).toBe('RED');
    expect(e.run('gameState.listening_waits')).toBeUndefined();
  });
  it.each(["gameState.phase='winning'","gameState.phase='ended'","gameState.current_turn=1","gameState.self_controls.auto_play=true","gameState.available_actions=['win'];pendingActions=['win']"])
  ('does not preselect an unavailable discard when %s',change=>{
    const e=setup();e.run(change+';syncReadyDrawSelection()');
    expect(e.run('selectedTile')).toBeNull();expect(e.cards.some(t=>t.classList.contains('selected'))).toBe(false);
  });
});
