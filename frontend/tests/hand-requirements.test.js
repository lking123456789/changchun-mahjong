import {describe,it,expect,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../js/hand-requirements.js',import.meta.url),'utf8');
const requirements=()=>({
  listening:{met:false,label:'未听牌',description:'尚未形成合法听牌。普通胡牌不要求先报听。',state:'not_ready'},
  three_suits:{met:true,label:'三门',description:'已具备万、筒、条。'},
  terminals:{met:true,label:'幺九',description:'已具备幺九或字牌。'},
  pung:{met:false,label:'刻字',description:'需要刻子、三元对子、蛋，或七对豁免。'},
});
function setup(){
  const nodes=[];
  function node(){const names=new Set();const el={children:[],style:{},dataset:{},attrs:{},hidden:false,textContent:'',
    append(...children){children.forEach(child=>{child.parent=this;this.children.push(child);});},
    classList:{toggle(name,on){on?names.add(name):names.delete(name);},contains:name=>names.has(name)},
    setAttribute(key,value){this.attrs[key]=value;},removeAttribute(key){delete this.attrs[key];},
    addEventListener(type,fn){this['on'+type]=fn;},closest(){return this.hidden?this:null;},
    contains(other){while(other){if(other===this)return true;other=other.parent;}return false;},
    getBoundingClientRect(){return this.id==='player-controls'?{left:3,right:43,top:185,bottom:333,width:40,height:148}:{left:50,right:154,top:220,bottom:280,width:104,height:60};},
  };nodes.push(el);return el;}
  const controls=node();controls.id='player-controls';
  const doc={body:node(),createElement:node,getElementById:id=>nodes.find(n=>n.id===id),querySelectorAll:()=>[],addEventListener(type,fn){this['on'+type]=fn;}};
  const context=vm.createContext({document:doc,window:{addEventListener:vi.fn()},innerWidth:844,innerHeight:390,
    getComputedStyle:()=>({visibility:'visible',display:'block'}),requestAnimationFrame:vi.fn()});
  vm.runInContext(source,context);const api=context.HandRequirements;api.init();
  const state=(data=requirements(),id='me',phase='discarding')=>({phase,players:[{id}],hand_requirements:data});
  const panel=doc.getElementById('hand-requirements'),tip=doc.getElementById('hand-requirements-tip');
  return{api,doc,panel,tip,state,button:key=>panel.children.find(b=>b.dataset.requirement===key)};
}
describe('private read-only hand condition badges',()=>{
  it('renders exactly four conditions and distinguishes satisfied state without checkbox semantics',()=>{
    const e=setup();e.api.update(e.state(),'me');
    expect(e.panel.hidden).toBe(false);expect(e.panel.children).toHaveLength(4);
    expect(e.panel.children.map(n=>n.textContent)).toEqual(['未听牌','三门','幺九','刻字']);
    expect(e.button('three_suits').classList.contains('is-met')).toBe(true);
    expect(e.button('pung').classList.contains('is-met')).toBe(false);
    expect(e.panel.children.every(n=>n.attrs['aria-pressed']===undefined)).toBe(true);
  });
  it.each(['已听牌','已报听','可听牌','可胡牌'])('updates the first badge to %s instead of adding extra rows',label=>{
    const e=setup(),data=requirements();data.listening={...data.listening,met:true,label};e.api.update(e.state(data),'me');
    expect(e.button('listening').textContent).toBe(label);expect(e.panel.children).toHaveLength(4);
    expect(e.button('listening').classList.contains('is-met')).toBe(true);
  });
  it('uses server explanation on hover/focus and supports a tap without any gameplay callback',()=>{
    const e=setup();e.api.update(e.state(),'me');const button=e.button('pung');
    button.onpointerenter({pointerType:'mouse'});expect(e.tip.hidden).toBe(false);expect(e.tip.textContent).toContain('七对豁免');
    button.onpointerleave();expect(e.tip.hidden).toBe(true);
    button.onfocus();button.onclick();button.onpointerleave();expect(e.tip.hidden).toBe(false);
    e.doc.onclick({target:e.doc.body});expect(e.tip.hidden).toBe(true);
  });
  it.each([null,{}, {listening:{met:false,label:'未听牌',description:'未同步'}}])('hides incomplete data instead of inventing false conditions',data=>{
    const e=setup();e.api.update(e.state(data),'me');expect(e.panel.hidden).toBe(true);
  });
  it('hides spectators, ended hands and disconnected stale information',()=>{
    const e=setup();e.api.update(e.state(),'me');e.button('pung').onfocus();
    e.api.update(e.state(requirements(),'other'),'me');expect(e.panel.hidden).toBe(true);expect(e.tip.hidden).toBe(true);
    e.api.update(e.state(requirements(),'me','ended'),'me');expect(e.panel.hidden).toBe(true);
    e.api.update(e.state(),'me');e.api.disconnected();expect(e.panel.hidden).toBe(true);
  });
});
