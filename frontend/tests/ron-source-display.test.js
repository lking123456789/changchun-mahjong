import {describe,it,expect,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../js/game.js',import.meta.url),'utf8');
function setup(viewer=0) {
  const nodes=new Map();
  function element() {
    const classes=new Set();
    const node={children:[],dataset:{},style:{},attributes:{},scrollTop:0,parentElement:null,
      classList:{add:(...names)=>names.forEach(name=>classes.add(name)),remove:(...names)=>names.forEach(name=>classes.delete(name)),contains:name=>classes.has(name),
        toggle(name,on){on??=!classes.has(name);on?classes.add(name):classes.delete(name);return on;}},
      get className(){return [...classes].join(' ');},set className(value){classes.clear();value.split(' ').filter(Boolean).forEach(name=>classes.add(name));},
      appendChild(child){child.parentElement=this;this.children.push(child);return child;},
      prepend(child){child.parentElement=this;this.children.unshift(child);},
      replaceChildren(...children){this.children=[];children.forEach(child=>this.appendChild(child));},
      remove(){this.parentElement.children=this.parentElement.children.filter(child=>child!==this);},
      querySelector(selector){return this.children.find(child=>selector.startsWith('.')&&child.classList.contains(selector.slice(1)))||null;},
      querySelectorAll(selector){return selector===':scope > .tile'?this.children.filter(child=>child.classList.contains('tile')):[];},
      set innerHTML(_){this.children=[];}, get scrollHeight(){return this.children.length*20;},
      setAttribute(name,value){this.attributes[name]=value;},
    };return node;
  }
  for(let seat=0;seat<4;seat++){
    const parent=element();parent.className='river-seat';const pile=element();parent.appendChild(pile);nodes.set(`discard-pile-${seat}`,pile);
  }
  const document={addEventListener:vi.fn(),getElementById:id=>nodes.get(id)||null,createElement:element};
  const context=vm.createContext({document,console,URLSearchParams,setTimeout,clearTimeout,window:{location:{protocol:'http:',host:'localhost',search:''}}});
  vm.runInContext(source,context);
  vm.runInContext(`myPlayerIdx=${viewer};makeTileEl=tile=>{const el=document.createElement('span');el.className='tile';el.dataset.tile=tile;return el;}`,context);
  const render=state=>{context.snapshot=state;vm.runInContext('renderCenterTable(snapshot,snapshot.discards,snapshot.players)',context);};
  return {context,nodes,render,run:code=>vm.runInContext(code,context)};
}
function fixture(){return {phase:'ended',round_number:3,win_ron:true,winning_tile:'RED',winner:'p2',win_discarder_idx:1,
  players:Array.from({length:4},(_,index)=>({id:`p${index}`,index,hand:{tiles:index===2?['BAMBOO_1','RED','RED']:['WEST']}})),
  discards:[['EAST'],['RED'],['WHITE'],['GREEN']]};}

describe('winning discard remains in front of its source on the table',()=>{
  it.each([0,1,2])('shows three-player source rivers beside the correct seat for viewer %i',viewer=>{
    const e=setup(viewer),state=fixture();state.players.pop();state.discards.pop();e.render(state);
    for(let index=0;index<3;index++) {
      const pile=e.nodes.get(`discard-pile-${index}`);
      expect(pile.parentElement.dataset.seat).toBe(['bottom','right','left'][(index-viewer+3)%3]);
      expect(pile.parentElement.hidden).toBe(false);
    }
    const unused=e.nodes.get('discard-pile-3');expect(unused.parentElement.hidden).toBe(true);expect(unused.children).toHaveLength(0);
    expect(e.nodes.get('discard-pile-1').querySelectorAll(':scope > .tile').filter(tile=>tile.classList.contains('ron-discard-tile'))).toHaveLength(1);
    e.render(fixture());expect(unused.parentElement.hidden).toBe(false);
    expect(unused.querySelectorAll(':scope > .tile')).toHaveLength(1);
  });
  it.each(['通宝胡','摸宝胡'])('reveals the known treasure of an ended %s without changing the source state',winType=>{
    const e=setup(),state={...fixture(),win_ron:false,win_type:winType,treasure:{expired_tiles:['GREEN'],active_tile:null,indicator_count:2}};
    e.context.snapshot=state;
    expect(e.run('tableTreasure(snapshot)')).toEqual({expired_tiles:['GREEN'],active_tile:'RED',indicator_count:2});
    expect(state.treasure.active_tile).toBeNull();
    state.phase='winning';expect(e.run('tableTreasure(snapshot).active_tile')).toBeNull();
  });

  it('does not invent treasure history or infer a non-bao indicator from a normal winning tile',()=>{
    const e=setup();e.context.snapshot={...fixture(),win_type:'点炮胡',treasure:{expired_tiles:[],active_tile:null,indicator_count:1}};
    expect(e.run('tableTreasure(snapshot).active_tile')).toBeNull();
    e.context.snapshot={...fixture(),win_type:'通宝胡',treasure:undefined};
    expect(e.run('tableTreasure(snapshot)')).toEqual({expired_tiles:null,active_tile:'RED'});
  });

  it('moves exactly one display copy without modifying any real hand or discard',()=>{
    const e=setup(),state=fixture(),original=structuredClone(state);e.context.snapshot=state;
    expect(e.run('tableHandTiles(snapshot.players[2],snapshot)')).toEqual(['BAMBOO_1','RED']);
    expect(e.run('tableHandTiles(snapshot.players[1],snapshot)')).toEqual(['WEST']);
    e.render(state);e.render(state);
    const tiles=e.nodes.get('discard-pile-1').querySelectorAll(':scope > .tile');
    expect(tiles.map(tile=>tile.dataset.tile)).toEqual(['RED','RED']);
    expect(tiles.map(tile=>tile.classList.contains('ron-discard-tile'))).toEqual([false,true]);
    expect(tiles[1].title).toContain('p1点炮');
    expect(state).toEqual(original);
  });

  it.each([0,1,2,3])('places the source correctly for viewer seat %i',viewer=>{
    const e=setup(viewer);e.render(fixture());
    const source=e.nodes.get('discard-pile-1');
    expect(source.parentElement.dataset.seat).toBe(['bottom','right','top','left'][(1-viewer+4)%4]);
    for(let index=0;index<4;index++) {
      expect(e.nodes.get(`discard-pile-${index}`).querySelectorAll(':scope > .tile').filter(tile=>tile.classList.contains('ron-discard-tile')).length).toBe(index===1?1:0);
    }
  });

  it('shows the newest source tile on a long river without resetting subsequent review scrolling',()=>{
    const e=setup(),state=fixture();state.discards[1]=Array(26).fill('BAMBOO_1');e.render(state);
    const pile=e.nodes.get('discard-pile-1');expect(pile.scrollTop).toBe(pile.scrollHeight);
    pile.scrollTop=20;e.render(state);expect(pile.scrollTop).toBe(20);
    state.discards[1].push('GREEN');e.render(state);expect(pile.scrollTop).toBe(pile.scrollHeight);
  });

  it('clears the extra tile and highlight when the next hand begins',()=>{
    const e=setup(),state=fixture();e.render(state);
    state.phase='discarding';state.round_number=4;e.render(state);
    const tiles=e.nodes.get('discard-pile-1').querySelectorAll(':scope > .tile');
    expect(tiles).toHaveLength(1);expect(tiles[0].classList.contains('tile-winning')).toBe(false);
    expect(e.run('tableHandTiles(snapshot.players[2],snapshot)')).toEqual(['BAMBOO_1','RED','RED']);
  });

  it.each([
    {win_ron:false},{win_ron:null},{winner:null},{win_discarder_idx:9},{win_discarder_idx:2},{phase:'winning'},
  ])('does not move self-draw, pending or invalid-source tiles: %j',changes=>{
    const e=setup(),state={...fixture(),...changes};e.render(state);
    expect(e.nodes.get('discard-pile-1').querySelectorAll(':scope > .tile')).toHaveLength(1);
    expect(e.run('tableRonSource(snapshot)')).toBeNull();
    expect(e.run('tableHandTiles(snapshot.players[2],snapshot)')).toEqual(['BAMBOO_1','RED','RED']);
  });
});
