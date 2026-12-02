import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('../js/game.js', import.meta.url), 'utf8');

function setup() {
  const elements = new Map();
  for (const id of ['btn-ready','btn-draw','btn-discard','btn-finish-eggs','btn-lay-egg','btn-supplement-egg',
    'btn-win','btn-kong','btn-pung','btn-chow','btn-skip','changchun-notice']) {
    const classes = new Set(['hidden']);
    elements.set(id, { disabled:true, textContent:'', classList:{
      toggle(name, enabled) { enabled ? classes.add(name) : classes.delete(name); },
      contains(name) { return classes.has(name); },
    } });
  }
  const document = { addEventListener:vi.fn(), querySelector:()=>null,
    getElementById:id=>elements.get(id)||null };
  const sent = [];
  const context = vm.createContext({document,window:{location:{protocol:'http:',host:'localhost:8768',search:''}},
    URLSearchParams,setTimeout,clearTimeout,console,WebSocket:{OPEN:1},sent});
  vm.runInContext(code,context);
  vm.runInContext(`
    myPlayerIdx=0;
    gameState={phase:'drawing',current_turn:0,players:[{id:'me',hand:{tiles:['RED']},declared_ready:false}]};
    pendingActions=['ready','draw'];selectedTile=null;
    ws={readyState:1,send:message=>sent.push(JSON.parse(message))};
  `,context);
  return {context,sent,elements};
}

function run(env, script) { return vm.runInContext(script,env.context); }

describe('Readiness choice before drawing',()=>{
  it('hides a standalone pass button but keeps pass alongside a real response',()=>{
    const env=setup();run(env,"gameState.phase='claiming';updateActionButtons(['skip'])");
    expect(env.elements.get('btn-skip').classList.contains('hidden')).toBe(true);
    expect(env.elements.get('btn-skip').disabled).toBe(true);
    run(env,"updateActionButtons(['pung','skip'])");
    expect(env.elements.get('btn-skip').classList.contains('hidden')).toBe(false);
    expect(env.elements.get('btn-skip').disabled).toBe(false);
  });
  it('offers ready and draw with no selected discard',()=>{
    const env=setup();run(env,'updateActionButtons(pendingActions);syncChangchunState(gameState)');
    for(const id of ['btn-ready','btn-draw']) {
      expect(env.elements.get(id).disabled).toBe(false);
      expect(env.elements.get(id).classList.contains('hidden')).toBe(false);
    }
    expect(env.elements.get('btn-discard').classList.contains('hidden')).toBe(true);
    expect(env.elements.get('changchun-notice').textContent).toContain('摸牌前');
  });

  it('does not require or transmit a selected tile when announcing ready',()=>{
    const env=setup();run(env,"selectedTile='RED';sendReady();sendReady();sendDraw()");
    expect(env.sent).toEqual([{type:'ready'}]);
    expect(env.elements.get('btn-ready').disabled).toBe(true);
    expect(env.elements.get('btn-draw').disabled).toBe(true);
  });

  it('lets the player decline readiness by drawing exactly once',()=>{
    const env=setup();run(env,'sendDraw();sendDraw();sendReady()');
    expect(env.sent).toEqual([{type:'draw'}]);
  });

  it.each(["gameState.phase='discarding'","gameState.current_turn=1","inClaimWindow=true","pendingActions=[]"])
  ('rejects a stale before-draw action when %s',setupChange=>{
    const env=setup();run(env,setupChange+';updateActionButtons(pendingActions);sendReady();sendDraw()');
    expect(env.sent).toEqual([]);
    expect(env.elements.get('btn-ready').classList.contains('hidden')).toBe(true);
    expect(env.elements.get('btn-draw').classList.contains('hidden')).toBe(true);
  });

  it('never offers another declaration to an already declared player',()=>{
    const env=setup();run(env,'gameState.players[0].declared_ready=true;updateActionButtons(pendingActions);sendReady()');
    expect(env.sent).toEqual([]);
    expect(env.elements.get('btn-ready').classList.contains('hidden')).toBe(true);
  });

  it('clears the readiness notice after the hand ends',()=>{
    const env=setup();run(env,"gameState.phase='ended';gameState.players[0].declared_ready=true;syncChangchunState(gameState)");
    expect(env.elements.get('changchun-notice').textContent).toBe('');
  });

  it.each(['摸宝胡','通宝胡'])('waits for a click with only win available for %s', winType => {
    const env=setup();env.context.pendingType=winType;
    run(env,"gameState.phase='winning';gameState.pending_bao_win={win_type:pendingType};gameState.players[0].declared_ready=true;lastDrawnTile='RED';selectedTile=null;pendingActions=['win'];getSpeech=()=>null;playWinEffect=()=>{};");
    run(env,"updateActionButtons(['win','discard','kong','skip']);syncChangchunState(gameState)");
    expect(env.elements.get('btn-win').disabled).toBe(false);
    expect(env.elements.get('btn-win').classList.contains('hidden')).toBe(false);
    for(const id of ['btn-discard','btn-kong','btn-draw','btn-ready','btn-lay-egg','btn-supplement-egg','btn-skip']) {
      expect(env.elements.get(id).classList.contains('hidden')).toBe(true);
    }
    expect(env.elements.get('changchun-notice').textContent).toContain(winType);
    expect(env.elements.get('changchun-notice').textContent).toContain('点击胡牌确认');
    expect(env.sent).toEqual([]);
    run(env,'sendWin();sendWin();sendDraw();sendReady();sendDiscard()');
    expect(env.sent).toEqual([{type:'win'}]);
  });

  it('does not allow selecting even the actual treasure tile during confirmation',()=>{
    const env=setup();const add=vi.fn();env.context.tileElement={classList:{add}};
    run(env,"gameState.phase='winning';lastDrawnTile='RED';selectTile('RED',tileElement,false)");
    expect(run(env,'selectedTile')).toBeNull();expect(add).not.toHaveBeenCalled();
  });

  it('offers no win control or packet to another player waiting for confirmation',()=>{
    const env=setup();run(env,"gameState.phase='winning';gameState.current_turn=1;pendingActions=['win'];updateActionButtons(pendingActions);sendWin()");
    expect(env.elements.get('btn-win').classList.contains('hidden')).toBe(true);
    expect(env.sent).toEqual([]);
  });
});
