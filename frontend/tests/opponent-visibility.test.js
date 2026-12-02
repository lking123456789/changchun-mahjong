import {describe,it,expect,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../js/game.js',import.meta.url),'utf8');
const html=readFileSync(new URL('../game.html',import.meta.url),'utf8');
const override=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]).find(code=>code.includes('patchRenderOpponent'));
function setup(){
 const nodes=new Map();
 const element=()=>{const classes=new Set();const node={children:[],dataset:{},style:{setProperty:vi.fn()},
  classList:{add:(...names)=>names.forEach(n=>classes.add(n)),remove:n=>classes.delete(n),contains:n=>classes.has(n),toggle:(n,on)=>on?classes.add(n):classes.delete(n)},
  appendChild(child){child.parent=this;this.children.push(child);return child;},append(...children){children.forEach(c=>this.appendChild(c));},
  querySelectorAll(selector){return this.children.filter(child=>selector==='.tile-back'?child.classList.contains('tile-back'):child.classList.contains('tile'));},
  remove(){this.parent.children=this.parent.children.filter(child=>child!==this);},
  get innerHTML(){return '';},set innerHTML(_){this.children=[];},
  get className(){return [...classes].join(' ');},set className(value){classes.clear();value.split(' ').forEach(c=>classes.add(c));}};return node;};
 nodes.set('left-hand',element());nodes.set('left-strip',element());nodes.set('left-melds',element());
 const render=vi.fn();const document={addEventListener:vi.fn(),getElementById:id=>nodes.get(id)||null,createElement:element};
 const context=vm.createContext({document,window:{location:{protocol:'http:',host:'localhost',search:'?player=me'}},URLSearchParams,setTimeout,clearTimeout,console,MeldView:{render}});
 vm.runInContext(source,context);
 context.makeTile=(tile,options={})=>{const node=element();node.className='tile';if(options.faceDown)node.classList.add('tile-back');else node.dataset.tile=tile;return node;};
 vm.runInContext('makeTileEl=makeTile',context);vm.runInContext(override,context);
 return {nodes,render,run:code=>vm.runInContext(code,context),context};
}
const hand=['BAMBOO_1','BAMBOO_2','BAMBOO_3','RED','RED'];
function render(e,{winner=null,hidden=false,phase='ended'}={}){e.context.player={id:'other',index:3,hand:{tiles:[...hand],count:5,hidden},melds:[['WHITE','WHITE','WHITE','WHITE']],eggs:[]};e.context.state={phase,winner,winning_tile:'RED',win_ron:false,dealer_idx:0,current_turn:3,players:[{id:'me'},{id:'b'},{id:'c'},e.context.player]};e.run("window._endReveal=true;window.renderOpponent(player,3,'left',state,[])");return e.nodes.get('left-hand');}
describe('opponent hand visibility after a hand ends',()=>{
 it('keeps every opponent concealed on a draw even if an old payload contains tiles',()=>{const e=setup(),el=render(e);expect(el.querySelectorAll('.tile-back')).toHaveLength(5);expect(el.children.every(t=>!t.dataset.tile)).toBe(true);});
 it('reveals only the winning opponent and leaves public groups untouched',()=>{const e=setup(),el=render(e,{winner:'other'});expect(el.children.map(t=>t.dataset.tile)).toEqual(hand);expect(el.classList.contains('is-revealed')).toBe(true);expect(e.render.mock.calls[0][1].melds).toEqual([['WHITE','WHITE','WHITE','WHITE']]);});
 it('conceals losing opponents despite the global end reveal flag',()=>{const e=setup(),el=render(e,{winner:'b'});expect(el.querySelectorAll('.tile-back')).toHaveLength(5);expect(el.classList.contains('is-revealed')).toBe(false);});
 it('honors hidden=true and never exposes the winner from an unauthorized payload',()=>{const e=setup(),el=render(e,{winner:'other',hidden:true});expect(el.querySelectorAll('.tile-back')).toHaveLength(5);});
 it('clears cached winner faces on a draw or new hand without duplicating backs',()=>{const e=setup();render(e,{winner:'other'});let el=render(e);expect(el.children).toHaveLength(5);expect(el.querySelectorAll('.tile-back')).toHaveLength(5);el=render(e,{phase:'discarding'});expect(el.children).toHaveLength(5);expect(el.querySelectorAll('.tile-back')).toHaveLength(5);});
});
