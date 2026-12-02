import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../js/results.js', import.meta.url), 'utf8');
it('uses the historical dealer after seats change',()=>{
 const {api}=environment();
 const hand={seats:[{player_id:'a',seat_index:0},{player_id:'b',seat_index:1}],settlement:{dealer_idx:1,rows:[]}};
 expect(api.handFinancialRows(hand,[{player_id:'a',seat_index:1},{player_id:'b',seat_index:0}]).filter(r=>r.dealer).map(r=>r.player_id)).toEqual(['b']);
});

it('summarizes closed discard win and cover without a 点炮胡 suffix',()=>{
  const {api}=environment();
  const text=api.handOutcome({winner_id:'a',winner_name:'张三',win_ron:true,win_discarder_id:'b',win_type:'点炮胡',
    han_breakdown:[{name_cn:'门前清'}],settlement:{payment_mode:'cover'}},[{player_id:'a',display_name:'张三'},{player_id:'b',display_name:'李四'}]);
  expect(text).toContain('门清');expect(text).toContain('包赔');expect(text).not.toContain('点炮胡');
});
it.each([['自摸','屁胡自摸'],['摸宝胡','屁胡摸宝'],['通宝胡','屁胡通宝']])('names an unmodified hand for %s',(win_type,expected)=>{
  const {api}=environment();
  expect(api.handOutcome({winner_id:'a',win_ron:false,win_type,han_breakdown:[]},[])).toContain(expected);
});
it('omits closed and single labels from seven pairs',()=>{
  const {api}=environment();
  const text=api.handOutcome({winner_id:'a',win_ron:false,win_type:'通宝胡',han_breakdown:[{name_cn:'小七对'},{name_cn:'门前清'},{name_cn:'单吊'}]},[]);
  expect(text).toContain('小七对通宝');expect(text).not.toContain('门清');expect(text).not.toContain('单吊');
});

function environment({ search = '?room=test-room', response, viewer = 'me' } = {}) {
  const nodes = new Map();
  function node(tag = 'div') {
    return {
      tagName: tag.toUpperCase(), children: [], dataset: {}, attributes: {},
      hidden: false, disabled: false, textContent: '', className: '',
      classList: { toggle: vi.fn() },
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      setAttribute(name, value) { this.attributes[name] = value; },
      addEventListener: vi.fn(), querySelectorAll: () => [],
      set innerHTML(_) { throw new Error('User-controlled HTML must not be injected'); },
    };
  }
  const document = {
    hidden: false,
    createElement: node,
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); },
    addEventListener: vi.fn(),
  };
  const fetch = vi.fn(async () => response || { ok: true, json: async () => fixture() });
  const context = vm.createContext({
    document, fetch, URLSearchParams, Intl, console,
    localStorage: { getItem: () => viewer },
    window: { location: { search }, addEventListener: vi.fn() },
    setInterval: vi.fn(() => 1), clearInterval: vi.fn(),
  });
  vm.runInContext(source, context);
  return { api: context.MahjongResults, nodes, context, fetch };
}

function fixture() {
  return {
    host_id: 'me', status: 'ended', match_complete: true, target_circles: 1,
    completed_circles: 1, round_number: 4,
    players: [
      { player_id: 'me', seat_index: 0, is_ai: false, score: 1060, net_score: 60, wins: 2 },
      { player_id: 'friend', seat_index: 1, is_ai: false, score: 990, net_score: -10, wins: 1 },
      { player_id: 'ai_player_2', seat_index: 2, is_ai: true, score: 980, net_score: -20, wins: 0 },
      { player_id: 'ai_player_3', seat_index: 3, is_ai: true, score: 970, net_score: -30, wins: 0 },
    ],
    hands: [{ round_number: 1, winner_id: 'me', win_type: '自摸', seats: [
      { player_id: 'me', seat_index: 0, score: 1012, delta: 12, side_payment: 0 },
      { player_id: 'friend', seat_index: 1, score: 996, delta: -4, side_payment: 0 },
      { player_id: 'ai_player_2', seat_index: 2, score: 996, delta: -4, side_payment: 0 },
      { player_id: 'ai_player_3', seat_index: 3, score: 996, delta: -4, side_payment: 0 },
    ] }],
  };
}

async function initialized(options) {
  const env = environment(options);
  env.api.init();
  await new Promise(resolve => setTimeout(resolve, 0));
  return env;
}

describe('results page', () => {
  it('formats signed scores without a negative zero', () => {
    const { api } = environment();
    expect(api.formatScore(60, true)).toBe('+60');
    expect(api.formatScore(-20, true)).toBe('-20');
    expect(api.formatScore(-0, true)).toBe('0');
    expect(api.formatScore(1000)).toBe('1,000');
    expect(api.formatScore(undefined)).toBe('—');
  });

  it('gives tied totals the same rank and preserves seat order', () => {
    const { api } = environment();
    const players = [{ seat_index: 2, score: 1000 }, { seat_index: 1, score: 1020 }, { seat_index: 0, score: 1020 }, { seat_index: 3, score: 960 }];
    const result = api.rankedPlayers(players);
    expect(result.map(player => player.rank)).toEqual([1, 1, 3, 4]);
    expect(result.map(player => player.seat_index)).toEqual([0, 1, 2, 3]);
    expect(players[0].seat_index).toBe(2);
  });

  it('uses each historical seat snapshot after an AI seat changes owner', () => {
    const { api } = environment();
    const hand = { seats: [{ player_id: 'ai_player_1', seat_index: 1, delta: 20, score: 1020 }], winner_id: 'ai_player_1', win_type: '摸宝胡' };
    const currentPlayers = [{ player_id: 'new_friend', seat_index: 1, score: 1020 }];
    expect(api.historySeats(hand, currentPlayers)[0].player_id).toBe('ai_player_1');
    expect(api.handOutcome(hand, currentPlayers)).toBe('电脑 2 · 摸宝自摸');
  });

  it('loads results and shows the viewer net, total, and final ranking', async () => {
    const { fetch, nodes } = await initialized();
    expect(fetch).toHaveBeenCalledWith('/api/rooms/test-room/results', { cache: 'no-store' });
    expect(nodes.get('results-title').textContent).toBe('整场成绩');
    expect(nodes.get('personal-net').textContent).toBe('+60');
    expect(nodes.get('personal-detail').textContent).toBe('累计 1,060 分 · 胡牌 2 次');
    expect(nodes.get('ranking-list').children).toHaveLength(4);
    expect(nodes.get('results-return-room').hidden).toBe(true);
  });

  it('shows a return room link for a partially completed match', async () => {
    const data = fixture(); data.match_complete = false; data.completed_circles = 0;
    const { nodes } = await initialized({ response: { ok: true, json: async () => data } });
    expect(nodes.get('results-title').textContent).toBe('阶段战绩');
    expect(nodes.get('results-return-room').hidden).toBe(false);
    expect(nodes.get('results-return-room').href).toBe('room.html?room=test-room');
  });

  it('renders player names as text even when they contain HTML', async () => {
    const data = fixture(); data.players[1].player_id = '<img src=x onerror=alert(1)>';
    const { nodes } = await initialized({ response: { ok: true, json: async () => data } });
    const row = nodes.get('ranking-list').children[1];
    expect(row.children[1].children[0].textContent).toBe('<img src=x onerror=alert(1)>');
  });

  it('renders a clear empty state before the first settlement', async () => {
    const data = fixture(); data.hands = [];
    const { nodes } = await initialized({ response: { ok: true, json: async () => data } });
    expect(nodes.get('results-empty').hidden).toBe(false);
    expect(nodes.get('results-content').hidden).toBe(true);
  });

  it('reports missing room and expired server records safely', async () => {
    const missing = await initialized({ search: '' });
    expect(missing.fetch).not.toHaveBeenCalled();
    expect(missing.nodes.get('results-message').textContent).toContain('缺少房间信息');
    const gone = await initialized({ response: { ok: false, status: 404 } });
    expect(gone.nodes.get('results-message').textContent).toContain('战绩已清空');
  });

  it('handles spectators without a personal result and labels draws', async () => {
    const data = fixture(); data.hands[0].winner_id = null;
    const { nodes, api } = await initialized({ viewer: 'spectator', response: { ok: true, json: async () => data } });
    expect(nodes.get('personal-result').hidden).toBe(true);
    expect(api.handOutcome(data.hands[0], data.players)).toBe('流局');
  });

  it('renders self-draw and discard-loss counts supplied by stable player identity', async () => {
    const data = fixture();
    Object.assign(data.players[0], { self_draw_wins: 2, discard_losses: 1 });
    const { nodes } = await initialized({ response: { ok: true, json: async () => data } });
    expect(nodes.get('ranking-list').children[0].children.slice(4).map(node => node.textContent)).toEqual(['2', '2', '1']);
    expect(nodes.get('ranking-list').children[1].children.slice(5).map(node => node.textContent)).toEqual(['—', '—']);
  });

  it.each([['自摸', '自摸'], ['摸宝胡', '摸宝自摸'], ['通宝胡', '通宝自摸']])('labels %s as %s', (type, label) => {
    const { api } = environment(); const data = fixture(); const hand = data.hands[0];
    hand.win_type = type;
    expect(api.handOutcome(hand, data.players, 'me')).toBe(`我 · ${label}`);
  });

  it('resolves the discarder from the old seat snapshot after current seats have moved', () => {
    const { api } = environment(); const data = fixture(); const hand = data.hands[0];
    hand.win_type = '点炮胡'; hand.win_ron = true; hand.win_discarder_idx = 1;
    data.players[1].player_id = 'someone-else';
    expect(api.handWinInfo(hand, data.players).discarderId).toBe('friend');
    expect(api.handOutcome(hand, data.players, 'me')).toBe('我 · 点炮胡 · friend点炮');
    expect(api.handFinancialRows(hand, data.players).find(row => row.player_id === 'friend').discarder).toBe(true);
  });

  it('maps financial rows by player ID and preserves ledger amounts without recalculating rules', () => {
    const { api } = environment(); const data = fixture(); const hand = data.hands[0];
    hand.settlement = { rows: [
      { player_id: 'friend', hu_net: -4, egg_net: 1, kong_net: -2, four_winds_net: 0, other_net: 0, net: -5 },
      { player_id: 'me', hu_net: 12, egg_net: 3, kong_net: -2, four_winds_net: 1, other_net: 0, net: 14 },
    ] };
    const before = JSON.parse(JSON.stringify(hand));
    const rows = api.handFinancialRows(hand, data.players);
    expect(rows.slice(0, 2).map(row => [row.player_id, row.hu, row.egg, row.kong, row.fourWinds, row.total])).toEqual([
      ['me', 12, 3, -2, 1, 14], ['friend', -4, 1, -2, 0, -5],
    ]);
    expect(hand).toEqual(before);
  });

  it('recovers only known old totals and never invents separate egg or kong amounts', () => {
    const { api } = environment(); const data = fixture(); const hand = data.hands[0];
    hand.seats[0].delta = 17; hand.seats[0].side_payment = 5;
    delete hand.seats[1].side_payment;
    const rows = api.handFinancialRows(hand, data.players);
    expect([rows[0].hu, rows[0].side, rows[0].egg, rows[0].kong, rows[0].fourWinds, rows[0].total]).toEqual([12, 5, null, null, null, 17]);
    expect(rows[1].hu).toBeNull();
    expect(rows[0].incomplete).toBe(true);
  });

  it('allows a completed-match member to return once and retries a failed request', async () => {
    const env = await initialized();
    expect(env.nodes.get('results-rematch').hidden).toBe(false);
    let resolveRequest;
    env.fetch.mockImplementationOnce(() => new Promise(resolve => { resolveRequest = resolve; }));
    const first = env.api.returnToRoom(); env.api.returnToRoom();
    expect(env.fetch).toHaveBeenCalledTimes(2);
    expect(env.nodes.get('results-rematch').disabled).toBe(true);
    resolveRequest({ ok: false, json: async () => ({ detail: '房间暂不可用' }) });
    await first;
    expect(env.nodes.get('results-message').textContent).toBe('房间暂不可用');
    expect(env.nodes.get('results-rematch').disabled).toBe(false);
    env.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'same-next-room' }) });
    await env.api.returnToRoom();
    expect(env.context.window.location.href).toBe('room.html?room=same-next-room');
    expect(JSON.parse(env.fetch.mock.calls.at(-1)[1].body)).toEqual({ player_id: 'me' });
  });

  it('does not offer rematch to spectators or before match completion', async () => {
    const spectator = await initialized({ viewer: 'spectator' });
    expect(spectator.nodes.get('results-rematch').hidden).toBe(true);
    await spectator.api.returnToRoom(); expect(spectator.fetch).toHaveBeenCalledTimes(1);
    const data = fixture(); data.match_complete = false;
    const unfinished = await initialized({ response: { ok: true, json: async () => data } });
    expect(unfinished.nodes.get('results-rematch').hidden).toBe(true);
    await unfinished.api.returnToRoom(); expect(unfinished.fetch).toHaveBeenCalledTimes(1);
  });
});
