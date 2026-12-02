import {describe,it,expect,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../js/game.js',import.meta.url),'utf8');
function setup(tiles=['BAMBOO_5','BAMBOO_5','BAMBOO_5','BAMBOO_5','RED']) {
  function node(tile) {
    const classes=new Set(tile?['tile']:[]);
    return {dataset:tile?{tile}:{},children:[],disabled:false,
      classList:{add:(...names)=>names.forEach(name=>classes.add(name)),remove:(...names)=>names.forEach(name=>classes.delete(name)),contains:name=>classes.has(name),
        toggle(name,force){if(force??!classes.has(name))classes.add(name);else classes.delete(name);}},
      addEventListener(name,fn){this['on'+name]=fn;},
      querySelectorAll(selector){return this.children.filter(child=>selector===':scope > .tile'?child.classList.contains('tile'):child.classList.contains(selector.slice(1)));},
    };
  }
  const hand=node();hand.children=tiles.map(node);
  const button=node();
  const sent=[];
  const context=vm.createContext({document:{getElementById:id=>id==='my-hand'?hand:null,addEventListener:vi.fn()},
    window:{location:{protocol:'http:',host:'localhost',search:'?room=r&player=me'}},
    URLSearchParams,WebSocket:{OPEN:1},setTimeout,clearTimeout,console,sent,button});
  const run=code=>vm.runInContext(code,context);run(source);
  context.tiles=tiles;
  run(`myPlayerIdx=0; gameState={room_id:'r',round_number:1,phase:'claiming',current_turn:3,last_discard_player:3,last_discard:'BAMBOO_5',claim_generation:1,
      players:[{id:'me',hand:{tiles:[...tiles]},melds:[]}]};
    inClaimWindow=true;pendingActions=['pung','kong','chow'];
    claimPrompt={key:claimWindowKey('BAMBOO_5',gameState),tile:'BAMBOO_5',actions:pendingActions,submitted:false};
    ws={readyState:1,send:value=>sent.push(JSON.parse(value))};
    disableAllActionButtons=()=>{};playKongEffect=()=>{};getSpeech=()=>null;`);
  const highlighted=()=>hand.children.filter(tile=>tile.classList.contains('action-preview-tile'));
  return {run,hand,node,button,sent,highlighted};
}

describe('concealed hand call previews',()=>{
  it('marks exactly two physical copies for pung even if four are held, without selecting or sending',()=>{
    const e=setup();e.hand.children[4].classList.add('selected');
    expect(e.run("showHandActionPreview('pung')")).toBe(true);
    expect(e.highlighted()).toEqual(e.hand.children.slice(0,2));
    expect(e.hand.dataset.previewAction).toBe('pung');
    expect(e.hand.children[4].classList.contains('selected')).toBe(true);
    expect(e.sent).toEqual([]);
    e.run('clearHandActionPreview()');
    expect(e.highlighted()).toHaveLength(0);
    expect(e.hand.classList.contains('hand-action-preview')).toBe(false);
    expect(e.hand.children[4].classList.contains('selected')).toBe(true);
  });
  it('marks three hand copies for claimed kong',()=>{
    const e=setup();e.run("showHandActionPreview('kong')");
    expect(e.highlighted()).toEqual(e.hand.children.slice(0,3));expect(e.sent).toEqual([]);
  });
  it('marks exactly the requested two chow tiles and rejects a different pair',()=>{
    const e=setup(['BAMBOO_3','BAMBOO_4','BAMBOO_4','BAMBOO_6','BAMBOO_7']);
    expect(e.run("showHandActionPreview('chow',['BAMBOO_4','BAMBOO_6'])")).toBe(true);
    expect(e.highlighted()).toEqual([e.hand.children[1],e.hand.children[3]]);
    expect(e.run("showHandActionPreview('chow',['BAMBOO_3','BAMBOO_7'])")).toBe(false);
    expect(e.highlighted()).toHaveLength(0);
  });
  it.each(["claimPrompt.submitted=true","claimPrompt.actions=['skip']","gameState.claim_generation=2","gameState.phase='ended'","specialActionPending=true"])
  ('clears unavailable or stale previews when %s',change=>{
    const e=setup();e.run("showHandActionPreview('pung')");e.run(change);
    expect(e.run("showHandActionPreview('pung')")).toBe(false);expect(e.highlighted()).toHaveLength(0);
  });
  it('reapplies the same preview after a harmless rerender, and clears on the next response window',()=>{
    const e=setup();e.run("showHandActionPreview('pung')");
    e.hand.children=e.hand.children.map(tile=>e.node(tile.dataset.tile));
    e.run('refreshHandActionPreview()');expect(e.highlighted()).toHaveLength(2);
    e.run("gameState.claim_generation=2;claimPrompt.key=claimWindowKey('BAMBOO_5',gameState);refreshHandActionPreview()");
    expect(e.highlighted()).toHaveLength(0);
  });
  it('does not use stale DOM copies that no longer exist in the authoritative hand',()=>{
    const e=setup();e.run("gameState.players[0].hand.tiles=['BAMBOO_5','RED']");
    expect(e.run("showHandActionPreview('pung')")).toBe(false);expect(e.highlighted()).toHaveLength(0);
  });
  it('previews four concealed tiles and submits the same chosen kong tile',()=>{
    const e=setup();e.run("inClaimWindow=false;gameState.phase='discarding';gameState.current_turn=0;pendingActions=['kong'];selectedTile='RED';showHandActionPreview('kong')");
    expect(e.highlighted()).toHaveLength(4);expect(e.sent).toEqual([]);
    e.run('sendKong()');expect(e.sent).toEqual([{type:'kong',tile:'BAMBOO_5'}]);expect(e.highlighted()).toHaveLength(0);
  });
  it('previews only the added tile and retains selected-tile priority over an added kong',()=>{
    const e=setup(['RED','BAMBOO_5','BAMBOO_5','BAMBOO_5','BAMBOO_5']);
    e.run("inClaimWindow=false;gameState.phase='discarding';gameState.current_turn=0;pendingActions=['kong'];gameState.players[0].melds=[['RED','RED','RED']];showHandActionPreview('kong')");
    expect(e.highlighted()).toEqual([e.hand.children[0]]);
    e.run("selectedTile='BAMBOO_5';refreshHandActionPreview()");expect(e.highlighted()).toEqual(e.hand.children.slice(1));
    e.run('sendKong()');expect(e.sent).toEqual([{type:'kong',tile:'BAMBOO_5'}]);
  });
  it('uses server-authorized kong options for both preview and submission',()=>{
    const e=setup(['RED','BAMBOO_5','BAMBOO_5','BAMBOO_5','BAMBOO_5']);
    e.run("inClaimWindow=false;gameState.phase='discarding';gameState.current_turn=0;pendingActions=['kong'];gameState.players[0].melds=[['RED','RED','RED']];gameState.kong_options=['RED'];selectedTile='BAMBOO_5';showHandActionPreview('kong')");
    expect(e.highlighted()).toEqual([e.hand.children[0]]);
    e.run('sendKong()');expect(e.sent).toEqual([{type:'kong',tile:'RED'}]);
  });
  it('supports mouse, pen and keyboard focus but ignores touch hover and never submits',()=>{
    const e=setup();e.run("inClaimWindow=false;gameState.phase='discarding';gameState.current_turn=0;pendingActions=['kong'];bindOwnKongPreview(button)");
    e.button.onpointerenter({pointerType:'touch'});expect(e.highlighted()).toHaveLength(0);
    e.button.onpointerenter({pointerType:'mouse'});expect(e.highlighted()).toHaveLength(4);
    e.button.onpointerleave();expect(e.highlighted()).toHaveLength(0);
    e.button.onpointerenter({pointerType:'pen'});expect(e.highlighted()).toHaveLength(4);
    e.button.onblur();e.button.onfocus();expect(e.highlighted()).toHaveLength(4);
    expect(e.sent).toEqual([]);
  });
});
