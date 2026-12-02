import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('../js/egg-picker.js', import.meta.url), 'utf8');

function pickerEnvironment() {
  const document = { activeElement: null };
  function createElement(tagName) {
    const classes = new Set();
    const element = {
      tagName: tagName.toUpperCase(), children: [], dataset: {}, attributes: {},
      disabled: false, hidden: false, inert: false, isConnected: true,
      classList: {
        add: (...names) => names.forEach(name => classes.add(name)),
        toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name),
      },
      append(...children) { this.children.push(...children); },
      setAttribute(name, value) { this.attributes[name] = value; },
      addEventListener(name, listener) { this[`on${name}`] = listener; },
      focus() { document.activeElement = this; },
      remove() {
        document.body.children = document.body.children.filter(child => child !== this);
        this.isConnected = false;
      },
      querySelectorAll() {
        return this.children.flatMap(child => [child, ...child.querySelectorAll()])
          .filter(child => child.tagName === 'BUTTON' && !child.disabled && !child.hidden);
      },
      get firstElementChild() { return this.children[0]; },
    };
    return element;
  }
  document.createElement = createElement;
  document.body = createElement('body');
  const context = vm.createContext({ document });
  vm.runInContext(code, context);
  const confirm = vi.fn();
  const cancel = vi.fn();
  const tile = tileName => Object.assign(createElement('span'), { title: tileName });
  function find(predicate) {
    function walk(node) {
      if (predicate(node)) return node;
      for (const child of node.children) {
        const result = walk(child);
        if (result) return result;
      }
    }
    return walk(document.body);
  }
  function open(hand, settings = {}) {
    context.EggPicker.open(hand, tile, confirm, { cancel, ...settings });
    return {
      category: kind => find(node => node.dataset.kind === kind),
      card: index => find(node => node.dataset.handIndex === String(index)),
      submit: find(node => node.className === 'egg-confirm'),
      cancel: find(node => node.className === 'egg-pass'),
      panel: find(node => node.className === 'egg-picker-panel'),
    };
  }
  return { document, context, confirm, cancel, open, find };
}

describe('Compact egg action prompt', () => {
  it('shows only the chosen category while keeping original hand indices', () => {
    const environment = pickerEnvironment();
    const ui = environment.open(['RED', 'GREEN', 'WHITE', 'EAST', 'SOUTH', 'WEST', 'CIRCLES_3'], {
      options: [
        { kind: 'dragon', tiles: ['RED', 'GREEN', 'WHITE'] },
        { kind: 'wind', tiles: ['EAST', 'SOUTH', 'WEST'] },
      ],
    });
    expect(ui.card(6).hidden).toBe(true);
    expect(ui.card(6).disabled).toBe(true);
    ui.category('wind').onclick();
    expect(ui.card(0).hidden).toBe(true);
    expect(ui.card(3).hidden).toBe(false);
    expect(ui.submit.disabled).toBe(false);
    ui.card(3).onclick();
    expect(ui.submit.disabled).toBe(true);
    ui.card(3).onclick();
    expect(ui.submit.disabled).toBe(false);
    expect(ui.panel.dataset.selectedKind).toBe('wind');
    expect(environment.confirm).not.toHaveBeenCalled();
    ui.submit.onclick();
    expect(environment.confirm).toHaveBeenCalledOnce();
    expect(environment.confirm.mock.calls[0][0]).toMatchObject({
      kind: 'wind', indices: [3, 4, 5], tiles: ['EAST', 'SOUTH', 'WEST'],
    });
  });

  it('requires explicitly choosing three one-bamboos even under a category ribbon', () => {
    const environment = pickerEnvironment();
    const ui = environment.open(['RED', 'GREEN', 'WHITE', 'BAMBOO_1', 'BAMBOO_1', 'BAMBOO_1']);
    ui.category('dragon').onclick();
    expect(environment.confirm).not.toHaveBeenCalled();
    expect(ui.submit.disabled).toBe(true);
    ui.card(3).onclick();
    ui.card(4).onclick();
    expect(ui.submit.disabled).toBe(true);
    ui.card(5).onclick();
    expect(ui.panel.dataset.selectedKind).toBe('wild');
    expect(environment.confirm).not.toHaveBeenCalled();
    ui.submit.onclick();
    expect(environment.confirm.mock.calls[0][0].kind).toBe('wild');
    expect(environment.confirm.mock.calls[0][0].indices).toEqual([3, 4, 5]);
  });

  it('selects the exact three in the new category without accepting hidden cards', () => {
    const environment = pickerEnvironment();
    const ui = environment.open(['RED', 'GREEN', 'WHITE', 'EAST', 'SOUTH', 'WEST']);
    ui.category('dragon').onclick();
    expect(ui.submit.disabled).toBe(false);
    ui.category('wind').onclick();
    expect(ui.submit.disabled).toBe(false);
    expect([3,4,5].every(index=>ui.card(index).attributes['aria-pressed']==='true')).toBe(true);
    expect([0,1,2].every(index=>ui.card(index).attributes['aria-pressed']==='false')).toBe(true);
    ui.card(0).onclick();
    ui.card(1).onclick();
    ui.card(2).onclick();
    expect(environment.confirm).not.toHaveBeenCalled();
    expect([3,4,5].every(index=>ui.card(index).attributes['aria-pressed']==='true')).toBe(true);
  });

  it.each([
    ['wind',['EAST','SOUTH','WEST']],
    ['dragon',['RED','GREEN','WHITE']],
    ['one',['CHARACTERS_1','CIRCLES_1','BAMBOO_1']],
    ['nine',['CHARACTERS_9','CIRCLES_9','BAMBOO_9']],
  ])('preselects exactly three eligible physical cards for %s but still waits for confirmation',(kind,tiles)=>{
    const environment=pickerEnvironment();
    const ui=environment.open([...tiles,'CIRCLES_7'],{options:[{kind,tiles}]});
    expect(ui.submit.disabled).toBe(true);
    ui.category(kind).onclick();
    expect([0,1,2].every(index=>ui.card(index).attributes['aria-pressed']==='true')).toBe(true);
    expect(ui.card(3).hidden).toBe(true);expect(ui.submit.disabled).toBe(false);
    expect(environment.confirm).not.toHaveBeenCalled();
    ui.card(0).onclick();expect(ui.submit.disabled).toBe(true);
    ui.category(kind).onclick();expect(ui.submit.disabled).toBe(false);
    ui.submit.onclick();
    expect(environment.confirm).toHaveBeenCalledOnce();
    expect(environment.confirm.mock.calls[0][0]).toMatchObject({kind,indices:[0,1,2],tiles});
  });

  it('preselects exactly three one-bamboos as a wild egg and requires the explicit wild confirmation',()=>{
    const environment=pickerEnvironment();const tiles=['BAMBOO_1','BAMBOO_1','BAMBOO_1'];
    const ui=environment.open(tiles,{options:[{kind:'wild',tiles}]});
    ui.category('wind').onclick();
    expect(ui.panel.dataset.selectedKind).toBe('wild');expect(ui.submit.disabled).toBe(false);
    expect(environment.find(node=>node.className==='egg-picker-status').textContent).toContain('确认后组成癞子蛋');
    expect(environment.confirm).not.toHaveBeenCalled();
    ui.submit.onclick();expect(environment.confirm.mock.calls[0][0]).toMatchObject({kind:'wild',indices:[0,1,2]});
  });

  it.each([
    ['wind',['EAST','SOUTH','WEST','NORTH']],
    ['one',['CHARACTERS_1','CIRCLES_1','BAMBOO_1','BAMBOO_1']],
    ['nine',['CHARACTERS_9','CIRCLES_9','BAMBOO_9','BAMBOO_1']],
  ])('does not choose among more than three physical options in %s', (kind,tiles)=>{
    const environment=pickerEnvironment();const ui=environment.open(tiles);
    ui.category(kind).onclick();expect(ui.submit.disabled).toBe(true);
    expect(tiles.every((_,index)=>ui.card(index).attributes['aria-pressed']==='false')).toBe(true);
    expect(environment.confirm).not.toHaveBeenCalled();
  });

  it.each([
    ['wind',['EAST','NORTH','SOUTH','SOUTH'],[0,1,2]],
    ['dragon',['RED','RED','GREEN','WHITE'],[0,2,3]],
    ['wind',['BAMBOO_1','BAMBOO_1','BAMBOO_1','BAMBOO_1'],[0,1,2]],
  ])('preselects one unique tile combination despite duplicate copies in %s',(kind,tiles,indices)=>{
    const environment=pickerEnvironment();const ui=environment.open(tiles);
    ui.category(kind).onclick();
    expect(ui.submit.disabled).toBe(false);
    expect(tiles.map((_,i)=>ui.card(i).attributes['aria-pressed']==='true')).toEqual(tiles.map((_,i)=>indices.includes(i)));
    expect(environment.confirm).not.toHaveBeenCalled();
    ui.submit.onclick();expect(environment.confirm.mock.calls[0][0].indices).toEqual(indices);
  });

  it('uses the server whitelist instead of inventing a combination from the category',()=>{
    const environment=pickerEnvironment();
    const tiles=['EAST','SOUTH','WEST','NORTH'];
    const ui=environment.open(tiles,{options:[{kind:'wind',tiles:['EAST','SOUTH','NORTH']}]});
    ui.category('wind').onclick();
    expect(ui.card(2).hidden).toBe(true);
    expect([0,1,3].every(index=>ui.card(index).attributes['aria-pressed']==='true')).toBe(true);
    expect(environment.confirm).not.toHaveBeenCalled();
    ui.submit.onclick();expect(environment.confirm.mock.calls[0][0].indices).toEqual([0,1,3]);
  });

  it('preserves the pre-draw finish callback and makes no egg submission on cancel', () => {
    const environment = pickerEnvironment();
    const ui = environment.open(['RED', 'GREEN', 'WHITE'], { beforeDraw: true });
    expect(environment.find(node => node.id === 'egg-picker').dataset.beforeDraw).toBe('true');
    expect(ui.cancel.textContent).toBe('完成下蛋，摸牌');
    ui.cancel.onclick();
    expect(environment.cancel).toHaveBeenCalledOnce();
    expect(environment.confirm).not.toHaveBeenCalled();
    expect(environment.document.body.children).toHaveLength(0);
  });

  it('keeps personal controls usable while the egg choice makes other content inert', () => {
    const environment = pickerEnvironment();
    const controls = environment.document.createElement('aside'); controls.id = 'player-controls';
    const status = environment.document.createElement('aside'); status.id = 'player-control-status';
    const board = environment.document.createElement('div'); board.id = 'board';
    environment.document.body.append(controls, status, board);
    const ui = environment.open(['RED', 'GREEN', 'WHITE']);
    expect(controls.inert).toBe(false);expect(status.inert).toBe(false);expect(board.inert).toBe(true);
    ui.cancel.onclick();expect(board.inert).toBe(false);
  });
});
