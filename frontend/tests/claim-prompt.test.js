import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('../js/game.js', import.meta.url), 'utf8');

function environment() {
  const nodes = [];
  const byId = new Map();
  function element(tagName = 'div') {
    const classes = new Set();
    const node = {
      tagName: tagName.toUpperCase(), children: [], dataset: {}, style: {}, attributes: {}, disabled: false,
      classList: {
        add: (...names) => names.forEach(name => classes.add(name)),
        remove: (...names) => names.forEach(name => classes.delete(name)),
        contains: name => classes.has(name),
        toggle(name, force) { const on = force ?? !classes.has(name); on ? classes.add(name) : classes.delete(name); return on; },
      },
      append(...children) { this.children.push(...children); },
      appendChild(child) { this.children.push(child); return child; },
      replaceChildren(...children) { this.children = children; },
      setAttribute(name, value) { this.attributes[name] = value; },
      addEventListener(name, callback) { this['on' + name] = callback; },
      querySelectorAll(selector) {
        if (selector === ':scope > .tile') return this.children.filter(child => child.classList.contains('tile'));
        return [];
      },
      get className() { return [...classes].join(' '); },
      set className(value) { classes.clear(); value.split(/\s+/).filter(Boolean).forEach(name => classes.add(name)); },
      get innerHTML() { return ''; },
      set innerHTML(value) { this.children = []; },
      focus() {},
    };
    nodes.push(node);
    return node;
  }
  for (const id of ['claim-overlay', 'claim-tile-display', 'claim-tile-name', 'claim-actions-btns', 'claim-options',
    'claim-context', 'claim-countdown', 'claim-countdown-bar', 'status-bar', 'discard-pile-3']) byId.set(id, element());
  byId.get('claim-overlay').classList.add('hidden');
  const document = {
    body: element('body'), createElement: element, addEventListener: vi.fn(),
    getElementById: id => byId.get(id) || null, querySelector: () => null,
    querySelectorAll: selector => selector === '.claim-target' ? nodes.filter(node => node.classList.contains('claim-target')) : [],
  };
  const sent = [];
  const context = vm.createContext({ document, window: { location: { protocol: 'http:', host: 'localhost', search: '?room=r&player=me' } },
    URLSearchParams, WebSocket: { OPEN: 1 }, setTimeout, clearTimeout, setInterval, clearInterval, Date,
    console, sent, requestAnimationFrame: callback => callback() });
  vm.runInContext(code, context);
  vm.runInContext(`
    ws = { readyState: 1, send: value => sent.push(JSON.parse(value)) };
    myPlayerIdx = 0;
    getSpeech = () => null;
    playPungEffect = playChowEffect = playKongEffect = playWinEffect = playDiscardEffect = () => {};
    renderBoard = updateActionButtonsForState = updateActionButtons = syncChangchunState = disableAllActionButtons = () => {};
  `, context);
  const run = script => vm.runInContext(script, context);
  const state = (generation = 1, extra = {}) => ({
    room_id: 'r', round_number: 1, phase: 'claiming', current_turn: 3, claim_generation: generation,
    last_discard_player: 3, last_discard: 'BAMBOO_5', claim_type: 'normal',
    players: [{ id: 'me', hand: { tiles: ['BAMBOO_3', 'BAMBOO_4', 'BAMBOO_6', 'BAMBOO_7'] }, melds: [] },
      { id: 'b', melds: [] }, { id: 'c', melds: [] }, { id: 'd', melds: [] }],
    discards: [[], [], [], ['BAMBOO_5']], available_actions: ['chow', 'skip'], ...extra,
  });
  function deliver(snapshot) { context.snapshot = snapshot; run('handleGameState(snapshot)'); }
  function prompt(seconds = 30, generation = 1, extra = {}) {
    context.message = { type: 'claim_window', tile: 'BAMBOO_5', actions: ['chow', 'skip'], timeout: seconds, claim_generation: generation, ...extra };
    run('handleClaimWindow(message)');
  }
  return { run, state, deliver, prompt, sent, byId, document, element, context };
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-30T00:00:00Z')); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('Mahjong-style claim prompt', () => {
  it('calls the third seat the upper player rather than an opposite player in three-player claims', () => {
    const e=environment();const snapshot=e.state();snapshot.players.pop();snapshot.discards.pop();
    snapshot.last_discard_player=2;snapshot.current_turn=2;e.deliver(snapshot);
    expect(e.byId.get('claim-context').textContent).toContain('上家打出');
    snapshot.last_discard_player=1;snapshot.claim_generation=2;e.deliver(snapshot);
    expect(e.byId.get('claim-context').textContent).toContain('下家打出');
  });
  it('orders calls as win, kong, pung, chow, pass regardless of server order and submits the chosen call', () => {
    const e = environment();
    e.deliver(e.state(1, { available_actions: ['skip', 'chow', 'pung', 'win', 'kong'] }));
    const buttons = e.byId.get('claim-actions-btns').children;
    expect(buttons.map(button => button.dataset.action)).toEqual(['win', 'kong', 'pung', 'chow', 'skip']);
    expect(buttons[0].textContent).toBe('胡');
    buttons[0].onclick(); buttons[0].onclick();
    expect(e.sent).toEqual([{ type: 'win', claim_generation: 1 }]);
  });

  it('shows only server-authorized actions and highlights the actual latest discard', () => {
    const e = environment();
    const tile = e.element('span'); tile.className = 'tile'; tile.dataset.tile = 'BAMBOO_5';
    e.byId.get('discard-pile-3').append(tile);
    e.deliver(e.state());
    expect(e.byId.get('claim-actions-btns').children.map(button => button.dataset.action)).toEqual(['chow', 'skip']);
    expect(tile.classList.contains('claim-target')).toBe(true);
    expect(e.document.body.classList.contains('claim-active')).toBe(true);
  });

  it('renders all three chow candidates as tiles and sends only the two selected hand tiles once', () => {
    const e = environment(); e.deliver(e.state());
    e.byId.get('claim-actions-btns').children[0].onclick();
    const combinations = e.byId.get('claim-options').children.filter(child => child.classList.contains('claim-combination'));
    expect(combinations).toHaveLength(3);
    for (const candidate of combinations) {
      expect(candidate.children).toHaveLength(3);
      expect(candidate.children.filter(tile => tile.classList.contains('claim-called-tile'))).toHaveLength(1);
    }
    combinations[1].onclick(); combinations[1].onclick();
    expect(e.sent).toEqual([{ type: 'chow', tiles: ['BAMBOO_4', 'BAMBOO_6'], claim_generation: 1 }]);
    expect(e.byId.get('claim-overlay').classList.contains('hidden')).toBe(true);
  });

  it('directly submits a single chow option without forcing a second choice', () => {
    const e = environment(); const state = e.state();
    state.players[0].hand.tiles = ['BAMBOO_3', 'BAMBOO_4']; e.deliver(state);
    e.byId.get('claim-actions-btns').children[0].onclick();
    expect(e.sent[0]).toEqual({ type: 'chow', tiles: ['BAMBOO_3', 'BAMBOO_4'], claim_generation: 1 });
  });

  it('previews every chow on mouse hover without submitting or changing the deadline', () => {
    const e = environment(); e.deliver(e.state()); e.prompt(12);
    const deadline = e.run('claimPrompt.deadline');
    e.byId.get('claim-actions-btns').children[0].onpointerenter({ pointerType: 'mouse' });
    const choices = e.byId.get('claim-options').children.filter(node => node.classList.contains('claim-combination'));
    expect(choices).toHaveLength(3);
    expect(e.sent).toEqual([]);
    expect(e.run('claimPrompt.deadline')).toBe(deadline);
    choices[0].onclick();
    expect(e.sent).toEqual([{ type: 'chow', tiles: ['BAMBOO_3', 'BAMBOO_4'], claim_generation: 1 }]);
  });

  it('previews a single chow on keyboard focus without automatically eating it', () => {
    const e = environment(); const state = e.state();
    state.players[0].hand.tiles = ['BAMBOO_3', 'BAMBOO_4']; e.deliver(state);
    e.byId.get('claim-actions-btns').children[0].onfocus();
    expect(e.byId.get('claim-options').children.filter(node => node.classList.contains('claim-combination'))).toHaveLength(1);
    expect(e.sent).toEqual([]);
  });

  it('ignores touch hover and stale hover handlers but still supports tapping to choose', () => {
    const e = environment(); e.deliver(e.state());
    const old = e.byId.get('claim-actions-btns').children[0];
    old.onpointerenter({ pointerType: 'touch' });
    expect(e.byId.get('claim-options').children).toHaveLength(0);
    e.deliver(e.state(2, { available_actions: ['pung', 'skip'] }));
    old.onpointerenter({ pointerType: 'mouse' }); old.onfocus();
    expect(e.byId.get('claim-options').children).toHaveLength(0);
    e.deliver(e.state(3));
    e.byId.get('claim-actions-btns').children[0].onclick();
    expect(e.byId.get('claim-options').children.filter(node => node.classList.contains('claim-combination'))).toHaveLength(3);
    expect(e.sent).toEqual([]);
  });

  it('removes chow previews if chow is no longer allowed in the same window', () => {
    const e = environment(); e.deliver(e.state());
    e.byId.get('claim-actions-btns').children[0].onpointerenter({ pointerType: 'mouse' });
    expect(e.byId.get('claim-options').children.length).toBeGreaterThan(0);
    e.deliver(e.state(1, { available_actions: ['pung', 'skip'] }));
    expect(e.byId.get('claim-options').children).toHaveLength(0);
    expect(e.run('claimPrompt.choosingChow')).toBe(false);
  });

  it('previews the intended hand tiles on call or candidate hover and clears on exit', () => {
    const e = environment();
    const preview = vi.fn(), clear = vi.fn();
    e.context.previewSpy = preview; e.context.clearSpy = clear;
    e.run('showHandActionPreview=previewSpy;clearHandActionPreview=clearSpy');
    e.deliver(e.state(1, {available_actions:['chow','pung','kong','skip']}));
    const calls=e.byId.get('claim-actions-btns').children;
    for(const action of ['pung','kong']) {
      const button=calls.find(node=>node.dataset.action===action);
      button.onpointerenter({pointerType:'mouse'});
      expect(preview).toHaveBeenLastCalledWith(action);
      button.onpointerleave();
    }
    calls.find(node=>node.dataset.action==='chow').onpointerenter({pointerType:'mouse'});
    const candidate=e.byId.get('claim-options').children[1];
    candidate.onpointerenter({pointerType:'mouse'});
    expect(preview).toHaveBeenLastCalledWith('chow',['BAMBOO_4','BAMBOO_6']);
    candidate.onblur();
    expect(clear).toHaveBeenCalled();
    expect(e.sent).toEqual([]);
  });

  it('keeps the original deadline and selected chow rail across unrelated snapshots', () => {
    const e = environment(); e.deliver(e.state()); e.prompt(10);
    e.run('showChowOptions()');
    const deadline = e.run('claimPrompt.deadline');
    vi.advanceTimersByTime(3000);
    e.deliver(e.state());
    expect(e.run('claimPrompt.deadline')).toBe(deadline);
    expect(e.run('claimPrompt.choosingChow')).toBe(true);
    expect(e.byId.get('claim-countdown').textContent).toBe(7);
    vi.advanceTimersByTime(7000);
    expect(e.sent).toEqual([{ type: 'skip', claim_generation: 1 }]);
    vi.advanceTimersByTime(30000);
    expect(e.sent).toHaveLength(1);
  });

  it('uses the remaining server timeout on reconnect and immediately passes expired windows', () => {
    const e = environment(); e.deliver(e.state()); e.prompt(0);
    expect(e.sent).toEqual([{ type: 'skip', claim_generation: 1 }]);
    expect(e.byId.get('claim-overlay').classList.contains('hidden')).toBe(true);
    expect(e.document.body.classList.contains('claim-active')).toBe(false);
  });

  it('cannot reopen or double-submit an already answered window', () => {
    const e = environment(); e.deliver(e.state(1, { available_actions: ['pung', 'skip'] }));
    e.run('sendPung(); sendPung(); sendSkip()');
    e.prompt(30, 1, { actions: ['pung', 'skip'] });
    e.deliver(e.state(1, { available_actions: ['pung', 'skip'] }));
    expect(e.sent).toEqual([{ type: 'pung', claim_generation: 1 }]);
    expect(e.byId.get('claim-overlay').classList.contains('hidden')).toBe(true);
  });

  it('cancels old timers and ignores stale action buttons when a new window starts', () => {
    const e = environment(); e.deliver(e.state()); e.prompt(2);
    const old = e.byId.get('claim-actions-btns').children.at(-1);
    e.deliver(e.state(2)); e.prompt(20, 2);
    old.onclick(); vi.advanceTimersByTime(3000);
    expect(e.sent).toEqual([]);
    e.run('sendSkip()');
    expect(e.sent).toEqual([{ type: 'skip', claim_generation: 2 }]);
  });

  it('closes the prompt without a stale skip when the turn changes', () => {
    const e = environment(); e.deliver(e.state()); e.prompt(2);
    e.deliver(e.state(1, { phase: 'drawing', current_turn: 0, last_discard: null, available_actions: ['draw'] }));
    vi.advanceTimersByTime(10000);
    expect(e.sent).toEqual([]);
    expect(e.run('claimPrompt')).toBe(null);
    expect(e.document.body.classList.contains('claim-active')).toBe(false);
  });

  it('closes a superseded lower call and ignores its delayed prompt without sending pass', () => {
    const e=environment();e.deliver(e.state());
    e.deliver(e.state(1,{available_actions:[]}));
    expect(e.byId.get('claim-overlay').classList.contains('hidden')).toBe(true);
    e.prompt(30);
    expect(e.byId.get('claim-overlay').classList.contains('hidden')).toBe(true);
    vi.advanceTimersByTime(31000);
    expect(e.sent).toEqual([]);
  });

  it('keeps only the remaining higher-priority choices if an older prompt arrives', () => {
    const e=environment();e.deliver(e.state(1,{available_actions:['win','skip']}));
    e.prompt(30,1,{actions:['chow','pung','win','skip']});
    expect(e.byId.get('claim-actions-btns').children.map(button=>button.dataset.action)).toEqual(['win','skip']);
    expect(e.sent).toEqual([]);
  });

  it('does not show or send a pass-only response for a player with no choice', () => {
    const e=environment();e.deliver(e.state(1,{available_actions:['skip']}));
    e.prompt(30,1,{actions:['skip']});
    expect(e.byId.get('claim-overlay').classList.contains('hidden')).toBe(true);
    expect(e.run("showClaimOverlay('BAMBOO_5',['skip'],30,{claim_generation:1})")).toBe(false);
    vi.advanceTimersByTime(31000);expect(e.sent).toEqual([]);
  });

  it('does not falsely highlight a river tile for supplement or rob-kong windows', () => {
    const e = environment(); const tile = e.element(); tile.className = 'tile'; tile.dataset.tile = 'BAMBOO_5';
    e.byId.get('discard-pile-3').append(tile);
    e.deliver(e.state(1, { claim_type: 'supplement_egg', available_actions: ['pung', 'win', 'skip'] }));
    expect(tile.classList.contains('claim-target')).toBe(false);
    expect(e.byId.get('claim-context').textContent).toBe('上家补蛋 · 五条');
    expect(e.byId.get('claim-actions-btns').children.map(button => button.dataset.action)).toEqual(['win', 'pung', 'skip']);
    e.deliver(e.state(2, { claim_type: 'rob_kong', available_actions: ['win', 'skip'] }));
    expect(e.byId.get('claim-context').textContent).toBe('上家加杠 · 五条');
  });

  it('guards own-turn win double clicks without attaching a response-window token', () => {
    const e = environment();
    e.deliver(e.state(1, { phase: 'discarding', current_turn: 0, last_discard: null, available_actions: ['win', 'discard'] }));
    e.run('sendWin(); sendWin()');
    expect(e.sent).toEqual([{ type: 'win' }]);
  });
});
