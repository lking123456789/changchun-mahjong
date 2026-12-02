import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const pickerCode = readFileSync(new URL('../js/egg-picker.js', import.meta.url), 'utf8');
const gameCode = readFileSync(new URL('../js/game.js', import.meta.url), 'utf8');

function makeEnvironment(protocol = 'http:') {
  const elements = new Map();
  const document = {
    activeElement: null,
    addEventListener: vi.fn(),
    getElementById: id => elements.get(id) || null,
    querySelector: () => null,
  };
  function element(tagName) {
    const classes = new Set();
    const node = {
      tagName: tagName.toUpperCase(), children: [], dataset: {}, style: {}, attributes: {},
      disabled: false, inert: false, isConnected: true, textContent: '',
      classList: {
        add: (...names) => names.forEach(name => classes.add(name)),
        remove: name => classes.delete(name),
        toggle: (name, on) => on ? classes.add(name) : classes.delete(name),
        contains: name => classes.has(name),
      },
      append(...children) { this.children.push(...children); },
      appendChild(child) { this.children.push(child); },
      setAttribute(name, value) { this.attributes[name] = value; },
      addEventListener(name, callback) { this['on' + name] = callback; },
      focus() { document.activeElement = this; },
      remove() { document.body.children = document.body.children.filter(child => child !== this); this.isConnected = false; },
      querySelectorAll() {
        const descendants = this.children.flatMap(child => [child, ...child.querySelectorAll()]);
        return descendants.filter(child => child.tagName === 'BUTTON' && !child.disabled);
      },
      get firstElementChild() { return this.children[0]; },
    };
    return node;
  }
  document.createElement = element;
  document.body = element('body');
  const sent = [];
  const context = vm.createContext({
    document, window: { location: { protocol, host: '192.168.1.2:8000', search: '' } },
    URLSearchParams, setTimeout, clearTimeout, console,
    WebSocket: { OPEN: 1 }, sent,
  });
  vm.runInContext(pickerCode, context);
  return { context, document, element, sent };
}

function loadGame(environment) {
  vm.runInContext(gameCode, environment.context);
  vm.runInContext(`
    ws = { readyState: 1, send: message => sent.push(JSON.parse(message)) };
    myPlayerIdx = 0;
    gameState = { current_turn: 0, phase: 'discarding', round_number: 1,
      players: [{ id: 'me', hand: {tiles: ['RED','BAMBOO_1','BAMBOO_1']} }],
      egg_options: [{kind: 'dragon', tiles: ['RED','BAMBOO_1','BAMBOO_1']}],
      ready_discards: ['RED'] };
  `, environment.context);
}

describe('Changchun egg selection', () => {
  it('accepts two wildcards but rejects duplicate natural wind tiles', () => {
    const { context } = makeEnvironment();
    expect(context.EggPicker.candidates(['RED', 'BAMBOO_1', 'BAMBOO_1']).map(option => option.kind)).toEqual(['dragon']);
    expect(context.EggPicker.candidates(['EAST', 'EAST', 'BAMBOO_1'])).toEqual([]);
  });

  it('requires an explicit three-tile confirmation before emitting a wildcard egg', () => {
    const { context, document, element } = makeEnvironment();
    const confirm = vi.fn();
    context.EggPicker.open(['BAMBOO_1', 'BAMBOO_1', 'BAMBOO_1'], () => element('span'), confirm);
    const panel = document.body.children.at(-1).children[0];
    const cards = panel.children[3];
    const submit = panel.children[5].children[0];
    expect(confirm).not.toHaveBeenCalled();
    cards.children[0].onclick();
    cards.children[1].onclick();
    expect(submit.disabled).toBe(true);
    cards.children[2].onclick();
    expect(submit.disabled).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    submit.onclick();
    expect(confirm.mock.calls[0][0].kind).toBe('wild');
    expect(confirm.mock.calls[0][0].indices).toEqual([0, 1, 2]);
  });

  it('filters locally inferred options through the server-authorized list', () => {
    const { context } = makeEnvironment();
    const hand = ['RED', 'GREEN', 'WHITE', 'BAMBOO_1'];
    const allowed = [{ kind: 'dragon', tiles: ['RED', 'GREEN', 'WHITE'] }];
    const options = context.EggPicker.candidates(hand, allowed);
    expect(options).toHaveLength(1);
    expect(options[0].tiles).toEqual(['RED', 'GREEN', 'WHITE']);
    expect(context.EggPicker.candidates(hand, [])).toEqual([]);
  });

  it('traps focus and restores background inert state on cancel', () => {
    const { context, document, element } = makeEnvironment();
    const background = element('main');
    document.body.append(background);
    background.focus();
    context.EggPicker.open(['RED','GREEN','WHITE'], () => element('span'), vi.fn());
    expect(background.inert).toBe(true);
    const overlay = document.body.children.at(-1);
    const controls = overlay.querySelectorAll();
    controls.at(-1).focus();
    const preventDefault = vi.fn();
    overlay.onkeydown({ key: 'Tab', shiftKey: false, preventDefault });
    expect(document.activeElement).toBe(controls[0]);
    overlay.onkeydown({ key: 'Escape', preventDefault });
    expect(background.inert).toBe(false);
    expect(document.activeElement).toBe(background);
  });
});

describe('Changchun game integration', () => {
  it.each([['http:', 'ws://'], ['https:', 'wss://']])('uses correct websocket scheme for %s', (protocol, prefix) => {
    const environment = makeEnvironment(protocol);
    loadGame(environment);
    expect(vm.runInContext('WS_BASE', environment.context)).toBe(prefix + '192.168.1.2:8000');
  });

  it('submits readiness before drawing without a discard and prevents duplicate sends', () => {
    const environment = makeEnvironment();
    loadGame(environment);
    vm.runInContext("pendingActions=['ready']; selectedTile='BAMBOO_1'; sendReady();", environment.context);
    expect(environment.sent).toHaveLength(0);
    vm.runInContext("gameState.phase='drawing'; pendingActions=['ready','draw']; selectedTile=null; sendReady(); sendReady();", environment.context);
    expect(environment.sent).toEqual([{type:'ready'}]);
  });

  it('does not discard a locked tile after declaring ready', () => {
    const environment = makeEnvironment();
    loadGame(environment);
    vm.runInContext("gameState.players[0].declared_ready=true; pendingActions=['discard']; lastDrawnTile='RED'; selectedTile='BAMBOO_1'; sendDiscard();", environment.context);
    expect(environment.sent).toEqual([]);
  });

  it('rejects an egg confirmation if the server has changed the eligible options', () => {
    const environment = makeEnvironment();
    loadGame(environment);
    vm.runInContext(`
      pendingActions=['lay_egg'];
      EggPicker.open=(hand, tile, confirm)=>{ globalThis.eggConfirm=confirm; return true; };
      openEggPicker();
      gameState.egg_options=[];
      eggConfirm({kind:'dragon',tiles:['RED','BAMBOO_1','BAMBOO_1']});
    `, environment.context);
    expect(environment.sent).toEqual([]);
  });

  it('renders hidden kong tiles without creating a face image', () => {
    const environment = makeEnvironment();
    loadGame(environment);
    const tile = vm.runInContext('makeTileEl(null)', environment.context);
    expect(tile.classList.contains('tile-back')).toBe(true);
    expect(tile.children).toHaveLength(0);
    expect(tile.dataset.tile).toBeUndefined();
  });
});

describe('Discard gestures', () => {
  function setup() {
    const environment = makeEnvironment();
    loadGame(environment);
    vm.runInContext("pendingActions=['discard']; lastDrawnTile='RED'; globalThis.first=makeTileEl('BAMBOO_1',{clickable:true}); globalThis.second=makeTileEl('BAMBOO_1',{clickable:true}); globalThis.red=makeTileEl('RED',{clickable:true});", environment.context);
    return environment;
  }

  function tap(element, x = 20, y = 20) {
    const touch = {identifier: 1, clientX: x, clientY: y};
    element.ontouchstart({touches: [touch]});
    element.ontouchend({touches: [], changedTouches: [touch], preventDefault: vi.fn()});
  }

  it('single clicks select without discarding or toggling a selected tile off', () => {
    const environment = setup();
    environment.context.red.onclick();
    environment.context.red.onclick();
    expect(vm.runInContext('selectedTile', environment.context)).toBe('RED');
    expect(environment.sent).toEqual([]);
  });

  it('desktop double-click sends once until the next server snapshot', () => {
    const environment = setup();
    environment.context.red.ondblclick();
    environment.context.red.ondblclick();
    expect(environment.sent).toEqual([{type:'discard',tile:'RED'}]);
  });

  it('touch double-tap needs the same physical tile, even for identical faces', () => {
    const environment = setup();
    tap(environment.context.first);
    tap(environment.context.second);
    expect(environment.sent).toEqual([]);
    tap(environment.context.second);
    expect(environment.sent).toEqual([{type:'discard',tile:'BAMBOO_1'}]);
  });

  it('suppresses compatibility mouse events after a mobile double-tap', () => {
    const environment = setup();
    tap(environment.context.red);
    tap(environment.context.red);
    environment.context.red.onclick();
    environment.context.red.ondblclick();
    expect(environment.sent).toEqual([{type:'discard',tile:'RED'}]);
  });

  it('a swipe cancels a pending tap pair', () => {
    const environment = setup();
    const tile = environment.context.red;
    tap(tile);
    tile.ontouchstart({touches:[{identifier:1,clientX:20,clientY:20}]});
    tile.ontouchmove({touches:[{identifier:1,clientX:70,clientY:20}]});
    tile.ontouchend({touches:[],changedTouches:[{identifier:1,clientX:70,clientY:20}],preventDefault:vi.fn()});
    tap(tile);
    expect(environment.sent).toEqual([]);
    tap(tile);
    expect(environment.sent).toHaveLength(1);
  });

  it('does not double-click discard after a mouse drag', () => {
    const environment = setup();
    const tile = environment.context.red;
    tile.onmousedown({clientX:20,clientY:20});
    tile.onmousemove({clientX:70,clientY:20,buttons:1});
    tile.onmouseup({clientX:70,clientY:20});
    tile.ondblclick();
    expect(environment.sent).toEqual([]);
  });

  it('state reset cancels a half-finished mobile gesture', () => {
    const environment = setup();
    tap(environment.context.red);
    vm.runInContext('resetDiscardInput()', environment.context);
    tap(environment.context.red);
    expect(environment.sent).toEqual([]);
    vm.runInContext('clearDiscardTap()', environment.context);
  });

  it('double-click respects ready-hand and turn locks', () => {
    const environment = setup();
    const hand = environment.element('div');
    hand.append(environment.context.first, environment.context.second, environment.context.red);
    hand.querySelectorAll = () => hand.children.filter(tile => tile.classList.contains('tile'));
    const originalGet = environment.document.getElementById;
    environment.document.getElementById = id => id === 'my-hand' ? hand : originalGet(id);
    vm.runInContext("gameState.players[0].declared_ready=true;gameState.last_drawn_tile='RED';gameState.available_actions=['discard'];", environment.context);
    environment.context.first.ondblclick();
    expect(environment.sent).toEqual([]);
    vm.runInContext('gameState.current_turn=1;', environment.context);
    environment.context.red.ondblclick();
    expect(environment.sent).toEqual([]);
    vm.runInContext('gameState.current_turn=0;', environment.context);
    environment.context.red.ondblclick();
    expect(environment.sent).toEqual([{type:'discard',tile:'RED'}]);
  });

  it('a disconnected socket never consumes the discard action', () => {
    const environment = setup();
    vm.runInContext('ws.readyState=0;', environment.context);
    environment.context.red.ondblclick();
    expect(environment.sent).toEqual([]);
    expect(vm.runInContext('discardPending', environment.context)).toBe(false);
  });
});
