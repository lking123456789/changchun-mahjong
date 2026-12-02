import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../js/game.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../game.html', import.meta.url), 'utf8');
const overrides = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]).find(code => code.includes('patchRenderOpponent'));

function setup() {
  const nodes = new Map();
  const close = vi.fn();
  const context = vm.createContext({
    document: { addEventListener: vi.fn(), getElementById: id => nodes.get(id) || null },
    window: { location: { protocol: 'http:', host: 'localhost:8768', search: '?room=test-room&player=me' } },
    EggPicker: { close }, URLSearchParams, console, setTimeout, clearTimeout,
  });
  vm.runInContext(source, context);
  return { context, nodes, close, run: code => vm.runInContext(code, context) };
}

describe('stable player identity across names and seat changes', () => {
  it('shows why an old room was cleared without reconnecting it',()=>{
    const env=setup();env.run('hideClaimOverlay=resetDiscardInput=disableAllActionButtons=setStatus=()=>{}');
    env.run("handleServerMessage({type:'history_expired',message:'服务器重启，房间已清空'})");
    expect(env.run('connectionStopMessage')).toBe('服务器重启，房间已清空');
  });
  it.each(['kicked','history_expired'])('does not reconnect a room after %s',type=>{
    const env=setup();env.run('hideClaimOverlay=resetDiscardInput=disableAllActionButtons=setStatus=()=>{}');
    env.context.notification={type};env.run('handleServerMessage(notification)');
    expect(env.run('connectionStopMessage')).toContain(type==='kicked'?'被房主移出':'内存上限');
    expect(()=>env.run('connect()')).not.toThrow();
    expect(env.context.window.location.href).toBeUndefined();
  });

  it('redirects an archived match only when the notification belongs to the current room', () => {
    const env = setup();
    env.run("handleServerMessage({type:'match_archived',room_id:'another-room'})");
    expect(env.context.window.location.href).toBeUndefined();
    env.run("handleServerMessage({type:'match_archived',room_id:'test-room'})");
    expect(env.context.window.location.href).toBe('results.html?room=test-room');
  });

  it('moves the local viewpoint by ID and clears selections tied to the previous seat', () => {
    const env = setup();
    env.run("myPlayerIdx=0; _discardLayoutReady=true; selectedTile='RED'; activeEggKey='old'; syncPlayerSeat({players:[{id:'friend'},{id:'ai_player_2'},{id:'me'},{id:'ai_player_3'}]});");
    expect(env.run('myPlayerIdx')).toBe(2);
    expect(env.run('_discardLayoutReady')).toBe(false);
    expect(env.run('selectedTile')).toBeNull();
    expect(env.run('activeEggKey')).toBeNull();
    expect(env.close).toHaveBeenCalledOnce();
  });

  it('preserves a live tile selection when only a nickname changes', () => {
    const env = setup();
    env.run("myPlayerIdx=0; _discardLayoutReady=true; selectedTile='RED'; syncPlayerSeat({players:[{id:'me',display_name:'新昵称'}]});");
    expect(env.run('selectedTile')).toBe('RED');
    expect(env.run('_discardLayoutReady')).toBe(true);
    expect(env.close).not.toHaveBeenCalled();
  });

  it('does not retain control of an old seat when the player is absent', () => {
    const env = setup();
    env.run("myPlayerIdx=0; syncPlayerSeat({players:[{id:'friend'}]});");
    expect(env.run('myPlayerIdx')).toBe(-1);
  });

  it('uses custom names and keeps bot names stable after moving seats', () => {
    const env = setup();
    expect(env.run("displayPlayerName({id:'me',display_name:'小明'})")).toBe('小明');
    expect(env.run("displayPlayerName({id:'ai_player_1',index:3,is_ai:true})")).toBe('电脑 2');
  });

  it('refreshes cached own and opponent labels on rename and escapes name markup', () => {
    const env = setup();
    env.nodes.set('left-label', { dataset: {}, innerHTML: '' });
    env.nodes.set('my-player-name', { dataset: {}, innerHTML: '' });
    vm.runInContext(overrides, env.context);
    env.run("var person={id:'me',display_name:'旧昵称'}; var board={dealer_idx:1}; window.renderOpponent(person,0,'left',board); window.renderMyHand(person,0,board);");
    expect(env.nodes.get('left-label').innerHTML).toContain('旧昵称');
    expect(env.nodes.get('my-player-name').innerHTML).toContain('旧昵称');
    env.run("person.display_name='<小明>'; window.renderOpponent(person,0,'left',board); window.renderMyHand(person,0,board);");
    for (const node of env.nodes.values()) {
      expect(node.innerHTML).toContain('&lt;小明&gt;');
      expect(node.innerHTML).not.toContain('旧昵称');
      expect(node.innerHTML).not.toContain('<小明>');
    }
  });
});
