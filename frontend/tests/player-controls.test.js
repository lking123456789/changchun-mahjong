import {afterEach,describe,it,expect,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../js/player-controls.js',import.meta.url),'utf8');
const gameSource=readFileSync(new URL('../js/game.js',import.meta.url),'utf8');
const defaults={skip_chow:false,skip_pung:false,skip_kong:false,auto_play:false};
function setup(){
  vi.useFakeTimers();
  const nodes=[];
  const element=()=>{const value={children:[],dataset:{},attributes:{},hidden:false,disabled:false,
    append(...children){this.children.push(...children);},setAttribute(key,value){this.attributes[key]=value;},
    addEventListener(event,fn){this['on'+event]=fn;},classList:{remove:vi.fn(),add:vi.fn(),toggle:vi.fn()},
    querySelectorAll:()=>[],replaceChildren(){this.children=[];}};nodes.push(value);return value;};
  const document={body:element(),createElement:element,getElementById:id=>nodes.find(node=>node.id===id)||null,addEventListener:vi.fn()};
  const context=vm.createContext({document,setTimeout,clearTimeout,console,URLSearchParams,WebSocket:{OPEN:1},window:{location:{protocol:'http:',host:'localhost',search:'?room=r&player=me'}}});
  vm.runInContext(source,context);
  const send=vi.fn(()=>true);context.PlayerControls.init({send});
  const api=context.PlayerControls;
  const button=key=>nodes.find(node=>node.dataset.control===key);
  const state=(controls=defaults,id='me')=>({phase:'discarding',players:[{id}],self_controls:controls});
  const sync=controls=>{api.setConnected(true);api.update(state(controls),'me');};
  return {api,send,button,nodes,document,context,state,sync};
}
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();});

describe('personal assistance controls',()=>{
  it('hides unavailable controls and spectators until a private server snapshot is known',()=>{
    const e=setup();e.api.update(e.state(null),'me');expect(e.document.getElementById('player-controls').hidden).toBe(true);
    e.api.update(e.state(defaults,'someone-else'),'me');expect(e.document.getElementById('player-controls').hidden).toBe(true);
    e.sync(defaults);expect(e.document.getElementById('player-controls').hidden).toBe(false);
  });
  it('sends one patch without optimistically showing it on, and confirms only server values',()=>{
    const e=setup();e.sync(defaults);const button=e.button('skip_chow');button.onclick();button.onclick();
    expect(e.send).toHaveBeenCalledTimes(1);expect(e.send).toHaveBeenCalledWith({skip_chow:true});
    expect(button.attributes['aria-pressed']).toBe('false');expect(button.disabled).toBe(true);
    e.api.acknowledge({...defaults,skip_chow:true});
    expect(button.attributes['aria-pressed']).toBe('true');expect(button.disabled).toBe(false);
    button.onclick();expect(e.send).toHaveBeenLastCalledWith({skip_chow:false});
  });
  it('keeps a confirmed value on an unrelated old snapshot while awaiting the acknowledgement',()=>{
    const e=setup();e.sync(defaults);e.button('skip_pung').onclick();e.api.update(e.state(defaults),'me');
    expect(e.button('skip_pung').disabled).toBe(true);expect(e.button('skip_pung').attributes['aria-pressed']).toBe('false');
    e.api.acknowledge({...defaults,skip_pung:true});expect(e.button('skip_pung').disabled).toBe(false);
  });
  it('shows failure without changing the setting and permits retry',()=>{
    const e=setup();e.sync(defaults);e.button('skip_kong').onclick();e.api.fail('设置失败');
    expect(e.button('skip_kong').attributes['aria-pressed']).toBe('false');expect(e.button('skip_kong').disabled).toBe(false);
    expect(e.nodes.find(node=>node.className==='player-control-message').textContent).toBe('设置失败');
  });
  it('provides a visible take-back action only after autoplay is confirmed',()=>{
    const e=setup();e.sync(defaults);e.button('auto_play').onclick();
    const takeBack=e.nodes.find(node=>node.className==='autoplay-takeback');expect(takeBack.hidden).toBe(true);
    e.api.acknowledge({...defaults,auto_play:true});expect(takeBack.hidden).toBe(false);
    expect(takeBack.textContent).toContain('正在代理');takeBack.onclick();
    expect(e.send).toHaveBeenLastCalledWith({auto_play:false});expect(e.button('auto_play').textContent).toBe('接回');
    e.api.acknowledge(defaults);expect(takeBack.hidden).toBe(true);
  });
  it('waits for a fresh snapshot after reconnect before allowing another toggle',()=>{
    const e=setup();e.sync({...defaults,auto_play:true});e.api.setConnected(false);e.button('auto_play').onclick();
    expect(e.send).not.toHaveBeenCalled();e.api.setConnected(true);expect(e.button('auto_play').disabled).toBe(true);
    e.api.update(e.state(defaults),'me');expect(e.button('auto_play').disabled).toBe(false);
    expect(e.button('auto_play').attributes['aria-pressed']).toBe('false');
  });
  it('does not invent success after a timeout and ignores malformed acknowledgements',()=>{
    const e=setup();e.sync(defaults);e.button('skip_chow').onclick();
    expect(e.api.acknowledge({skip_chow:true})).toBe(false);
    vi.advanceTimersByTime(8000);expect(e.button('skip_chow').disabled).toBe(false);
    expect(e.button('skip_chow').attributes['aria-pressed']).toBe('false');
  });
  it('never automatically confirms another round when controls update on an ended hand',()=>{
    const e=setup();e.sync(defaults);e.api.update({...e.state({...defaults,auto_play:true}),phase:'ended'},'me');
    expect(e.send).not.toHaveBeenCalled();
  });
  it('blocks manual play while autoplay is active, but allows taking back and confirming the next round',()=>{
    const e=setup();vm.runInContext(gameSource,e.context);
    vm.runInContext("globalThis.sent=[];ws={readyState:1,send:raw=>sent.push(JSON.parse(raw))};gameState={phase:'discarding',current_turn:0,self_controls:{auto_play:true},players:[{id:'me',hand:{tiles:['RED']}}]};myPlayerIdx=0;pendingActions=['discard','win'];selectedTile='RED'",e.context);
    for(const type of ['discard','pung','chow','kong','win','skip','ready','draw','lay_egg','finish_eggs','supplement_egg'])vm.runInContext(`sendAction('${type}')`,e.context);
    expect(e.context.sent).toEqual([]);expect(vm.runInContext("canDiscardTile('RED')",e.context)).toBe(false);
    vm.runInContext("sendAction('set_player_controls',{auto_play:false});sendAction('restart_game',{round_number:3})",e.context);
    expect(e.context.sent).toEqual([{type:'set_player_controls',auto_play:false},{type:'restart_game',round_number:3}]);
  });
});
