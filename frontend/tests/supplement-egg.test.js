import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../js/game.js', import.meta.url), 'utf8');

function setup() {
  const element = tag => ({ tagName: tag, children: [], attributes: {},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    setAttribute(name, value) { this.attributes[name] = value; },
    querySelector(tagName) { return this.children.find(child => child.tagName === tagName); },
    focus: vi.fn(),
  });
  const choices = element('div');
  const sent = [];
  const context = vm.createContext({
    document: { addEventListener: vi.fn(), createElement: element,
      getElementById: id => id === 'egg-supplement-choices' ? choices : null },
    window: { location: { protocol: 'http:', host: 'localhost', search: '?player=me' } },
    URLSearchParams, setTimeout, clearTimeout, console, WebSocket: { OPEN: 1 }, sent,
  });
  const run = code => vm.runInContext(code, context);
  run(source);
  run(`
    makeTileEl = tile => ({tagName:'tile', tile});
    myPlayerIdx=0; pendingActions=['supplement_egg'];
    gameState={phase:'discarding',current_turn:0,last_drawn_tile:'CIRCLES_4',
      players:[{id:'me',hand:{tiles:['EAST','NORTH','CIRCLES_4']},eggs:[{kind:'wind',tiles:['EAST','SOUTH','WEST']}]}],
      supplement_options:[{egg_index:0,tile:'EAST'},{egg_index:0,tile:'NORTH'}]};
    ws={readyState:1,send:message=>sent.push(JSON.parse(message))};
  `);
  return { run, choices, sent };
}

describe('supplementing an egg with a selected held tile', () => {
  it('continues initial egg selection and blocks supplements until those choices are finished', () => {
    const env = setup();
    env.run(`
      globalThis.openCount=0;
      globalThis.EggPicker={open:()=>{openCount++;return true;},close:()=>{}};
      pendingActions=['discard','lay_egg','finish_eggs','supplement_egg'];
      gameState.egg_options=[{kind:'dragon',tiles:['RED','GREEN','WHITE']}];
      syncChangchunState(gameState);
      syncChangchunState(gameState);
    `);
    expect(env.run('openCount')).toBe(1);
    env.run('showSupplementChoices()');
    expect(env.choices.children).toHaveLength(0);
    env.run("gameState.egg_options=[{kind:'wind',tiles:['EAST','SOUTH','WEST']}]; syncChangchunState(gameState)");
    expect(env.run('openCount')).toBe(2);
    env.run("pendingActions=['discard','supplement_egg']; gameState.egg_options=[]; syncChangchunState(gameState); showSupplementChoices()");
    expect(env.choices.children).toHaveLength(2);
  });

  it.each(['drawing', 'discarding'])('explicitly finishes initial eggs when leaving the picker in %s', phase => {
    const env = setup();
    env.run(`
      globalThis.EggPicker={open:(_hand,_tile,_confirm,settings)=>{globalThis.cancelEggs=settings.cancel;return true;},close:()=>{}};
      gameState.phase='${phase}';
      pendingActions=['lay_egg','finish_eggs'];
      gameState.egg_options=[{kind:'dragon',tiles:['RED','GREEN','WHITE']}];
      openEggPicker(); cancelEggs(); cancelEggs();
    `);
    expect(env.sent).toEqual([{type:'finish_eggs'}]);
  });

  it('does not finish a newer choice from a stale picker dismissal', () => {
    const env = setup();
    env.run(`
      globalThis.EggPicker={open:(_hand,_tile,_confirm,settings)=>{globalThis.cancelEggs=settings.cancel;return true;},close:()=>{}};
      pendingActions=['lay_egg','finish_eggs'];
      gameState.egg_options=[{kind:'dragon',tiles:['RED','GREEN','WHITE']}];
      openEggPicker(); gameState.egg_options=[]; cancelEggs();
    `);
    expect(env.sent).toEqual([]);
  });

  it('still automatically prompts once for the first egg when there is no supplement choice', () => {
    const env = setup();
    env.run(`
      globalThis.openCount=0;
      globalThis.EggPicker={open:()=>{openCount++;return true;},close:()=>{}};
      pendingActions=['discard','lay_egg'];
      gameState.egg_options=[{kind:'dragon',tiles:['RED','GREEN','WHITE']}];
      syncChangchunState(gameState);
      syncChangchunState(gameState);
    `);
    expect(env.run('openCount')).toBe(1);
  });

  it('shows each authorized tile and sends the selected held tile instead of the drawn tile', () => {
    const env = setup();
    env.run('showSupplementChoices()');
    expect(env.choices.children.map(button => button.children[0].tile)).toEqual(['EAST', 'NORTH']);
    const north = env.choices.children[1];
    expect(north.attributes['aria-label']).toBe('用北补入风蛋');
    north.onclick(); north.onclick();
    expect(env.sent).toEqual([{ type: 'supplement_egg', egg_index: 0, tile: 'NORTH' }]);
    expect(env.choices.children).toHaveLength(0);
  });

  it('distinguishes duplicate egg categories and submits the chosen destination', () => {
    const env = setup();
    env.run("gameState.players[0].eggs.push({kind:'wind'}); gameState.supplement_options=[{egg_index:0,tile:'NORTH'},{egg_index:1,tile:'NORTH'}]; showSupplementChoices()");
    expect(env.choices.children.map(button => button.children[1].textContent)).toEqual(['补入风蛋 1', '补入风蛋 2']);
    env.choices.children[1].onclick();
    expect(env.sent).toEqual([{ type: 'supplement_egg', egg_index: 1, tile: 'NORTH' }]);
  });

  it.each([
    'stateRevision++',
    'gameState.supplement_options=[]',
    "gameState.phase='claiming'",
    'gameState.current_turn=1',
    'pendingActions=[]',
    'discardPending=true',
  ])('rejects a previously rendered choice after %s', change => {
    const env = setup(); env.run('showSupplementChoices()');
    const oldButton = env.choices.children[0];
    env.run(change); oldButton.onclick();
    expect(env.sent).toEqual([]);
  });

  it('uses only the server-approved drawn-tile option after readiness', () => {
    const env = setup();
    env.run("gameState.players[0].declared_ready=true; gameState.last_drawn_tile='NORTH'; gameState.supplement_options=[{egg_index:0,tile:'NORTH'}]; showSupplementChoices()");
    expect(env.choices.children).toHaveLength(1);
    expect(env.choices.children[0].children[0].tile).toBe('NORTH');
  });
});
