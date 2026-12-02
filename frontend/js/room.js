/* Room preparation. Seat ownership and start permission are validated by the server. */
const ROOM_ID = new URLSearchParams(window.location.search).get('room') || '';
const ROOM_API = `/api/rooms/${encodeURIComponent(ROOM_ID)}`;
const CIRCLES = [1, 2, 4, 8];
let playerId = null;
let currentRoom = null;
let busy = false;
let stopped = false;
let pollTimer = null;
let readVersion = 0;
let seatsKey = '';
let nameBusy = false;

function seatsOf(room) {
  return Array.isArray(room?.seats) ? room.seats : [];
}

function seatCount(room) {
  return (room?.seat_count ?? room?.max_players ?? seatsOf(room).length) === 3 ? 3 : 4;
}

function wasKicked(room, id = playerId) {
  return (room?.kicked_player_ids || []).includes(id);
}

function showRemoved() {
  stopped = true;
  readVersion += 1;
  clearTimeout(pollTimer);
  setMessage('你已被房主移出房间，请返回大厅。');
  document.getElementById('room-status').textContent = '已移出房间';
  document.getElementById('sync-state').textContent = '已退出此房间';
  document.getElementById('room-content').hidden = true;
  document.getElementById('room-start-panel').hidden = true;
  document.getElementById('player-name-form').hidden = true;
}

function isMember(room, id) {
  return seatsOf(room).some(seat => seat.player_id === id && !seat.is_ai);
}

function roomControls(room, id, pending = false) {
  const seats = seatsOf(room);
  const occupied = seats.filter(seat => seat.occupied || seat.player_id).length;
  const isHost = room?.host_id === id;
  const waiting = room?.status === 'waiting' && !room?.match_complete && !wasKicked(room, id);
  const count = seatCount(room);
  const missingReturns = (room?.rematch_required_ids || []).filter(pid => !(room.rematch_returned_ids || []).includes(pid));
  const requiredReady = room?.preparation_required_ids || seats.filter(seat => seat.player_id && !seat.is_ai && seat.player_id !== room.host_id).map(seat => seat.player_id);
  const readyIds = room?.preparation_ready_ids || [];
  const missingReady = requiredReady.filter(pid => !readyIds.includes(pid));
  return { isHost, waiting, occupied, count, missingReturns, missingReady, readyIds,
    isReady: readyIds.includes(id),
    canReady: waiting && isMember(room, id) && !isHost && !missingReturns.includes(id) && !pending,
    canEdit: isHost && waiting && !pending,
    canStart: isHost && waiting && occupied === count && missingReturns.length === 0 && missingReady.length === 0 && !pending };
}

function seatName(seat) {
  if (!seat.player_id) return '等待好友';
  if (seat.display_name) return seat.display_name;
  if (seat.is_ai) {
    const botNumber = /^ai_player_(\d+)$/.exec(seat.player_id);
    return `电脑 ${botNumber ? Number(botNumber[1]) + 1 : seat.index + 1}`;
  }
  return seat.player_id.startsWith('p_') ? `牌友 ${seat.player_id.slice(-4)}` : seat.player_id;
}

function inviteUrl(origin = window.location.origin) {
  return `${origin}/room.html?room=${encodeURIComponent(ROOM_ID)}`;
}

function gameUrl() {
  return `game.html?room=${encodeURIComponent(ROOM_ID)}&player=${encodeURIComponent(playerId)}`;
}

function setMessage(message = '') {
  const error = document.getElementById('room-error');
  error.textContent = message;
  error.hidden = !message;
}

async function requestRoom(path = '', options = {}) {
  let response;
  try {
    response = await fetch(`${ROOM_API}${path}`, {
      ...options,
      headers: { 'Content-Type': 'application/json', ...options.headers },
    });
  } catch {
    throw new Error('无法连接房间，请检查网络后重试。');
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = typeof result.detail === 'string' ? result.detail : null;
    const message = detail || ({404:'房间不存在，服务可能已重启，请返回大厅重新建房。',403:'只有房主可以操作此设置。',409:'房间状态已变化，请稍后再试。'})[response.status] || '操作未成功，请稍后重试。';
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return result;
}

function navigateGame() {
  stopped = true;
  clearTimeout(pollTimer);
  window.location.href = gameUrl();
}

function renderSeats(room, controls) {
  const key = JSON.stringify([room.seats, controls.count, room.host_id, controls.canEdit, controls.missingReturns, controls.readyIds]);
  if (key === seatsKey) return;
  seatsKey = key;
  const container = document.getElementById('room-seats');
  container.replaceChildren();
  const cards = Array.from({length:4}, (_, index) => seatsOf(room).find(seat => seat.index === index) || {index});
  for (const seat of cards) {
    const closed = seat.index >= controls.count;
    const card = document.createElement('article');
    card.className = 'seat-card';
    card.classList.toggle('is-empty', !seat.player_id);
    card.classList.toggle('is-bot', Boolean(seat.is_ai));
    card.classList.toggle('is-me', seat.player_id === playerId);
    card.classList.toggle('is-closed', closed);
    card.dataset.seat = seat.index;
    const wind = document.createElement('span');
    wind.className = 'seat-wind';
    wind.textContent = ['东', '南', '西', '北'][seat.index] || '';
    const avatar = document.createElement('span');
    avatar.className = 'seat-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = closed ? '休' : !seat.player_id ? '＋' : seat.is_ai ? '机' : seat.player_id === playerId ? '我' : '友';
    const name = document.createElement('strong');
    name.className = 'seat-name';
    name.textContent = closed ? '北位已关闭' : seatName(seat);
    name.title = seat.display_name || seat.player_id || '空位';
    const details = document.createElement('div');
    details.className = 'seat-details';
    const awaitingReturn = controls.missingReturns.includes(seat.player_id);
    if (seat.player_id === room.host_id) {
      const badge = document.createElement('span');
      badge.className = 'seat-badge host';
      badge.textContent = awaitingReturn ? '房主 · 等待回房' : '房主';
      details.append(badge);
    } else if (seat.player_id) {
      const badge = document.createElement('span');
      const ready = seat.is_ai || controls.readyIds.includes(seat.player_id);
      badge.className = `seat-badge${ready && !awaitingReturn ? ' is-ready' : ''}`;
      badge.textContent = awaitingReturn ? '等待回房' : seat.is_ai ? '电脑 · 已准备' : ready ? '已准备' : '未准备';
      details.append(badge);
    }
    card.append(wind, avatar, name, details);
    if (controls.isHost && controls.waiting && !closed && seat.player_id !== playerId) {
      const action = document.createElement('button');
      action.type = 'button';
      action.className = `seat-button${seat.player_id ? ' remove' : ''}`;
      action.textContent = seat.player_id ? (seat.is_ai ? '移除电脑' : '移除玩家') : '添加电脑';
      action.disabled = !controls.canEdit;
      action.setAttribute('aria-label', `${action.textContent}，${['东','南','西','北'][seat.index]}位`);
      action.onclick = () => seat.player_id ? removePlayer(seat.player_id) : addBot(seat.index);
      card.append(action);
    }
    if (seat.index === 3 && controls.isHost && controls.waiting) {
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = closed ? 'seat-button restore-seat' : 'seat-close';
      toggle.textContent = closed ? '恢复四人' : '×';
      toggle.title = closed ? '恢复北位，四人麻将' : '关闭北位，改为三人麻将';
      toggle.setAttribute('aria-label', toggle.title);
      toggle.disabled = !controls.canEdit;
      toggle.onclick = () => setSeatCount(closed ? 4 : 3);
      card.append(toggle);
    }
    container.append(card);
  }
}

function renderRoom(room) {
  const controls = roomControls(room, playerId, busy);
  document.getElementById('room-content').hidden = false;
  document.getElementById('room-start-panel').hidden = false;
  document.getElementById('room-name').textContent = room.name || '好友房';
  document.title = `${room.name || '好友房'} · 长春麻将`;
  document.getElementById('room-status').textContent = room.match_complete ? '对局已完成' : ({waiting:'准备中',playing:'对局中',ended:'本局已结束'})[room.status] || '房间';
  document.getElementById('seat-count').textContent = `${controls.occupied} / ${controls.count}`;
  document.getElementById('host-note').textContent = controls.isHost ? '其他真人准备好后可开局' : controls.isReady ? '已准备，等待房主开局' : '确认设置后点击准备';
  document.getElementById('settings-owner-note').textContent = controls.isHost ? (controls.waiting ? '修改后自动保存' : '设置已锁定') : '由房主设置';
  const circleSelect = document.getElementById('room-circles');
  circleSelect.disabled = !controls.canEdit;
  circleSelect.value = String(room.settings?.circles || 1);
  const scoreInput = document.getElementById('room-starting-score');
  const editingScore = document.activeElement === scoreInput;
  scoreInput.disabled = !controls.canEdit;
  // Polling must not replace a number while the host is still typing it.
  if (!editingScore && !busy) scoreInput.value = String(room.settings?.starting_score ?? 0);
  const mySeat = seatsOf(room).find(seat => seat.player_id === playerId && !seat.is_ai);
  document.getElementById('player-name-form').hidden = !mySeat;
  const nameInput = document.getElementById('player-name');
  if (mySeat && document.activeElement !== nameInput && !nameBusy) nameInput.value = seatName(mySeat);
  nameInput.disabled = nameBusy;
  document.getElementById('save-player-name').disabled = nameBusy;
  renderSeats(room, controls);

  const fill = document.getElementById('fill-bots');
  fill.hidden = !controls.isHost || !controls.waiting || controls.occupied === controls.count;
  fill.disabled = !controls.canEdit;
  const start = document.getElementById('start-game');
  start.hidden = room.status !== 'waiting' || Boolean(room.match_complete);
  start.disabled = controls.isHost ? !controls.canStart : !controls.canReady;
  start.classList.toggle('is-ready', !controls.isHost && controls.isReady);
  start.setAttribute('aria-pressed', String(!controls.isHost && controls.isReady));
  start.textContent = busy ? '正在处理…' : controls.isHost ? '开始对局' : controls.isReady ? '已准备 · 取消' : '准备';
  const returnGame = document.getElementById('return-game');
  returnGame.hidden = room.status !== 'ended' || Boolean(room.match_complete) || !isMember(room, playerId);
  returnGame.href = gameUrl();
  const results = document.getElementById('view-results');
  results.hidden = !room.match_complete;
  results.href = `results.html?room=${encodeURIComponent(ROOM_ID)}`;
  const title = document.getElementById('start-title');
  const help = document.getElementById('start-help');
  if (room.match_complete) {
    title.textContent = '约定圈数已完成';
    help.textContent = '可以查看本次对局的总成绩，或返回大厅再开一桌。';
  } else if (room.status === 'ended') {
    title.textContent = '本局已经结束';
    help.textContent = '返回牌桌查看结算，所有玩家准备后继续下一局。';
  } else if (room.status === 'playing') {
    title.textContent = '对局已经开始';
    help.textContent = '正在进入牌桌…';
  } else {
    title.textContent = controls.missingReturns.length ? `还有 ${controls.missingReturns.length} 人待回房`
      : controls.occupied !== controls.count ? `还差 ${controls.count - controls.occupied} 个席位`
      : controls.missingReady.length ? `未准备：${seatsOf(room).filter(seat => controls.missingReady.includes(seat.player_id)).map(seatName).join('、')}`
      : '全员已准备，可开始对局';
    title.title = title.textContent;
    help.textContent = '开局随机座位与庄家';
  }
}

async function refreshRoom(force = false) {
  if (stopped || (busy && !force)) return;
  clearTimeout(pollTimer);
  const version = ++readVersion;
  try {
    const room = await requestRoom();
    if (version !== readVersion || stopped) return;
    currentRoom = room;
    if (wasKicked(room)) { showRemoved(); return; }
    renderRoom(room);
    document.getElementById('sync-state').textContent = '房间已同步';
    if (room.status === 'playing' && isMember(room, playerId)) navigateGame();
  } catch (error) {
    if (version !== readVersion || stopped) return;
    document.getElementById('sync-state').textContent = '同步中断，正在重试';
    if (error.status === 404) {
      stopped = true;
      setMessage(error.message);
      document.getElementById('room-start-panel').hidden = true;
      document.getElementById('room-content').hidden = true;
    }
  } finally {
    if (!stopped && version === readVersion) pollTimer = setTimeout(refreshRoom, 1000);
  }
}

async function changeRoom(operation) {
  if (busy || stopped || !roomControls(currentRoom, playerId).canEdit) return;
  busy = true;
  readVersion += 1;
  clearTimeout(pollTimer);
  setMessage();
  renderRoom(currentRoom);
  try {
    await operation();
  } catch (error) {
    setMessage(error.message);
  } finally {
    busy = false;
    await refreshRoom(true);
    if (currentRoom && !stopped) renderRoom(currentRoom);
  }
}

function addBot(seatIndex) {
  return changeRoom(() => requestRoom('/bots', { method:'POST', body:JSON.stringify({player_id:playerId,seat_index:seatIndex}) }));
}

function removeBot(seatIndex) {
  return changeRoom(() => requestRoom(`/bots/${seatIndex}?player_id=${encodeURIComponent(playerId)}`, { method:'DELETE' }));
}

function removePlayer(targetId) {
  if (!targetId || targetId === playerId) return;
  return changeRoom(() => requestRoom(`/players/${encodeURIComponent(targetId)}?player_id=${encodeURIComponent(playerId)}`, {method:'DELETE'}));
}

function setSeatCount(count) {
  if (![3, 4].includes(count)) return;
  return changeRoom(() => requestRoom('/settings', {method:'PATCH', body:JSON.stringify({player_id:playerId,seat_count:count})}));
}

function setCircles(value) {
  const circles = Number(value);
  if (!CIRCLES.includes(circles)) return;
  return changeRoom(() => requestRoom('/settings', { method:'PATCH', body:JSON.stringify({player_id:playerId,circles}) }));
}

function validStartingScore(value) {
  const text = String(value).trim();
  return /^\d+$/.test(text) && Number.isSafeInteger(Number(text)) && Number(text) <= 1000000;
}

function setStartingScore(value) {
  if (!roomControls(currentRoom, playerId, busy).canEdit) return;
  const input = document.getElementById('room-starting-score');
  if (!validStartingScore(value)) {
    input.setAttribute('aria-invalid', 'true');
    setMessage('起始积分须为 0～1000000 的整数。');
    return;
  }
  input.setAttribute('aria-invalid', 'false');
  const starting_score = Number(value);
  if (starting_score === (currentRoom.settings?.starting_score ?? 0)) { setMessage(); return; }
  return changeRoom(() => requestRoom('/settings', { method:'PATCH', body:JSON.stringify({player_id:playerId,starting_score}) }));
}

function fillBots() {
  return changeRoom(async () => {
    for (let attempt = 0; attempt < seatCount(currentRoom); attempt++) {
      const room = await requestRoom();
      const empty = seatsOf(room).find(seat => !seat.player_id);
      if (!empty) return;
      await requestRoom('/bots', {method:'POST',body:JSON.stringify({player_id:playerId,seat_index:empty.index})});
    }
  });
}

async function startGame() {
  if (!roomControls(currentRoom, playerId, busy).canStart) return;
  const score = document.getElementById('room-starting-score').value;
  if (!validStartingScore(score)) { setStartingScore(score); return; }
  if (Number(score) !== (currentRoom.settings?.starting_score ?? 0)) {
    await setStartingScore(score);
    if (Number(score) !== currentRoom.settings?.starting_score || !roomControls(currentRoom, playerId, busy).canStart) return;
  }
  return changeRoom(async () => {
    await requestRoom('/start', {method:'POST',body:JSON.stringify({player_id:playerId})});
    navigateGame();
  });
}


async function togglePreparationReady() {
  const controls = roomControls(currentRoom, playerId, busy);
  if (stopped || !controls.canReady) return;
  const ready = !controls.isReady;
  busy = true;
  readVersion += 1;
  clearTimeout(pollTimer);
  setMessage();
  renderRoom(currentRoom);
  try {
    currentRoom = await requestRoom('/ready', {method:'PATCH', body:JSON.stringify({player_id:playerId, ready})});
  } catch (error) {
    setMessage(error.message);
  } finally {
    busy = false;
    await refreshRoom(true);
    if (currentRoom && !stopped) renderRoom(currentRoom);
  }
}

async function copyInvite() {
  const input = document.getElementById('invite-link');
  const feedback = document.getElementById('invite-feedback');
  try {
    await navigator.clipboard.writeText(input.value);
    feedback.textContent = '邀请链接已复制';
  } catch {
    input.focus();
    input.select();
    let copied = false;
    try { copied = document.execCommand('copy'); } catch { /* Keep the link selected. */ }
    feedback.textContent = copied ? '邀请链接已复制' : '链接已选中，请复制后发给好友';
  }
}

async function savePlayerName(event) {
  event?.preventDefault();
  if (nameBusy || stopped || !isMember(currentRoom, playerId)) return;
  const display_name = document.getElementById('player-name').value.trim();
  if (!display_name || [...display_name].length > 16 || /[\u0000-\u001f\u007f-\u009f]/.test(display_name)) {
    setMessage('昵称请输入 1～16 个字。');
    return;
  }
  nameBusy = true;
  setMessage();
  document.getElementById('save-player-name').disabled = true;
  try {
    await requestRoom('/players/name', {method:'PATCH',body:JSON.stringify({player_id:playerId,display_name})});
    localStorage.setItem('mahjong_player_name', display_name);
    document.getElementById('save-player-name').textContent = '已保存';
  } catch (error) {
    setMessage(error.message);
  } finally {
    nameBusy = false;
    await refreshRoom(true);
    if (currentRoom && !stopped) renderRoom(currentRoom);
  }
}

async function initRoom() {
  if (!ROOM_ID) { setMessage('缺少房间信息，请返回大厅创建或加入房间。'); return; }
  playerId = localStorage.getItem('mahjong_player_id');
  if (!playerId) {
    playerId = 'p_' + Math.random().toString(36).slice(2,10) + Date.now().toString(36);
    localStorage.setItem('mahjong_player_id', playerId);
  }
  document.getElementById('room-code').textContent = `房间 ${ROOM_ID.slice(0,8).toUpperCase()}`;
  document.getElementById('invite-link').value = inviteUrl();
  if (window.MahjongLan) {
    window.MahjongLan.mount(document.getElementById('room-lan-access'), inviteUrl);
  } else {
    document.getElementById('local-link-note').hidden = !['localhost','127.0.0.1','[::1]'].includes(window.location.hostname);
    document.getElementById('copy-invite').addEventListener('click', copyInvite);
  }
  document.getElementById('player-name-form').addEventListener('submit', savePlayerName);
  document.getElementById('player-name').addEventListener('input', () => { document.getElementById('save-player-name').textContent = '保存'; });
  document.getElementById('invite-link').addEventListener('click', event => event.target.select());
  document.getElementById('room-circles').addEventListener('change', event => setCircles(event.target.value));
  const scoreInput = document.getElementById('room-starting-score');
  scoreInput.addEventListener('change', event => setStartingScore(event.target.value));
  scoreInput.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); setStartingScore(event.target.value); }
  });
  document.getElementById('fill-bots').addEventListener('click', fillBots);
  document.getElementById('start-game').addEventListener('click', () => {
    if (currentRoom?.host_id === playerId) startGame();
    else togglePreparationReady();
  });
  try {
    const room = await requestRoom();
    if (wasKicked(room)) { showRemoved(); return; }
    const needsReturn = room.status === 'waiting' && roomControls(room, playerId).missingReturns.includes(playerId);
    if (!isMember(room, playerId) || needsReturn) {
      if (room.status !== 'waiting') {
        currentRoom = room;
        renderRoom(room);
        setMessage('这桌已经开始，请返回大厅加入其他准备中的房间。');
        return;
      }
      const display_name = localStorage.getItem('mahjong_player_name');
      const joined = await requestRoom('/join', {method:'POST',body:JSON.stringify({player_id:playerId,...(display_name ? {display_name} : {})})});
      if (joined.room_id && joined.room_id !== ROOM_ID) {
        window.location.href = `room.html?room=${encodeURIComponent(joined.room_id)}`;
        return;
      }
    }
    await refreshRoom(true);
  } catch (error) {
    setMessage(error.message);
    document.getElementById('sync-state').textContent = '未能进入房间';
  }
}

document.addEventListener('DOMContentLoaded', initRoom);
window.addEventListener('pagehide', () => { stopped = true; clearTimeout(pollTimer); });
