import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const roomCode = readFileSync(new URL('../js/room.js', import.meta.url), 'utf8');
const lobbyCode = readFileSync(new URL('../js/lobby.js', import.meta.url), 'utf8');

function environment(code = roomCode) {
  const nodes = new Map();
  const node = () => ({
    textContent: '', value: '', hidden: false, disabled: false, title: '', href: '',
    dataset: {}, children: [], className: '', style: {},
    classList: { toggle: vi.fn(), add: vi.fn(), remove: vi.fn() },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    setAttribute: vi.fn(), addEventListener: vi.fn(), focus: vi.fn(), select: vi.fn(),
  });
  const document = {
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); },
    createElement: node,
    addEventListener: vi.fn(), activeElement:null,
    execCommand: vi.fn(() => false),
  };
  const window = {
    location: { href: '', origin: 'http://192.168.1.20:8768', hostname: '192.168.1.20', host: '192.168.1.20:8768', search: '?room=room-123' },
    addEventListener: vi.fn(),
  };
  const fetch = vi.fn();
  const sandbox = vm.createContext({
    document, window, fetch, URLSearchParams, encodeURIComponent,
    localStorage: { getItem: vi.fn(key => key === 'mahjong_player_id' ? 'host' : null), setItem: vi.fn() },
    navigator: {}, setTimeout: vi.fn(), clearTimeout: vi.fn(), setInterval: vi.fn(), clearInterval: vi.fn(), alert: vi.fn(), console,
  });
  vm.runInContext(code, sandbox);
  vm.runInContext("playerId = 'host'", sandbox);
  return { sandbox, window, document, fetch, nodes };
}

function room(ids = ['host', 'friend', 'ai_player_2', 'ai_player_3']) {
  return { id: 'room-123', name: '今晚一局', host_id: 'host', status: 'waiting', match_complete: false, settings: {circles:1,starting_score:1000},
    preparation_required_ids:ids.filter(id => id && id !== 'host' && !id.startsWith('ai_')),
    preparation_ready_ids:ids.filter(id => id && id !== 'host' && !id.startsWith('ai_')),
    seats: ids.map((id, index) => ({index,player_id:id,is_ai:!!id?.startsWith('ai_'),occupied:!!id})) };
}

function setRoom(env, value) {
  env.sandbox.fixture = value;
  vm.runInContext('currentRoom = fixture', env.sandbox);
}

const response = data => ({ ok:true, json:async () => data });

describe('Room preparation', () => {
  it('uses three actual seats for start gating but keeps North closed in the four-card grid', () => {
    const e=environment();const value=room(['host','friend','ai_player_2']);
    value.max_players=3;value.seat_count=3;value.settings.starting_score=0;setRoom(e,value);
    vm.runInContext('renderRoom(currentRoom)',e.sandbox);
    expect(e.nodes.get('seat-count').textContent).toBe('3 / 3');
    expect(e.nodes.get('start-game').disabled).toBe(false);
    expect(e.nodes.get('room-seats').children).toHaveLength(4);
    const north=e.nodes.get('room-seats').children[3];
    expect(north.children[2].textContent).toBe('北位已关闭');
    expect(north.children.at(-1).textContent).toBe('恢复四人');
    expect(e.nodes.get('fill-bots').hidden).toBe(true);
  });

  it('starts new score settings at zero while preserving an existing configured score', () => {
    const e=environment();const value=room();delete value.settings.starting_score;setRoom(e,value);
    vm.runInContext('renderRoom(currentRoom)',e.sandbox);expect(e.nodes.get('room-starting-score').value).toBe('0');
    value.settings.starting_score=500;vm.runInContext('renderRoom(currentRoom)',e.sandbox);
    expect(e.nodes.get('room-starting-score').value).toBe('500');
  });

  it('shows host removal controls for other humans and bots but never self', () => {
    const e=environment();setRoom(e,room());vm.runInContext('renderRoom(currentRoom)',e.sandbox);
    const cards=e.nodes.get('room-seats').children;
    expect(cards[0].children.some(child=>child.textContent==='移除玩家')).toBe(false);
    expect(cards[1].children.some(child=>child.textContent==='移除玩家')).toBe(true);
    expect(cards[2].children.some(child=>child.textContent==='移除电脑')).toBe(true);
    vm.runInContext("playerId='friend';renderRoom(currentRoom)",e.sandbox);
    expect(e.nodes.get('room-seats').children.flatMap(card=>card.children).some(child=>['移除玩家','移除电脑','×'].includes(child.textContent))).toBe(false);
  });

  it('accepts the server-moved North player and reset readiness when closing North', async () => {
    const e=environment();setRoom(e,room(['guest',null,'host','friend']));
    const changed=room(['guest','friend','host']);changed.seat_count=3;changed.preparation_ready_ids=[];
    e.fetch.mockResolvedValue(response(changed));await vm.runInContext('setSeatCount(3)',e.sandbox);
    expect(JSON.parse(e.fetch.mock.calls[0][1].body)).toEqual({player_id:'host',seat_count:3});
    expect(e.nodes.get('room-seats').children[1].children[2].textContent).toBe('friend');
    expect(e.nodes.get('start-game').disabled).toBe(true);
    expect(e.nodes.get('seat-count').textContent).toBe('3 / 3');
  });

  it('removes a selected player only through the authenticated host request', async () => {
    const e=environment();setRoom(e,room());e.fetch.mockResolvedValue(response(room(['host',null,'ai_player_2','ai_player_3'])));
    await vm.runInContext("removePlayer('friend')",e.sandbox);
    expect(e.fetch.mock.calls[0][0]).toBe('/api/rooms/room-123/players/friend?player_id=host');
    expect(e.fetch.mock.calls[0][1].method).toBe('DELETE');
    e.fetch.mockClear();await vm.runInContext("removePlayer('host')",e.sandbox);
    vm.runInContext("playerId='friend'",e.sandbox);await vm.runInContext('setSeatCount(3)',e.sandbox);
    await vm.runInContext("removePlayer('host')",e.sandbox);expect(e.fetch).not.toHaveBeenCalled();
  });

  it('stops a removed guest on polling without rejoining or entering a running game', async () => {
    const e=environment();setRoom(e,room());vm.runInContext("playerId='friend'",e.sandbox);
    const value=room(['host',null,'ai_player_2','ai_player_3']);value.kicked_player_ids=['friend'];e.fetch.mockResolvedValue(response(value));
    await vm.runInContext('refreshRoom(true)',e.sandbox);
    expect(e.nodes.get('room-error').textContent).toContain('已被房主移出');
    expect(e.nodes.get('room-content').hidden).toBe(true);
    expect(vm.runInContext('stopped',e.sandbox)).toBe(true);
    await vm.runInContext('refreshRoom(true)',e.sandbox);expect(e.fetch).toHaveBeenCalledTimes(1);
    expect(e.window.location.href).toBe('');
  });

  it('does not automatically rejoin when a removed player reloads the invitation', async () => {
    const e=environment();const value=room([null,'friend','ai_player_2','ai_player_3']);value.kicked_player_ids=['host'];
    e.fetch.mockResolvedValue(response(value));await vm.runInContext('initRoom()',e.sandbox);
    expect(e.fetch).toHaveBeenCalledTimes(1);expect(e.nodes.get('room-error').textContent).toContain('已被房主移出');
  });

  it('blocks the host until every other human is ready and shows their names', () => {
    const env = environment(); const waiting = room();
    waiting.preparation_ready_ids=[]; waiting.seats[1].display_name='还没准备的好友';
    setRoom(env, waiting); vm.runInContext('renderRoom(currentRoom)', env.sandbox);
    expect(env.nodes.get('start-game').disabled).toBe(true);
    expect(env.nodes.get('start-title').textContent).toBe('未准备：还没准备的好友');
    expect(env.nodes.get('start-title').title).toBe('未准备：还没准备的好友');
    expect(env.nodes.get('room-seats').children[1].children[3].children[0].textContent).toBe('未准备');
    waiting.preparation_ready_ids=['friend'];
    vm.runInContext('renderRoom(currentRoom)', env.sandbox);
    expect(env.nodes.get('start-game').disabled).toBe(false);
    expect(env.nodes.get('room-seats').children[1].children[3].children[0].textContent).toBe('已准备');
  });

  it('lets a guest prepare and cancel through the same usable button', async () => {
    const env = environment(); const waiting=room(); waiting.preparation_ready_ids=[];
    setRoom(env, waiting); vm.runInContext("playerId='friend'; renderRoom(currentRoom)", env.sandbox);
    expect(env.nodes.get('start-game').textContent).toBe('准备');
    expect(env.nodes.get('start-game').disabled).toBe(false);
    const ready={...waiting,preparation_ready_ids:['friend']};
    env.fetch.mockResolvedValueOnce(response(ready)).mockResolvedValueOnce(response(ready));
    await vm.runInContext('togglePreparationReady()',env.sandbox);
    expect(env.fetch.mock.calls[0][0]).toBe('/api/rooms/room-123/ready');
    expect(env.fetch.mock.calls[0][1].method).toBe('PATCH');
    expect(JSON.parse(env.fetch.mock.calls[0][1].body)).toEqual({player_id:'friend',ready:true});
    expect(env.nodes.get('start-game').textContent).toBe('已准备 · 取消');
    env.fetch.mockResolvedValueOnce(response(waiting)).mockResolvedValueOnce(response(waiting));
    await vm.runInContext('togglePreparationReady()',env.sandbox);
    expect(JSON.parse(env.fetch.mock.calls[2][1].body)).toEqual({player_id:'friend',ready:false});
    expect(env.nodes.get('start-game').textContent).toBe('准备');
  });

  it('does not send duplicate preparation changes while a request is pending', async () => {
    const env=environment(); const waiting=room(); waiting.preparation_ready_ids=[]; setRoom(env,waiting);
    vm.runInContext("playerId='friend'",env.sandbox);
    let complete;
    const ready={...waiting,preparation_ready_ids:['friend']};
    env.fetch.mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve;})).mockResolvedValueOnce(response(ready));
    const first=vm.runInContext('togglePreparationReady()',env.sandbox);
    await vm.runInContext('togglePreparationReady()',env.sandbox);
    expect(env.fetch).toHaveBeenCalledTimes(1);
    expect(env.nodes.get('start-game').disabled).toBe(true);
    complete(response(ready)); await first;
    expect(env.nodes.get('start-game').disabled).toBe(false);
  });

  it('refreshes readiness cleared by changed settings without retaining a local ready flag', () => {
    const env=environment(); const fixture=room(); setRoom(env,fixture);
    vm.runInContext("playerId='friend'; renderRoom(currentRoom)",env.sandbox);
    expect(env.nodes.get('start-game').textContent).toBe('已准备 · 取消');
    fixture.settings.circles=8; fixture.preparation_ready_ids=[];
    vm.runInContext('renderRoom(currentRoom)',env.sandbox);
    expect(env.nodes.get('start-game').textContent).toBe('准备');
    expect(env.nodes.get('room-seats').children[1].children[3].children[0].textContent).toBe('未准备');
  });

  it('requires every reserved human to return before starting a rematch', () => {
    const env = environment(); const fixture = room();
    fixture.rematch_required_ids = ['host', 'friend']; fixture.rematch_returned_ids = ['host'];
    setRoom(env, fixture);
    expect(vm.runInContext("roomControls(currentRoom, 'host').canStart", env.sandbox)).toBe(false);
    expect(vm.runInContext("roomControls(currentRoom, 'host').canEdit", env.sandbox)).toBe(true);
    vm.runInContext('renderRoom(currentRoom)', env.sandbox);
    expect(env.nodes.get('start-title').textContent).toBe('还有 1 人待回房');
    expect(env.nodes.get('start-help').textContent).toBe('开局随机座位与庄家');
    expect(env.nodes.get('start-game').disabled).toBe(true);
    expect(env.nodes.get('room-seats').children[1].children[3].children[0].textContent).toBe('等待回房');
    fixture.rematch_returned_ids.push('friend');
    vm.runInContext('renderRoom(currentRoom)', env.sandbox);
    expect(env.nodes.get('start-game').disabled).toBe(false);
    expect(env.nodes.get('room-seats').children[1].children[3].children[0].textContent).toBe('已准备');
  });

  it('registers a reserved member arriving directly at the rematch room', async () => {
    const env = environment(); const waiting = room();
    waiting.rematch_required_ids = ['host', 'friend']; waiting.rematch_returned_ids = ['friend'];
    const arrived = {...waiting, rematch_returned_ids:['host','friend']};
    env.fetch.mockResolvedValueOnce(response(waiting)).mockResolvedValueOnce(response({room_id:waiting.id,room:arrived})).mockResolvedValueOnce(response(arrived));
    await vm.runInContext('initRoom()', env.sandbox);
    const joinCall = env.fetch.mock.calls.find(([url]) => url.endsWith('/join'));
    expect(joinCall).toBeDefined();
    expect(JSON.parse(joinCall[1].body).player_id).toBe('host');
    expect(env.nodes.get('start-game').disabled).toBe(false);
  });

  it('does not send start while a reserved player is still reading the results', async () => {
    const env = environment(); const waiting = room();
    waiting.rematch_required_ids = ['host', 'friend']; waiting.rematch_returned_ids = ['host'];
    setRoom(env, waiting);
    await vm.runInContext('startGame()', env.sandbox);
    expect(env.fetch).not.toHaveBeenCalled();
  });

  it('requires four occupied seats and the waiting host to start', () => {
    const e = environment(); e.sandbox.fixture = room();
    expect(vm.runInContext("roomControls(fixture, 'host').canStart",e.sandbox)).toBe(true);
    expect(vm.runInContext("roomControls(fixture, 'friend').canStart",e.sandbox)).toBe(false);
    expect(vm.runInContext("roomControls(fixture, 'host', true).canStart",e.sandbox)).toBe(false);
    e.sandbox.fixture = room(['host',null,null,null]);
    expect(vm.runInContext("roomControls(fixture, 'host').canStart",e.sandbox)).toBe(false);
    e.sandbox.fixture.status = 'playing';
    expect(vm.runInContext("roomControls(fixture, 'host').canEdit",e.sandbox)).toBe(false);
  });

  it('copies a room-only invitation URL, without the host identity', () => {
    const e=environment();
    expect(vm.runInContext('inviteUrl()',e.sandbox)).toBe('http://192.168.1.20:8768/room.html?room=room-123');
  });

  it('keeps new-room creation on the settings page', async () => {
    const e=environment(lobbyCode);e.fetch.mockResolvedValue(response({id:'new-room'}));
    await vm.runInContext("createRoom('朋友局')",e.sandbox);
    expect(e.fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(e.fetch.mock.calls[0][1].body)).toEqual({name:'朋友局',player_id:'host'});
    expect(e.window.location.href).toBe('room.html?room=new-room');
  });

  it('sends a waiting-room join to preparation, not directly to the game', async () => {
    const e=environment(lobbyCode);e.fetch.mockResolvedValue(response({room_id:'room-123',room:{status:'waiting'}}));
    await vm.runInContext("joinRoom('room-123')",e.sandbox);
    expect(e.window.location.href).toBe('room.html?room=room-123');
  });

  it('allows reconnecting members to enter a running table', async () => {
    const e=environment(lobbyCode);e.fetch.mockResolvedValue(response({room_id:'room-123',room:{status:'playing'}}));
    await vm.runInContext("joinRoom('room-123')",e.sandbox);
    expect(e.window.location.href).toBe('game.html?room=room-123&player=host');
  });

  it('blocks guest mutation requests in the UI', async () => {
    const e=environment();setRoom(e,room());vm.runInContext("playerId='friend'",e.sandbox);
    await vm.runInContext('addBot(2)',e.sandbox);
    await vm.runInContext('setCircles(2)',e.sandbox);
    await vm.runInContext('setStartingScore(5000)',e.sandbox);
    expect(e.fetch).not.toHaveBeenCalled();
  });

  it('ignores an invalid circle count', async () => {
    const e=environment();setRoom(e,room());
    await vm.runInContext('setCircles(3)',e.sandbox);
    expect(e.fetch).not.toHaveBeenCalled();
  });

  it('accepts only whole starting scores from zero to one million', () => {
    const e=environment();
    for (const value of ['0','1000','1000000']) {
      e.sandbox.value=value;
      expect(vm.runInContext('validStartingScore(value)',e.sandbox)).toBe(true);
    }
    for (const value of ['', ' ', '-1', '1.5', '1e3', '1000001', 'NaN']) {
      e.sandbox.value=value;
      expect(vm.runInContext('validStartingScore(value)',e.sandbox)).toBe(false);
    }
  });

  it('saves starting score independently of the selected circle count', async () => {
    const e=environment();const value=room();value.settings={circles:8,starting_score:1000};setRoom(e,value);
    e.fetch.mockResolvedValue(response({...value,settings:{circles:8,starting_score:0}}));
    await vm.runInContext('setStartingScore(0)',e.sandbox);
    expect(e.fetch.mock.calls[0][0]).toBe('/api/rooms/room-123/settings');
    expect(JSON.parse(e.fetch.mock.calls[0][1].body)).toEqual({player_id:'host',starting_score:0});
    expect(e.nodes.get('room-starting-score').value).toBe('0');
    expect(e.nodes.get('room-circles').value).toBe('8');
  });

  it('preserves a focused score draft across polls, then shows the saved score after blur', () => {
    const e=environment();setRoom(e,room());vm.runInContext('renderRoom(currentRoom)',e.sandbox);
    const input=e.nodes.get('room-starting-score');input.value='250';e.document.activeElement=input;
    vm.runInContext('renderRoom(currentRoom)',e.sandbox);
    expect(input.value).toBe('250');
    e.document.activeElement=null;
    vm.runInContext('renderRoom(currentRoom)',e.sandbox);
    expect(input.value).toBe('1000');
    vm.runInContext("playerId='friend';renderRoom(currentRoom)",e.sandbox);
    expect(input.disabled).toBe(true);
    vm.runInContext("playerId='host';currentRoom.status='ended';renderRoom(currentRoom)",e.sandbox);
    expect(input.disabled).toBe(true);
  });

  it('rejects invalid starting scores without making a request', async () => {
    const e=environment();setRoom(e,room());
    await vm.runInContext("setStartingScore('1000001')",e.sandbox);
    expect(e.fetch).not.toHaveBeenCalled();
    expect(e.nodes.get('room-error').textContent).toContain('0～1000000');
  });

  it('keeps computer names tied to the player identity after seats change', () => {
    const e=environment();
    expect(vm.runInContext("seatName({player_id:'ai_player_2',is_ai:true,index:0})",e.sandbox)).toBe('电脑 3');
  });

  it('lets a seated guest save their own display name without host permissions', async () => {
    const e=environment();setRoom(e,room());vm.runInContext("playerId='friend';renderRoom(currentRoom)",e.sandbox);
    e.nodes.get('player-name').value='小明';e.fetch.mockResolvedValue(response(room()));
    await vm.runInContext('savePlayerName()',e.sandbox);
    expect(e.fetch.mock.calls[0][0]).toBe('/api/rooms/room-123/players/name');
    expect(JSON.parse(e.fetch.mock.calls[0][1].body)).toEqual({player_id:'friend',display_name:'小明'});
    expect(e.sandbox.localStorage.setItem).toHaveBeenCalledWith('mahjong_player_name','小明');
  });

  it('preserves a nickname draft while polling and displays player names as text', () => {
    const e=environment();const value=room();value.seats[0].display_name='房主昵称';setRoom(e,value);
    vm.runInContext('renderRoom(currentRoom)',e.sandbox);
    const input=e.nodes.get('player-name');expect(input.value).toBe('房主昵称');
    input.value='正在输入';e.document.activeElement=input;
    vm.runInContext('renderRoom(currentRoom)',e.sandbox);
    expect(input.value).toBe('正在输入');
    expect(vm.runInContext("seatName({player_id:'friend',display_name:'<img>玩家'})",e.sandbox)).toBe('<img>玩家');
  });

  it('rejects empty or overlong nicknames before sending a request', async () => {
    const e=environment();setRoom(e,room());
    for(const value of ['  ','名字'.repeat(9)]) {
      e.document.getElementById('player-name').value=value;
      await vm.runInContext('savePlayerName()',e.sandbox);
    }
    expect(e.fetch).not.toHaveBeenCalled();
    expect(e.nodes.get('room-error').textContent).toContain('1～16');
  });

  it('submits start once even if the host clicks twice', async () => {
    const e=environment();setRoom(e,room());
    vm.runInContext('renderRoom(currentRoom)',e.sandbox);
    let finish;e.fetch.mockImplementation(() => new Promise(resolve=>{finish=resolve}));
    const first=vm.runInContext('startGame()',e.sandbox);
    await vm.runInContext('startGame()',e.sandbox);
    expect(e.fetch).toHaveBeenCalledTimes(1);
    finish(response({status:'playing'}));await first;
    expect(e.window.location.href).toBe('game.html?room=room-123&player=host');
  });

  it('does not start with an invalid unsaved score', async () => {
    const e=environment();setRoom(e,room());vm.runInContext('renderRoom(currentRoom)',e.sandbox);
    e.nodes.get('room-starting-score').value='';
    await vm.runInContext('startGame()',e.sandbox);
    expect(e.fetch).not.toHaveBeenCalled();
    expect(e.nodes.get('room-error').textContent).toContain('起始积分');
  });

  it('does not overwrite a newer room snapshot with a stale poll', async () => {
    const e=environment();const resolvers=[];e.fetch.mockImplementation(()=>new Promise(resolve=>resolvers.push(resolve)));
    const first=vm.runInContext('refreshRoom(true)',e.sandbox);
    const second=vm.runInContext('refreshRoom(true)',e.sandbox);
    const latest=room();latest.name='新设置';resolvers[1](response(latest));await second;
    const old=room();old.name='旧设置';resolvers[0](response(old));await first;
    expect(vm.runInContext('currentRoom.name',e.sandbox)).toBe('新设置');
  });

  it('shows results for a completed match without offering another start', () => {
    const e=environment();const value=room();value.status='ended';value.match_complete=true;setRoom(e,value);
    vm.runInContext('renderRoom(currentRoom)',e.sandbox);
    expect(e.nodes.get('view-results').hidden).toBe(false);
    expect(e.nodes.get('view-results').href).toBe('results.html?room=room-123');
    expect(e.nodes.get('start-game').hidden).toBe(true);
  });

  it('falls back to selecting the invitation when clipboard access is unavailable', async () => {
    const e=environment();const input=e.document.getElementById('invite-link');input.value=vm.runInContext('inviteUrl()',e.sandbox);
    await vm.runInContext('copyInvite()',e.sandbox);
    expect(input.select).toHaveBeenCalledOnce();
    expect(e.nodes.get('invite-feedback').textContent).toBe('链接已选中，请复制后发给好友');
  });
});
