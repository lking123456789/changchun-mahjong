import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../js/game.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../game.html', import.meta.url), 'utf8');

function environment() {
  const bar = html.match(/<div id="action-bar">([\s\S]*?)<\/div>/)[1];
  const buttons = [...bar.matchAll(/<button\b([^>]*)>([^<]*)<\/button>/g)].map(match => {
    const classes = new Set(match[1].match(/class="([^"]*)"/)[1].split(' '));
    return { id: match[1].match(/id="([^"]*)"/)[1], action: match[1].match(/data-action="([^"]*)"/)?.[1],
      textContent: match[2], disabled: match[1].includes('disabled'),
      classList: { toggle(name, enabled) { enabled ? classes.add(name) : classes.delete(name); }, contains: name => classes.has(name) } };
  });
  const context = vm.createContext({
    document: { addEventListener: vi.fn(), getElementById: id => buttons.find(button => button.id === id) || null },
    window: { location: { protocol: 'http:', host: 'localhost', search: '?player=me' } },
    URLSearchParams, console, setTimeout, clearTimeout,
  });
  vm.runInContext(source, context);
  const run = code => vm.runInContext(code, context);
  run("myPlayerIdx=0; selectedTile='RED'; gameState={phase:'discarding',current_turn:0,players:[{id:'me'}]};");
  return { run, visible: () => buttons.filter(button => !button.classList.contains('hidden')) };
}

describe('visible action priority and phase controls', () => {
  it('keeps the requested action order when the server delivers a different order', () => {
    const e = environment();
    e.run("updateActionButtons(['skip','pung','discard','chow','kong','supplement_egg','win'])");
    expect(e.visible().map(button => button.textContent)).toEqual(['胡', '补蛋', '杠', '碰', '吃', '出牌', '过']);
    expect(e.visible().every(button => !button.disabled)).toBe(true);
  });

  it('keeps the initial laying stage separate and does not invent a supplement action', () => {
    const e = environment();
    e.run("updateActionButtons(['finish_eggs','lay_egg'])");
    expect(e.visible().map(button => button.textContent)).toEqual(['下蛋', '下蛋结束']);
  });

  it('shows readiness and drawing only during the proper pre-draw choice', () => {
    const e = environment();
    e.run("gameState.phase='drawing'; updateActionButtons(['draw','ready'])");
    expect(e.visible().map(button => button.textContent)).toEqual(['报听', '先摸牌']);
    e.run("gameState.phase='discarding'; updateActionButtons(['draw','ready','discard'])");
    expect(e.visible().map(button => button.textContent)).toEqual(['出牌']);
  });
});
