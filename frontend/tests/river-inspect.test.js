import {describe,it,expect,vi,afterEach} from 'vitest';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../js/river-inspect.js',import.meta.url),'utf8');
function setup() {
  const ids=new Map();
  function node(tag='div') {
    const classes=new Set();
    const el={tagName:tag.toUpperCase(),dataset:{},style:{},attributes:{},children:[],isConnected:true,parentElement:null,disabled:false,hidden:false,textContent:'',
      classList:{add:(...names)=>names.forEach(name=>classes.add(name)),remove:(...names)=>names.forEach(name=>classes.delete(name)),contains:name=>classes.has(name),toggle(name,on){on?classes.add(name):classes.delete(name);}},
      set className(value){classes.clear();value.split(' ').filter(Boolean).forEach(name=>classes.add(name));},get className(){return [...classes].join(' ');},
      setAttribute(name,value){this.attributes[name]=String(value);},getAttribute(name){return this.attributes[name]??null;},removeAttribute(name){delete this.attributes[name];},
      append(...children){children.forEach(child=>{child.parentElement=this;this.children.push(child);});},
      replaceChildren(...children){this.children.forEach(child=>{child.parentElement=null;child.isConnected=false;});this.children=[];this.append(...children);},
      addEventListener(type,listener){this['on'+type]=listener;},
      contains(other){while(other){if(other===this)return true;other=other.parentElement;}return false;},
      closest(selector){let current=this;while(current){if(selector==='.tile[data-tile]'&&current.classList.contains('tile')&&current.dataset.tile)return current;current=current.parentElement;}return null;},
      querySelectorAll(){return this.children.filter(child=>child.classList.contains('tile')&&child.dataset.tile);},
      getBoundingClientRect(){return {left:100,top:300,width:this.id==='river-inspect-tip'?180:40,height:this.id==='river-inspect-tip'?45:56};},
    };return el;
  }
  function tile(face){const el=node('span');el.className='tile';el.dataset.tile=face;const img=node('img');el.append(img);return el;}
  const body=node('body'),hand=node(),ready=node('button');ids.set('my-hand',hand);ids.set('btn-ready',ready);body.append(hand,ready);
  hand.append(tile('RED'),tile('BAMBOO_1'));
  const rivers=[['RED'],['RED','BAMBOO_1'],[],['GREEN']].map(faces=>{const pile=node();faces.forEach(face=>pile.append(tile(face)));body.append(pile);return pile;});
  const melds=[];
  const document={body,createElement:node,getElementById:id=>ids.get(id)||null,
    querySelectorAll:selector=>(selector.startsWith('.discard-pile')?rivers.flatMap(pile=>pile.children):melds).filter(el=>el.classList.contains('tile')&&el.dataset.tile),
    addEventListener(type,listener){this['on'+type]=listener;},};
  const window={addEventListener:vi.fn()};
  const context=vm.createContext({document,window,Date,innerWidth:844,innerHeight:390});vm.runInContext(source,context);
  const api=context.RiverInspect;api.init({makeTile:tile,tileName:face=>face});
  const state={room_id:'r',round_number:1,phase:'drawing',current_turn:0,claim_generation:2,
    players:[{id:'me',hand:{tiles:['RED','BAMBOO_1']},declared_ready:false},{id:'other'}],
    available_actions:['ready','draw'],ready_waits:['RED','WHITE'],discard_waits:{},
    possible_remaining_counts:{RED:1,BAMBOO_1:2,WHITE:4,GREEN:3},self_controls:{auto_play:false}};
  api.update(state,'me');
  const tip=()=>body.children.find(el=>el.id==='river-inspect-tip');
  const counts=()=>tip().children[1]?.children.map(item=>({tile:item.dataset.tile,label:item.children.at(-1).textContent}))||[];
  const matches=()=>rivers.flatMap(pile=>pile.children).filter(el=>el.classList.contains('river-inspect-match'));
  return{api,state,hand,ready,rivers,melds,document,body,tip,counts,matches,tile};
}
afterEach(()=>vi.useRealTimers());

describe('hand and ready inspection of displayed rivers',()=>{
  it('previews server-authorized waits after discarding the hovered tile and highlights those faces',()=>{
    const e=setup();e.api.update({...e.state,phase:'discarding',available_actions:['discard'],
      discard_waits:{RED:['WHITE','GREEN','WHITE']},possible_remaining_counts:{WHITE:0,GREEN:2}},'me');
    const egg=e.tile('WHITE');e.melds.push(egg);e.body.append(egg);
    e.hand.onpointerover({target:e.hand.children[0],pointerType:'mouse',buttons:0});
    expect(e.tip().children[0].textContent).toBe('打出后可胡 · 最多剩余');
    expect(e.counts()).toEqual([{tile:'WHITE',label:'最多 0 张'},{tile:'GREEN',label:'最多 2 张'}]);
    expect(e.matches().map(tile=>tile.dataset.tile)).toEqual(['GREEN']);
    expect(egg.classList.contains('river-inspect-match')).toBe(true);
    expect(e.rivers[0].children[0].classList.contains('river-inspect-match')).toBe(false);
    expect(e.hand.children[0].classList.contains('selected')).toBe(false);
  });

  it('does not subtract a hypothetical discard again when the same face is a legal wait',()=>{
    const e=setup();e.api.update({...e.state,phase:'discarding',available_actions:['discard'],
      discard_waits:{RED:['RED']},possible_remaining_counts:{RED:1}},'me');
    e.hand.onfocusin({target:e.hand.children[0]});
    expect(e.counts()).toEqual([{tile:'RED',label:'最多 1 张'}]);
  });

  it.each([{phase:'drawing'},{current_turn:1},{final_round:true},{self_controls:{auto_play:true}},
    {available_actions:[]},{players:[{id:'me',hand:{tiles:['RED','BAMBOO_1']},declared_ready:true}],last_drawn_tile:'BAMBOO_1'}])
  ('ignores stale discard waits outside a legal manual discard opportunity: %j',changes=>{
    const e=setup();e.api.update({...e.state,phase:'discarding',available_actions:['discard'],discard_waits:{RED:['WHITE']},...changes},'me');
    e.hand.onfocusin({target:e.hand.children[0]});
    expect(e.tip().children[0].textContent).toBe('牌山可能剩余');
    expect(e.counts()).toEqual([{tile:'RED',label:'最多 1 张'}]);
  });

  it.each([undefined,{}, {RED:-1}, {RED:5}, {RED:'2'}, {RED:2.5}])('does not invent remaining amounts from visible DOM when server data is %j',counts=>{
    const e=setup();e.api.update({...e.state,possible_remaining_counts:counts},'me');
    e.hand.onfocusin({target:e.hand.children[0]});
    expect(e.counts()).toEqual([{tile:'RED',label:'余量未知'}]);
    expect(e.matches()).toHaveLength(2);
  });

  it('clears a preview when actual hand contents change even if the source DOM node survives',()=>{
    const e=setup();e.hand.onfocusin({target:e.hand.children[0]});
    e.api.update({...e.state,players:[{id:'me',hand:{tiles:['RED','WHITE']}}]},'me');
    expect(e.tip().hidden).toBe(true);expect(e.matches()).toHaveLength(0);
  });

  it('refreshes authoritative remaining bounds without changing selection or sending an action',()=>{
    const e=setup();e.hand.children[0].classList.add('selected');e.hand.onfocusin({target:e.hand.children[0]});
    e.api.update({...e.state,possible_remaining_counts:{RED:0}},'me');
    expect(e.counts()).toEqual([{tile:'RED',label:'最多 0 张'}]);
    expect(e.hand.children[0].classList.contains('selected')).toBe(true);
  });

  it('highlights matching tiles in all rivers, includes the local river and preserves other classes',()=>{
    const e=setup();e.hand.children[0].classList.add('selected','action-preview-tile');
    e.rivers[0].children[0].classList.add('ready-discard','tile-winning');
    e.hand.onpointerover({target:e.hand.children[0].children[0],pointerType:'mouse',buttons:0});
    expect(e.matches()).toHaveLength(2);expect(e.counts()).toEqual([{tile:'RED',label:'最多 1 张'}]);
    expect(e.hand.children[0].classList.contains('selected')).toBe(true);
    e.hand.onpointerout({target:e.hand.children[0],relatedTarget:null});
    expect(e.matches()).toHaveLength(0);expect(e.tip().hidden).toBe(true);
    expect(e.rivers[0].children[0].classList.contains('ready-discard')).toBe(true);
    expect(e.rivers[0].children[0].classList.contains('tile-winning')).toBe(true);
    expect(e.hand.children[0].classList.contains('action-preview-tile')).toBe(true);
  });
  it('keeps a preview while the pointer moves inside the same tile',()=>{
    const e=setup(),tile=e.hand.children[0];
    e.hand.onpointerover({target:tile,pointerType:'pen'});
    e.hand.onpointerout({target:tile,relatedTarget:tile.children[0]});
    expect(e.tip().hidden).toBe(false);
  });
  it('uses only server waits and includes zero counts on ready hover',()=>{
    const e=setup();e.state.possible_remaining_counts.WHITE=0;e.ready.onpointerenter({pointerType:'mouse'});
    expect(e.counts()).toEqual([{tile:'RED',label:'最多 1 张'},{tile:'WHITE',label:'最多 0 张'}]);
    expect(e.tip().children[1].children[1].classList.contains('river-inspect-exhausted')).toBe(true);
    expect(e.matches()).toHaveLength(2);
    e.api.update({...e.state,ready_waits:[]},'me');expect(e.tip().hidden).toBe(true);
  });
  it('highlights the displayed winning-source tile but uses server counts instead of recounting DOM copies',()=>{
    const e=setup();e.hand.onfocusin({target:e.hand.children[0]});
    const source=e.tile('RED');source.classList.add('ron-discard-tile');e.rivers[2].append(source);
    const meld=e.tile('RED');e.body.append(meld);
    e.api.update({...e.state,possible_remaining_counts:{RED:0}},'me');
    expect(e.counts()).toEqual([{tile:'RED',label:'最多 0 张'}]);expect(e.matches()).toHaveLength(3);
  });
  it('includes visible meld/egg tiles including supplement copies and excludes hidden faces',()=>{
    const e=setup();
    const pong=[e.tile('RED'),e.tile('RED'),e.tile('RED')];
    const egg=[e.tile('WHITE'),e.tile('RED'),e.tile('RED')];
    const hidden=e.tile('RED');hidden.classList.add('tile-back');
    e.melds.push(...pong,...egg,hidden);e.body.append(...e.melds);
    e.state.possible_remaining_counts.RED=0;
    e.hand.onfocusin({target:e.hand.children[0]});
    expect(e.counts()).toEqual([{tile:'RED',label:'最多 0 张'}]);
    expect(pong.concat(egg).filter(tile=>tile.classList.contains('river-inspect-match'))).toHaveLength(5);
    expect(hidden.classList.contains('river-inspect-match')).toBe(false);
    expect(e.tip().children[1].children[0].title).toContain('弃牌 2 张，吃碰杠和蛋 5 张');
    expect(e.tip().children[1].children[0].title).toContain('未扣他人未公开的牌');
  });
  it('counts all four physical faces of an added kong once, without preview or treasure copies',()=>{
    const e=setup();e.state.ready_waits=['WHITE'];
    e.melds.push(...Array.from({length:4},()=>e.tile('WHITE')));e.body.append(...e.melds);
    // These copies live outside the four meld containers and river piles.
    e.body.append(e.tile('WHITE'),e.tile('WHITE'));
    e.state.possible_remaining_counts.WHITE=0;
    e.ready.onfocus();expect(e.counts()).toEqual([{tile:'WHITE',label:'最多 0 张'}]);
    e.api.clear();expect(e.melds.every(tile=>!tile.classList.contains('river-inspect-match'))).toBe(true);
  });
  it('supports keyboard focus and clears when focus leaves',()=>{
    const e=setup();expect(e.hand.children[0].getAttribute('tabindex')).toBe('0');
    e.ready.onfocus();expect(e.tip().hidden).toBe(false);
    expect(e.ready.getAttribute('aria-describedby')).toContain('river-inspect-tip');
    e.ready.onblur();expect(e.tip().hidden).toBe(true);expect(e.ready.getAttribute('aria-describedby')).toBeNull();
  });

  it('inspects the permanent owner waits without counting that duplicate tile as a public card',()=>{
    const e=setup();const root=e.document.createElement('aside');const waited=e.tile('RED');root.append(waited);e.body.append(root);
    e.api.attachListening(root);
    e.state.players[0].declared_ready=true;e.state.listening_waits=['RED'];
    e.state.phase='discarding';e.state.available_actions=['discard'];e.state.discard_waits={RED:['WHITE']};
    e.api.update(e.state,'me');root.onpointerover({target:waited,pointerType:'mouse'});
    expect(e.counts()).toEqual([{tile:'RED',label:'最多 1 张'}]);
    expect(e.matches()).toHaveLength(2);
    root.onpointerout({target:waited,relatedTarget:null});expect(e.tip().hidden).toBe(true);
    e.api.update({...e.state,listening_waits:[]},'me');root.onfocusin({target:waited});expect(e.tip().hidden).toBe(true);
  });
  it('ignores touch hover and its synthetic focus without consuming the original events',()=>{
    vi.useFakeTimers();vi.setSystemTime(1000);const e=setup();
    const preventDefault=vi.fn(),stopPropagation=vi.fn();
    e.hand.onpointerover({target:e.hand.children[0],pointerType:'touch',preventDefault,stopPropagation});
    e.hand.onfocusin({target:e.hand.children[0]});e.ready.onfocus();
    expect(e.tip().hidden).toBe(true);expect(preventDefault).not.toHaveBeenCalled();expect(stopPropagation).not.toHaveBeenCalled();
    e.document.onkeydown({key:'Tab'});e.ready.onfocus();expect(e.tip().hidden).toBe(false);
  });
  it.each([{current_turn:1},{phase:'discarding'},{round_number:2},{claim_generation:3}])('clears an active preview on context change %j',changes=>{
    const e=setup();e.hand.onfocusin({target:e.hand.children[0]});e.api.update({...e.state,...changes},'me');
    expect(e.matches()).toHaveLength(0);expect(e.tip().hidden).toBe(true);
  });
  it('clears when a source DOM tile is replaced instead of following an unrelated new card',()=>{
    const e=setup();e.hand.onfocusin({target:e.hand.children[0]});e.hand.replaceChildren(e.tile('WHITE'));e.api.update(e.state,'me');
    expect(e.tip().hidden).toBe(true);
  });
  it.each([{ready_waits:undefined},{available_actions:['draw']},{self_controls:{auto_play:true}},{current_turn:1}])('does not fabricate an unavailable ready preview %j',changes=>{
    const e=setup();e.api.update({...e.state,...changes},'me');e.ready.onpointerenter({pointerType:'mouse'});expect(e.tip().hidden).toBe(true);
  });
});
