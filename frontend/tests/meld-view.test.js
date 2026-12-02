import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function environment() {
  function node(tagName) {
    const classes = new Set();
    return {
      tagName, children: [], dataset: {}, attributes: {}, title: '', textContent: '',
      classList: { add: (...names) => names.forEach(name => classes.add(name)), contains: name => classes.has(name) },
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      setAttribute(key, value) { this.attributes[key] = value; },
    };
  }
  const context = vm.createContext({ document: { createElement: node } });
  vm.runInContext(readFileSync(new URL('../js/meld-view.js', import.meta.url), 'utf8'), context);
  const makeTile = (tile, options) => {
    const element = node('span');
    element.dataset.tile = tile;
    element.faceDown = options.faceDown;
    return element;
  };
  return { api: context.MeldView, node, makeTile };
}

const pung = ['RED', 'RED', 'RED'];

describe('Meld call direction', () => {
  it.each([0,1,2])('uses upper/lower without an opposite seat in a three-player game, owner %i', owner => {
    const {api}=environment();
    expect(api.sourceDirection((owner+2)%3,owner,3)).toBe('upper');
    expect(api.sourceDirection((owner+1)%3,owner,3)).toBe('lower');
    expect(api.sourceDirection(3,owner,3)).toBeNull();
    const layout=api.layoutMeld(pung,{kind:'pung',from_player:(owner+2)%3,called_tile:'RED'},owner,3);
    expect(layout.slots.map(slot=>slot.sideways)).toEqual([true,false,false]);
  });
  it.each([[3, 0], [2, 1], [1, 2]])('marks source seat %s at called slot %s', (from, position) => {
    const { api } = environment();
    const layout = api.layoutMeld(pung, { kind: 'pung', from_player: from, called_tile: 'RED' }, 0);
    expect(layout.slots.map(slot => slot.sideways)).toEqual([0, 1, 2].map(index => index === position));
  });

  it('uses relative seats after the local viewer rotates the table', () => {
    const { api } = environment();
    expect(api.sourceDirection(1, 2)).toBe('upper');
    expect(api.sourceDirection(0, 2)).toBe('opposite');
    expect(api.sourceDirection(3, 2)).toBe('lower');
  });

  it('moves the actual called chow tile into the sideways slot', () => {
    const { api } = environment();
    const layout = api.layoutMeld(['CIRCLES_1', 'CIRCLES_2', 'CIRCLES_3'],
      { kind: 'chow', from_player: 3, called_tile: 'CIRCLES_2' }, 0);
    expect(layout.slots.map(slot => slot.tile)).toEqual(['CIRCLES_2', 'CIRCLES_1', 'CIRCLES_3']);
    expect(layout.slots[0].sideways).toBe(true);
  });

  it('lays four open-kong tiles in one row with a called tile', () => {
    const { api } = environment();
    const layout = api.layoutMeld(['RED', 'RED', 'RED', 'RED'],
      { kind: 'open_kong', from_player: 1, called_tile: 'RED' }, 0);
    expect(layout.slots).toHaveLength(4);
    expect(layout.slots[3].sideways).toBe(true);
    expect(layout.slots.some(slot => slot.stackedTile)).toBe(false);
  });

  it('stacks an added kong over the original called pung tile', () => {
    const { api } = environment();
    const layout = api.layoutMeld(['RED', 'RED', 'RED', 'RED'],
      { kind: 'added_kong', from_player: 2, called_tile: 'RED' }, 0);
    expect(layout.slots).toHaveLength(3);
    expect(layout.slots[1]).toEqual({ tile: 'RED', sideways: true, stackedTile: 'RED' });
  });

  it('does not invent a called direction for old states without metadata', () => {
    const { api } = environment();
    const layout = api.layoutMeld(pung, null, 0);
    expect(layout.direction).toBe(null);
    expect(layout.slots.every(slot => !slot.sideways)).toBe(true);
  });
});

describe('Meld DOM rendering', () => {
  it('renders a stacked kong without dropping its fourth physical tile', () => {
    const { api, node, makeTile } = environment();
    const container = node('div');
    api.render(container, {
      melds: [['RED', 'RED', 'RED', 'RED']],
      meld_sources: [{ kind: 'added_kong', from_player: 2, called_tile: 'RED' }],
    }, 0, makeTile);
    const group = container.children[0];
    expect(group.children).toHaveLength(3);
    expect(group.children[1].classList.contains('meld-stack')).toBe(true);
    expect(group.children.flatMap(cell => cell.children)).toHaveLength(4);
  });

  it('renders all four concealed kong tiles face down with no metadata leak', () => {
    const { api, node, makeTile } = environment();
    const container = node('div');
    api.render(container, { melds: [[null, null, null, null]],
      meld_sources: [{ kind: 'concealed_kong', from_player: null, called_tile: null }] }, 1, makeTile);
    const group = container.children[0];
    expect(group.classList.contains('meld-concealed')).toBe(true);
    expect(group.children.every(cell => cell.children[0].faceDown)).toBe(true);
    expect(group.children.every(cell => !cell.classList.contains('meld-called'))).toBe(true);
  });

  it('keeps eggs in the same container with supplements upright and identified', () => {
    const { api, node, makeTile } = environment();
    const container = node('div');
    api.render(container, { melds: [pung], eggs: [{ kind: 'wind', tiles: ['EAST', 'SOUTH', 'WEST', 'NORTH'] }] }, 0, makeTile);
    expect(container.children).toHaveLength(2);
    const egg = container.children[1];
    expect(egg.children[0].textContent).toBe('风');
    expect(egg.children.at(-1).classList.contains('egg-supplement')).toBe(true);
    expect(egg.children[1].attributes.style).toBe('grid-column:1;grid-row:1;--egg-level:0');
    expect(egg.children.at(-1).attributes.style).toBe('grid-column:1;grid-row:1;--egg-level:1');
    expect(egg.children.slice(1).every(cell => !cell.classList.contains('meld-called'))).toBe(true);
    api.render(container, { melds: [], eggs: [] }, 0, makeTile);
    expect(container.children).toHaveLength(0);
  });
  it('keeps every physical tile in three overlapping piles without changing tiles', () => {
    const { api, node, makeTile } = environment();
    const container = node('div');
    const tiles = ['EAST','SOUTH','WEST','NORTH','EAST','SOUTH','WEST'];
    api.render(container, { eggs: [{ kind:'wind', tiles }] }, 0, makeTile);
    const cells = container.children[0].children.slice(1);
    expect(cells.map(cell => cell.children[0].dataset.tile)).toEqual(tiles);
    expect(cells[0].attributes.style).toBe('grid-column:1;grid-row:1;--egg-level:0');
    expect(cells[3].attributes.style).toBe('grid-column:1;grid-row:1;--egg-level:1');
    expect(cells[6].attributes.style).toBe('grid-column:1;grid-row:1;--egg-level:2');
  });
});
