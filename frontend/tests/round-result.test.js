import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../js/round-result.js', import.meta.url), 'utf8');

function setup() {
  let document;
  function element(tag) {
    const value = { tagName: tag.toUpperCase(), children: [], dataset: {}, attributes: {}, className: '',
      textContent: '', hidden: false, disabled: false, parentNode: null, isConnected: true,
      append(...children) { children.forEach(child => { child.parentNode = this; this.children.push(child); }); },
      replaceChildren(...children) { this.children = []; this.append(...children); },
      remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this); this.isConnected = false; },
      setAttribute(name, content) { this.attributes[name] = content; },
      addEventListener(name, callback) { this['on' + name] = callback; },
      focus() { document.activeElement = this; },
      querySelectorAll(selector) {
        const descendants = this.children.flatMap(child => [child, ...child.querySelectorAll('*')]);
        if (selector === '*') return descendants;
        if (selector.startsWith('button')) return descendants.filter(child => child.tagName === 'BUTTON' && (!selector.includes(':not') || !child.disabled));
        if (selector.startsWith('.')) return descendants.filter(child => child.className.split(' ').includes(selector.slice(1)));
        return descendants.filter(child => child.tagName.toLowerCase() === selector);
      },
      querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    };
    value.classList = {
      add(...names) { value.className = [...new Set([...value.className.split(' ').filter(Boolean), ...names])].join(' '); },
      remove(name) { value.className = value.className.split(' ').filter(item => item !== name).join(' '); },
      contains(name) { return value.className.split(' ').includes(name); },
    };
    return value;
  }
  document = { activeElement: null, createElement: element };
  document.body = element('body');
  document.getElementById = id => document.body.querySelectorAll('*').find(node => node.id === id) || null;
  const renderMelds = vi.fn();
  const context = vm.createContext({ document, console, Promise, MeldView: { render: renderMelds } });
  vm.runInContext(source, context);
  const makeTileEl = (tile, options) => {
    const result = element('span'); result.className = 'tile'; result.dataset.tile = tile;
    if (options?.winning) result.dataset.winning = true;
    return result;
  };
  return { api: context.RoundResult, document, renderMelds, makeTileEl };
}

function fixture() {
  const hand = ['RED', 'BAMBOO_3', 'BAMBOO_1', 'BAMBOO_2', 'RED'];
  const state = { phase: 'ended', round_number: 2, host_id: 'me', winner: 'friend', win_ron: true, win_discarder_idx: 0,
    win_type: '点炮胡', winning_tile: 'RED',
    players: [
      { id: 'me', index: 0, hand: { tiles: ['WEST'] }, melds: [], eggs: [] },
      { id: 'friend', index: 1, hand: { tiles: hand }, melds: [['CIRCLES_2', 'CIRCLES_3', 'CIRCLES_4']], eggs: [{ kind: 'wind', tiles: ['EAST', 'SOUTH', 'NORTH'] }] },
      { id: 'ai_player_2', index: 2, is_ai: true, hand: { tiles: [] } },
      { id: 'ai_player_3', index: 3, is_ai: true, hand: { tiles: [] } },
    ] };
  const msg = { winner_id: 'friend', win_ron: true, win_discarder_idx: 0, winning_tile: 'RED', host_id: 'me',
    han_total: 2, han_breakdown: [{ name_cn: '单吊', multiplier: 2 }],
    chip_changes: { me: -10, friend: 10, ai_player_2: 0, ai_player_3: 0 },
    cumulative_scores: { me: 990, friend: 1010, ai_player_2: 1000, ai_player_3: 1000 }, target_circles: 2, completed_circles: 0 };
  return { state, msg };
}

function findButton(root, label) { return root.querySelectorAll('button').find(button => button.textContent === label); }

describe('round settlement explanation', () => {
  it('reconstructs three-player egg payments with two payers instead of inventing a fourth player', () => {
    const {api}=setup();const {state,msg}=fixture();state.players.pop();
    state.payment_events=[{player_idx:1,per_player:1,reason:'下蛋'}];
    state.side_payments={me:-1,friend:2,ai_player_2:-1};
    msg.chip_changes={me:-1,friend:2,ai_player_2:-1};
    const model=api.buildModel(state,msg,{playerId:'me'});
    expect(model.rows).toHaveLength(3);
    expect(model.rows.map(row=>row.eggNet)).toEqual([-1,2,-1]);
    expect(model.rows.map(row=>row.huNet)).toEqual([0,0,0]);
    expect(model.accountingMismatch).toBe(false);
  });

  it('renders two-payer self-draw language and three-player meld directions in settlement', () => {
    const {api,document,makeTileEl,renderMelds}=setup();const {state,msg}=fixture();state.players.pop();
    msg.win_ron=false;msg.win_type='摸宝胡';msg.settlement={payment_mode:'self_draw',rows:[]};
    api.show(state,msg,{playerId:'me',makeTileEl});
    expect(document.body.querySelector('.round-payment-mode').textContent).toContain('两家分付');
    expect(document.body.querySelector('.round-payment-notes').title).toContain('其余两家');
    expect(document.body.querySelector('.round-scores').attributes['aria-label']).toBe('三家本局分项账单');
    expect(renderMelds.mock.calls.every(call=>call[4]===3)).toBe(true);
  });
  it('renders an ordered, independent treasure snapshot with the old group dimmed separately', () => {
    const {api,document,makeTileEl}=setup();const {state,msg}=fixture();
    msg.treasure={expired_tiles:['GREEN','BAMBOO_9'],active_tile:'RED',indicator_count:3};
    const original=JSON.parse(JSON.stringify(msg));
    const model=api.show(state,msg,{playerId:'me',makeTileEl});
    expect(model.treasure).toEqual({expiredTiles:['GREEN','BAMBOO_9'],activeTile:'RED',oldKnown:true});
    expect(document.body.querySelector('.round-treasure-old').querySelectorAll('.tile').map(tile=>tile.dataset.tile)).toEqual(['GREEN','BAMBOO_9']);
    expect(document.body.querySelector('.round-treasure-active').querySelectorAll('.tile').map(tile=>tile.dataset.tile)).toEqual(['RED']);
    const headline=document.body.querySelector('.round-headline');
    expect(headline.children[0].id).toBe('round-result-title');
    expect(headline.children[1].className).toBe('round-treasures');
    expect(document.body.querySelector('.round-factors').querySelector('.round-treasures')).toBeNull();
    expect(document.body.querySelector('.round-treasure-label')).toBeNull();
    expect(document.body.querySelector('.round-treasure-empty')).toBeNull();
    expect(msg).toEqual(original);
    model.treasure.expiredTiles.push('WHITE');
    expect(msg.treasure.expired_tiles).toEqual(['GREEN','BAMBOO_9']);
  });

  it('shows only the active treasure beside the title when no old indicators exist',()=>{
    const {api,document,makeTileEl}=setup();const {state,msg}=fixture();
    msg.treasure={expired_tiles:[],active_tile:'BAMBOO_8',indicator_count:1};
    api.show(state,msg,{playerId:'me',makeTileEl});
    expect(document.body.querySelector('.round-treasure-old').hidden).toBe(true);
    expect(document.body.querySelector('.round-treasure-active').hidden).toBe(false);
    const row=document.body.querySelector('.round-treasure-row');
    expect(row.querySelectorAll('.tile').map(tile=>tile.dataset.tile)).toEqual(['BAMBOO_8']);
    expect(row.querySelectorAll('*').filter(node=>node.textContent).map(node=>node.textContent)).toEqual(['宝牌']);
  });

  it.each(['通宝胡','摸宝胡'])('recovers the publicly known treasure of an old completed %s without inventing old indicators',winType=>{
    const {api}=setup();const {state,msg}=fixture();
    msg.win_type=winType;msg.win_ron=false;msg.winning_tile='BAMBOO_9';
    state.treasure={expired_tiles:['GREEN'],active_tile:null,indicator_count:2};
    expect(api.buildModel(state,msg).treasure).toEqual({expiredTiles:['GREEN'],activeTile:'BAMBOO_9',oldKnown:true});
    delete state.treasure;
    expect(api.buildModel(state,msg).treasure).toEqual({expiredTiles:[],activeTile:'BAMBOO_9',oldKnown:false});
  });

  it('does not infer treasure from a normal win or a pending bao confirmation',()=>{
    const {api}=setup();const {state,msg}=fixture();
    expect(api.buildModel(state,msg).treasure).toBeNull();
    state.treasure={expired_tiles:[],active_tile:null,indicator_count:0};
    expect(api.buildModel(state,msg).treasure).toBeNull();
    state.phase='winning';msg.win_type='摸宝胡';msg.win_ron=false;
    expect(api.buildModel(state,msg).treasure).toBeNull();
  });

  it('updates a hidden review without reopening it when the complete treasure snapshot arrives',()=>{
    const {api,document,makeTileEl}=setup();const {state,msg}=fixture();
    api.show(state,msg,{playerId:'me',makeTileEl});api.review();
    api.update({...state,treasure:{expired_tiles:['GREEN'],active_tile:'RED',indicator_count:2}});
    expect(document.body.querySelector('.round-result-overlay').hidden).toBe(true);
    expect(document.body.querySelector('.round-treasure-active').querySelectorAll('.tile')[0].dataset.tile).toBe('RED');
    api.reopen();expect(document.body.querySelector('.round-result-overlay').hidden).toBe(false);
  });

  it('shows a draw treasure when recorded, but leaves a no-treasure result uncluttered',()=>{
    const {api,document,makeTileEl}=setup();const {state,msg}=fixture();
    msg.winner_id=null;state.treasure={expired_tiles:[],active_tile:'WHITE',indicator_count:1};
    api.show(state,msg,{playerId:'me',makeTileEl});
    expect(document.body.querySelector('.round-treasure-active').querySelectorAll('.tile')[0].dataset.tile).toBe('WHITE');
    api.clear();state.treasure={expired_tiles:[],active_tile:null,indicator_count:0};
    api.show(state,msg,{playerId:'me',makeTileEl});
    expect(document.body.querySelector('.round-treasures').hidden).toBe(true);
  });

  it('identifies winner, discarder, exact net changes and zero rows', () => {
    const { api } = setup(); const { state, msg } = fixture();
    const model = api.buildModel(state, msg, { playerId: 'me' });
    expect(model.outcome).toBe('friend · 点炮胡 · 我点炮');
    expect(model.rows.map(row => row.change)).toEqual([-10, 10, 0, 0]);
    expect(api.signed(0)).toBe('0'); expect(api.signed(-0)).toBe('0'); expect(api.signed(10)).toBe('+10');
    expect(model.rows[0].discarder).toBe(true);
  });

  it('sorts actual concealed tiles and separates exactly one winning tile', () => {
    const { api } = setup(); const { state, msg } = fixture();
    const original = [...state.players[1].hand.tiles];
    const model = api.buildModel(state, msg);
    expect(model.handTiles).toEqual(['BAMBOO_1','BAMBOO_2','BAMBOO_3','RED']);
    expect(model.separatedTile).toBe('RED'); expect(model.actualHandCount).toBe(5);
    expect(state.players[1].hand.tiles).toEqual(original);
  });

  it('does not fabricate a winning tile in a tong-bao actual hand', () => {
    const { api } = setup(); const { state, msg } = fixture();
    msg.win_type = '通宝胡'; msg.win_ron = false; msg.winning_tile = 'CIRCLES_5';
    msg.scoring_hand = ['CIRCLES_5'];
    const model = api.buildModel(state, msg);
    expect(model.handTiles).toHaveLength(5);
    expect(model.handTiles).not.toContain('CIRCLES_5');
    expect(model.separatedTile).toBeNull(); expect(model.baoTile).toBe('CIRCLES_5');
    expect(model.outcome).toBe('friend · 通宝胡');
  });

  it('separates the physically drawn bao tile for mo-bao without using virtual scoring tiles', () => {
    const { api } = setup(); const { state, msg } = fixture();
    msg.win_type = '摸宝胡'; msg.win_ron = false;
    const model = api.buildModel(state, msg);
    expect(model.separatedTile).toBe('RED'); expect(model.handTiles).toHaveLength(4);
    expect(model.outcome).toBe('friend · 摸宝胡');
  });

  it('lets every human confirm, with computer players automatically excluded', () => {
    const { api } = setup(); const { state, msg } = fixture();
    expect(api.buildModel(state, msg, { playerId: 'me' }).canContinue).toBe(true);
    expect(api.buildModel(state, msg, { playerId: 'friend' }).canContinue).toBe(true);
    expect(api.buildModel(state, msg, { playerId: 'spectator' }).canContinue).toBe(false);
    expect(api.buildModel(state, msg).requiredIds).toEqual(['me', 'friend']);
    msg.match_complete = true;
    expect(api.buildModel(state, msg, { playerId: 'me' }).canContinue).toBe(false);
  });

  it('renders fixed groups separately without recombining their actual tiles', () => {
    const { api, renderMelds, makeTileEl } = setup(); const { state, msg } = fixture();
    api.show(state, msg, { playerId: 'me', makeTileEl });
    expect(renderMelds).toHaveBeenCalledTimes(2);
    expect(renderMelds.mock.calls[0][1].melds).toEqual(state.players[1].melds);
    expect(renderMelds.mock.calls[0][1].eggs).toEqual([]);
    expect(renderMelds.mock.calls[1][1].melds).toEqual([]);
    expect(renderMelds.mock.calls[1][1].eggs).toEqual(state.players[1].eggs);
    expect(renderMelds.mock.calls[0][2]).toBe(1);
  });

  it('keeps review and continue available after closing the sheet', () => {
    const { api, document, makeTileEl } = setup(); const { state, msg } = fixture();
    const onReview = vi.fn(), onContinue = vi.fn();
    api.show(state, msg, { playerId: 'me', makeTileEl, onReview, onContinue });
    findButton(document.body, '查看牌桌').onclick();
    expect(document.getElementById('round-result-overlay').hidden).toBe(true);
    const bar = document.getElementById('round-endbar');
    expect(bar.hidden).toBe(false); expect(onReview).toHaveBeenCalledTimes(1);
    findButton(bar, '继续下一局').onclick(); findButton(bar, '确认中…').onclick();
    expect(onContinue).toHaveBeenCalledTimes(1);
    expect(onContinue).toHaveBeenCalledWith(2);
    findButton(bar, '重新查看结算').onclick();
    expect(document.getElementById('round-result-overlay').hidden).toBe(false);
    api.clear(); expect(document.getElementById('round-endbar')).toBeNull();
  });

  it('shows confirmation to guests and explicit final results for a complete match', () => {
    const { api, document, makeTileEl } = setup(); const { state, msg } = fixture();
    api.show(state, msg, { playerId: 'friend', makeTileEl });
    expect(findButton(document.body, '继续下一局')).toBeDefined();
    expect(document.body.querySelector('.round-readiness').textContent).toBe('已准备 0/2');
    api.clear();
    msg.match_complete = true;
    api.show(state, msg, { playerId: 'me', makeTileEl });
    expect(findButton(document.body, '查看总成绩')).toBeDefined();
    expect(findButton(document.body, '继续下一局')).toBeUndefined();
  });

  it('renders a drawn hand and side-payment outcomes without inventing a winner', () => {
    const { api, document, makeTileEl } = setup(); const { state, msg } = fixture();
    msg.winner_id = null; msg.win_ron = null; state.win_ron = null;
    api.show(state, msg, { playerId: 'me', makeTileEl });
    expect(document.getElementById('round-result-title').textContent).toBe('流局');
    expect(document.body.querySelector('.round-draw-explanation').textContent).toContain('蛋分');
  });

  it('restores next-hand controls on an explicit server error', () => {
    const { api, document, makeTileEl } = setup(); const { state, msg } = fixture();
    api.show(state, msg, { playerId: 'me', makeTileEl, onContinue: vi.fn() });
    findButton(document.body, '继续下一局').onclick();
    api.setError('连接中断');
    expect(findButton(document.body, '继续下一局').disabled).toBe(false);
    expect(document.body.querySelector('.round-result-status').textContent).toBe('连接中断');
  });

  it('updates readiness in both places without reopening a reviewed settlement', () => {
    const { api, document, makeTileEl } = setup(); const { state, msg } = fixture();
    const onContinue = vi.fn();
    api.show(state, msg, { playerId: 'friend', makeTileEl, onContinue });
    api.review();
    const overlay = document.getElementById('round-result-overlay');
    const bar = document.getElementById('round-endbar');
    findButton(bar, '继续下一局').onclick();
    api.update({ round_number: 2, next_round_required_ids: ['me', 'friend'], next_round_ready_ids: ['friend'] });
    expect(overlay.hidden).toBe(true);
    expect(bar.hidden).toBe(false);
    expect(findButton(bar, '已准备 1/2').disabled).toBe(true);
    findButton(bar, '已准备 1/2').onclick();
    api.show(state, { ...msg, next_round_required_ids: ['me', 'friend'], next_round_ready_ids: ['friend'] }, { playerId: 'friend' });
    expect(document.getElementById('round-result-overlay')).toBe(overlay);
    expect(overlay.hidden).toBe(true);
    expect(onContinue).toHaveBeenCalledTimes(1);
    expect(document.body.querySelectorAll('button').filter(button => button.textContent === '已准备 1/2')).toHaveLength(2);
  });

  it('restores ready status on reconnect and never lets errors unready an acknowledged player', () => {
    const { api, document, makeTileEl } = setup(); const { state, msg } = fixture();
    msg.next_round_required_ids = ['me', 'friend'];
    msg.next_round_ready_ids = ['friend', 'ai_player_2', 'friend'];
    const model = api.show(state, msg, { playerId: 'friend', makeTileEl });
    expect(model.readyIds).toEqual(['friend']);
    expect(model.canContinue).toBe(false);
    expect(findButton(document.body, '已准备 1/2').disabled).toBe(true);
    api.setError('无关的旧请求错误');
    expect(findButton(document.body, '已准备 1/2').disabled).toBe(true);
  });

  it('waits with a full ready count until a new hand arrives and ignores a different round update', () => {
    const { api, document, makeTileEl } = setup(); const { state, msg } = fixture();
    api.show(state, msg, { playerId: 'me', makeTileEl });
    api.update({ round_number: 2, next_round_required_ids: ['me', 'friend'], next_round_ready_ids: ['me', 'friend'] });
    expect(findButton(document.body, '已准备 2/2').disabled).toBe(true);
    expect(document.getElementById('round-result-overlay').hidden).toBe(false);
    expect(api.update({ round_number: 1, next_round_ready_ids: [] })).toBe(false);
    expect(findButton(document.body, '已准备 2/2').disabled).toBe(true);
    api.clear();
    expect(document.getElementById('round-result-overlay')).toBeNull();
  });

  it('uses stable human IDs from the server even when an offline human was AI-controlled', () => {
    const { api } = setup(); const { state, msg } = fixture();
    state.players[1].is_ai = true;
    msg.next_round_required_ids = ['me', 'friend'];
    expect(api.buildModel(state, msg, { playerId: 'friend' }).canContinue).toBe(true);
  });

  it('lets a completed-match human return to the room once and retry on failure', async () => {
    const { api, document, makeTileEl } = setup(); const { state, msg } = fixture();
    msg.match_complete = true;
    const onRematch = vi.fn().mockRejectedValueOnce(new Error('网络连接失败，请重试。')).mockResolvedValue(undefined);
    api.show(state, msg, { playerId: 'friend', makeTileEl, onRematch });
    const control = findButton(document.body, '回到房间');
    control.onclick(); control.onclick();
    expect(onRematch).toHaveBeenCalledTimes(1);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(control.disabled).toBe(false);
    expect(document.body.querySelector('.round-result-status').textContent).toBe('网络连接失败，请重试。');
    api.review();
    findButton(document.getElementById('round-endbar'), '回到房间').onclick();
    expect(onRematch).toHaveBeenCalledTimes(2);
    expect(control.disabled).toBe(true);
    expect(document.getElementById('round-result-overlay').hidden).toBe(true);
  });

  it('offers no rematch for spectators or an unfinished match', () => {
    const { api, document, makeTileEl } = setup(); const { state, msg } = fixture();
    api.show(state, msg, { playerId: 'me', makeTileEl });
    expect(findButton(document.body, '回到房间')).toBeUndefined();
    api.clear(); msg.match_complete = true;
    api.show(state, msg, { playerId: 'spectator', makeTileEl });
    expect(findButton(document.body, '回到房间')).toBeUndefined();
  });
});


function ledgerFixture() {
  const state = {phase:'ended', dealer_idx:0, winner:'friend', win_discarder_idx:1, win_ron:true,
    players:[
      {id:'me',index:0,hand:{tiles:[]},melds:[],eggs:[]},
      {id:'ai_player_1',index:1,is_ai:true,hand:{tiles:[]},melds:[],eggs:[]},
      {id:'friend',index:2,hand:{tiles:['RED','RED']},melds:[],eggs:[{kind:'wind',tiles:['EAST','SOUTH','NORTH']}]},
      {id:'ai_player_3',index:3,is_ai:true,hand:{tiles:[]},melds:[],eggs:[]},
    ]};
  const changes=[-9,-9,23,-5], hu=[-8,-8,20,-4], egg=[-1,-1,3,-1], shares=[2,2,0,1];
  const msg={winner_id:'friend',winner_idx:2,win_discarder_idx:1,win_ron:true,win_type:'点炮胡',winning_tile:'RED',
    han_total:4,han_breakdown:[{name_cn:'门前清',multiplier:2},{name_cn:'单吊',multiplier:2}],
    chip_changes:Object.fromEntries(state.players.map((p,i)=>[p.id,changes[i]])),
    cumulative_scores:Object.fromEntries(state.players.map((p,i)=>[p.id,1000+changes[i]])),
    settlement:{dealer_idx:0,winner_idx:2,discarder_ready:true,pattern_multiplier:4,payment_mode:'split',total_base:5,
      rows:state.players.map((p,i)=>({player_id:p.id,seat_index:i,is_dealer:i===0,base_share:shares[i],
        hu_net:hu[i],egg_net:egg[i],kong_net:0,four_winds_net:0,other_net:0,net:changes[i],
        egg_count:i===2?1:0,egg_supplements:0,kong_count:0}))}};
  return {state,msg};
}

describe('auditable round ledger',()=>{
  it('identifies the current dealer and splits the actual23 point outcome',()=>{
    const {api}=setup();const {state,msg}=ledgerFixture();
    msg.next_dealer_idx=1;
    const model=api.buildModel(state,msg,{playerId:'me'});
    expect(model.rows.map(r=>r.change)).toEqual([-9,-9,23,-5]);
    expect(model.rows.map(r=>r.huNet)).toEqual([-8,-8,20,-4]);
    expect(model.rows.map(r=>r.eggNet)).toEqual([-1,-1,3,-1]);
    expect(model.rows.map(r=>r.dealer)).toEqual([true,false,false,false]);
    expect(model.winnerChange).toBe(23);
    expect(model.accountingMismatch).toBe(false);
    expect(api.paymentDescription(model)).toContain('庄家：我');
    expect(api.paymentDescription(model)).toContain('已听牌，各家分别支付');
  });

  it('shows actual egg ownership even when equal payments cancel',()=>{
    const {api}=setup();const {state,msg}=ledgerFixture();
    for(const entry of msg.settlement.rows) {
      entry.egg_count=1;entry.egg_net=0;entry.net=entry.hu_net;msg.chip_changes[entry.player_id]=entry.hu_net;
    }
    const model=api.buildModel(state,msg);
    expect(model.rows.map(r=>r.eggCount)).toEqual([1,1,1,1]);
    expect(model.rows.map(r=>r.eggNet)).toEqual([0,0,0,0]);
  });

  it('does not invent zero egg charges when the old payload has no ledger',()=>{
    const {api}=setup();const {state,msg}=ledgerFixture();delete msg.settlement;
    const model=api.buildModel(state,msg);
    expect(model.rows[2].eggCount).toBe(1);
    expect(model.rows[2].eggNet).toBeNull();
    expect(model.rows[2].huNet).toBeNull();
    expect(api.signed(model.rows[2].eggNet)).toBe('—');
    expect(api.paymentDescription(model)).toContain('分项账单尚未提供');
  });

  it('recovers an old side-payment breakdown from recorded events',()=>{
    const {api}=setup();const {state,msg}=ledgerFixture();delete msg.settlement;
    state.payment_events=[{player_idx:2,per_player:1,reason:'下蛋'}];
    state.side_payments={me:-1,ai_player_1:-1,friend:3,ai_player_3:-1};
    const model=api.buildModel(state,msg);
    expect(model.rows.map(r=>r.eggNet)).toEqual([-1,-1,3,-1]);
    expect(model.rows.map(r=>r.huNet)).toEqual([-8,-8,20,-4]);
  });

  it('renders counts, dealer and separate egg section on a real ledger-shaped payload',()=>{
    const {api,document,makeTileEl}=setup();const {state,msg}=ledgerFixture();
    api.show(state,msg,{playerId:'me',makeTileEl});
    expect(document.body.querySelector('.role-dealer').textContent).toBe('庄');
    const titles=document.body.querySelectorAll('h3').map(n=>n.textContent);
    expect(titles).toHaveLength(0);
    expect(document.body.querySelectorAll('.round-tile-strip')).toHaveLength(1);
    expect(document.body.querySelectorAll('.round-fixed')).toHaveLength(1);
    expect(titles).not.toContain('已成立的副露与蛋');
    expect(document.body.querySelectorAll('.round-player-counts')[2].textContent).toBe('1 个蛋');
    expect(document.body.querySelectorAll('.round-row-total').map(n=>n.textContent)).toEqual(['-9','-9','+23','-5']);
  });

  it('flags a mismatched ledger instead of concealing missing money',()=>{
    const {api}=setup();const {state,msg}=ledgerFixture();msg.chip_changes.friend=16;
    expect(api.buildModel(state,msg).accountingMismatch).toBe(true);
  });
});

function baoLedgerFixture(winType, multiplier) {
  const {state,msg}=ledgerFixture();
  const hu=[4*multiplier,-multiplier,-2*multiplier,-multiplier];
  const eggs=[5,1,-3,-3];
  state.dealer_idx=2;
  state.winner='me';
  state.win_ron=false;
  state.win_discarder_idx=null;
  state.win_type=winType;
  msg.winner_id='me';msg.winner_idx=0;msg.win_ron=false;msg.win_discarder_idx=null;msg.win_type=winType;
  msg.han_total=multiplier;
  msg.han_breakdown=[{name_cn:'单吊',multiplier:2},{name_cn:'对对胡',multiplier:4},
    {name_cn:winType,multiplier:winType==='通宝胡'?8:4}];
  msg.settlement={dealer_idx:2,winner_idx:0,discarder_idx:null,discarder_ready:null,
    pattern_multiplier:multiplier,payment_mode:'self_draw',self_draw_included:true,win_type:winType,total_base:4,
    rows:state.players.map((player,index)=>({player_id:player.id,seat_index:index,is_dealer:index===2,
      base_share:[0,1,2,1][index],hu_net:hu[index],egg_net:eggs[index],kong_net:0,
      four_winds_net:0,other_net:0,net:hu[index]+eggs[index],egg_count:[2,1,0,0][index],egg_supplements:0,kong_count:0}))};
  msg.chip_changes=Object.fromEntries(msg.settlement.rows.map(row=>[row.player_id,row.net]));
  msg.cumulative_scores=Object.fromEntries(msg.settlement.rows.map(row=>[row.player_id,1000+row.net]));
  return {state,msg};
}

describe('bao multiplier includes self-draw',()=>{
  it.each([['摸宝胡',32,128,133],['通宝胡',64,256,261]])(
    'explains %s without charging an additional self-draw multiplier', (winType,multiplier,hu,gain)=>{
      const {api,document,makeTileEl}=setup();const {state,msg}=baoLedgerFixture(winType,multiplier);
      const model=api.buildModel(state,msg,{playerId:'me'});
      expect(model.rows.map(row=>row.baseShare)).toEqual([0,1,2,1]);
      expect(model.rows[0].huNet).toBe(hu);
      expect(model.rows[0].eggNet).toBe(5);
      expect(model.winnerChange).toBe(gain);
      expect(model.accountingMismatch).toBe(false);
      const description=api.paymentDescription(model);
      expect(description).toContain('已包含自摸 ×2');
      expect(description).not.toContain('基础份额均乘 2');
      api.show(state,msg,{playerId:'me',makeTileEl});
      expect(document.body.querySelector('.round-bao-note')).toBeNull();
      expect(document.body.querySelectorAll('.round-factor').some(n=>n.textContent.includes(winType))).toBe(true);
    });

  it('continues to describe the double base share for ordinary self-draw',()=>{
    const {api}=setup();const {state,msg}=baoLedgerFixture('自摸',8);
    msg.settlement.self_draw_included=false;
    msg.settlement.rows.forEach(row=>{row.base_share*=2;row.hu_net*=2;row.net=row.hu_net+row.egg_net;msg.chip_changes[row.player_id]=row.net;});
    const model=api.buildModel(state,msg);
    expect(api.paymentDescription(model)).toContain('基础份额均乘 2');
    expect(api.paymentDescription(model)).not.toContain('已包含自摸');
  });

  it('honors explicit old ledger metadata without rewriting its recorded transfers',()=>{
    const {api,document,makeTileEl}=setup();const {state,msg}=baoLedgerFixture('摸宝胡',32);
    msg.settlement.self_draw_included=false;
    msg.settlement.rows.forEach(row=>{row.base_share*=2;row.hu_net*=2;row.net=row.hu_net+row.egg_net;msg.chip_changes[row.player_id]=row.net;});
    const model=api.buildModel(state,msg);
    expect(model.winnerChange).toBe(261);
    expect(api.paymentDescription(model)).toContain('基础份额均乘 2');
    api.show(state,msg,{playerId:'me',makeTileEl});
    expect(document.body.querySelector('.round-bao-note')).toBeNull();
  });
});

describe('visible self-draw multiplier without changing payments', () => {
  function ordinaryFixture() {
    const data = baoLedgerFixture('自摸', 8);
    data.msg.han_breakdown = [{ name_cn: '门前清', multiplier: 2 }, { name_cn: '对对胡', multiplier: 4 }];
    data.msg.settlement.self_draw_included = false;
    data.msg.settlement.rows.forEach(row => {
      row.base_share *= 2;
      row.hu_net *= 2;
      row.net = row.hu_net + row.egg_net;
      data.msg.chip_changes[row.player_id] = row.net;
      data.msg.cumulative_scores[row.player_id] = 1000 + row.net;
    });
    return data;
  }

  it('shows ordinary self-draw beside the hand patterns and includes it in the visible total', () => {
    const { api, document, makeTileEl } = setup();
    const { state, msg } = ordinaryFixture();
    const before = JSON.parse(JSON.stringify({ state, msg }));
    const model = api.show(state, msg, { playerId: 'me', makeTileEl });
    expect(model.multiplier).toBe(8);
    expect(model.displayMultiplier).toBe(16);
    expect(model.selfDrawDisplayFactor).toBe(2);
    expect(document.body.querySelectorAll('.round-factor').map(node => node.textContent)).toEqual(['门前清 ×2', '对对胡 ×4', '自摸 ×2']);
    expect(document.body.querySelector('.round-multiplier').textContent).toBe('合计 ×16');
    expect(document.body.querySelectorAll('.round-player-cell')[1].title).toContain('牌型倍率 8');
    expect(document.body.querySelectorAll('.round-player-cell')[1].title).toContain('份额已含自摸 ×2');
    expect(model.ledger).toBe(msg.settlement);
    expect(model.rows.map(row => row.huNet)).toEqual(msg.settlement.rows.map(row => row.hu_net));
    expect({ state, msg }).toEqual(before);
  });

  it.each(['通宝胡', '摸宝胡'])('never appends another self-draw factor to %s, including legacy payments', winType => {
    const { api, document, makeTileEl } = setup();
    const { state, msg } = baoLedgerFixture(winType, winType === '通宝胡' ? 64 : 32);
    for (const included of [true, false]) {
      msg.settlement.self_draw_included = included;
      const before = JSON.parse(JSON.stringify({ state, msg }));
      api.clear();
      const model = api.show(state, msg, { playerId: 'me', makeTileEl });
      expect(model.displayMultiplier).toBe(msg.han_total);
      expect(model.selfDrawDisplayFactor).toBe(1);
      expect(document.body.querySelectorAll('.round-factor').some(node => node.textContent === '自摸 ×2')).toBe(false);
      expect({ state, msg }).toEqual(before);
    }
  });

  it('does not append self-draw for a discard win or for an unknown win method', () => {
    const { api } = setup();
    const { state, msg } = ledgerFixture();
    const ron = api.buildModel(state, msg);
    expect(ron.displayMultiplier).toBe(4);
    expect(ron.selfDrawDisplayFactor).toBe(1);
    delete msg.win_ron; delete state.win_ron; delete msg.win_type; delete state.win_type; delete msg.settlement;
    const unknown = api.buildModel(state, msg);
    expect(unknown.ordinarySelfDraw).toBe(false);
    expect(unknown.displayMultiplier).toBe(4);
    expect(unknown.displayBreakdown.some(item => item.name_cn === '自摸')).toBe(false);
  });

  it('respects a recorded self-draw factor already included in the original total', () => {
    const { api } = setup();
    const { state, msg } = ordinaryFixture();
    msg.han_total = 16;
    msg.settlement.self_draw_included = true;
    const included = api.buildModel(state, msg);
    expect(included.displayMultiplier).toBe(16);
    expect(included.displayBreakdown.filter(item => item.name_cn === '自摸')).toEqual([{ name_cn: '自摸', multiplier: 2 }]);
    msg.han_breakdown.push({ name_cn: '自摸', multiplier: 2 });
    const existing = api.buildModel(state, msg);
    expect(existing.displayMultiplier).toBe(16);
    expect(existing.displayBreakdown.filter(item => item.name_cn === '自摸')).toHaveLength(1);
  });
});
