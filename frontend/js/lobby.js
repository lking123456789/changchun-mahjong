/* ============================================================
   lobby.js – Mahjong Lobby
   ============================================================ */

// 自动适配本地开发和生产环境
const API_BASE = '';
let playerId = null;
let refreshTimer = null;
const PLAYER_NAME_KEY = 'mahjong_player_name';
const deletingRooms = new Set();

/* ---------- Initialisation ---------- */
function init() {
  playerId = localStorage.getItem('mahjong_player_id');
  if (!playerId) {
    playerId = 'p_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    localStorage.setItem('mahjong_player_id', playerId);
  }

  const pidEl = document.getElementById('player-id-display');
  if (pidEl) pidEl.textContent = playerId;
  initPlayerName();
  window.MahjongLan?.mount(document.getElementById('lobby-lan-access'), origin => `${origin}/`);

  const dialog = document.getElementById('create-room-dialog');
  document.getElementById('btn-create-room').addEventListener('click', () => {
    document.getElementById('create-room-error').textContent = '';
    dialog.showModal();
    document.getElementById('room-name').focus();
  });
  document.getElementById('btn-close-room-dialog').addEventListener('click', () => dialog.close());
  document.getElementById('create-room-form').addEventListener('submit', event => {
    event.preventDefault();
    createRoom(document.getElementById('room-name').value);
  });

  fetchRooms();
  refreshTimer = setInterval(fetchRooms, 3000);
}

/* ---------- Nickname (separate from the stable player identity) ---------- */
function normalizePlayerName(value) {
  if (typeof value !== 'string') return undefined;
  const name = value.trim();
  if (!name || Array.from(name).length > 16 || /[\u0000-\u001f\u007f-\u009f]/.test(name)) return undefined;
  return name;
}

function initPlayerName() {
  const input = document.getElementById('player-name');
  const form = document.getElementById('player-name-form');
  const status = document.getElementById('player-name-status');
  if (!input || !form || !status) return;
  const savedName = normalizePlayerName(localStorage.getItem(PLAYER_NAME_KEY));
  input.value = savedName || '';
  status.textContent = savedName ? '已保存，进房后使用此昵称' : '最多 16 字，未设置时使用默认昵称';
  input.addEventListener('input', () => {
    input.removeAttribute('aria-invalid');
    status.classList.remove('is-error');
    status.textContent = '最多 16 字，进房时自动保存';
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    savePlayerName();
  });
}

function savePlayerName() {
  const input = document.getElementById('player-name');
  const status = document.getElementById('player-name-status');
  const name = normalizePlayerName(input?.value);
  if (!name) {
    if (input) input.setAttribute('aria-invalid', 'true');
    if (status) {
      status.textContent = '请输入 1–16 字昵称，不含换行等控制字符';
      status.classList.add('is-error');
    }
    return undefined;
  }
  localStorage.setItem(PLAYER_NAME_KEY, name);
  input.value = name;
  input.removeAttribute('aria-invalid');
  if (status) {
    status.textContent = '已保存，进房后使用此昵称';
    status.classList.remove('is-error');
  }
  return name;
}

function getRequestDisplayName() {
  const draft = normalizePlayerName(document.getElementById('player-name')?.value);
  if (draft) {
    localStorage.setItem(PLAYER_NAME_KEY, draft);
    return draft;
  }
  // An optional blank/invalid draft does not prevent entering a room.
  return normalizePlayerName(localStorage.getItem(PLAYER_NAME_KEY));
}

/* ---------- Fetch & render rooms ---------- */
async function fetchRooms() {
  try {
    const res = await fetch(`${API_BASE}/api/rooms`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rooms = await res.json();
    renderRooms(rooms);
    updateRefreshTime();
  } catch (err) {
    console.error('fetchRooms error:', err);
    showTableError('暂时连接不上大厅，正在重试…');
  }
}

function renderRooms(rooms) {
  const tbody = document.getElementById('rooms-tbody');
  tbody.innerHTML = '';
  const countEl = document.getElementById('room-count');
  if (countEl) countEl.textContent = `${rooms?.length || 0} 桌`;

  if (!rooms || rooms.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="no-rooms"><span class="empty-title">还没有牌桌</span><span class="empty-description">创建一个房间，和好友一起入座。<br>也可以在房间中添加电脑玩家陪你打。</span></td></tr>`;
    return;
  }

  rooms.forEach(room => {
    const tr = document.createElement('tr');
    const playerCount = room.player_count ?? (room.players ? room.players.length : 0);
    const maxPlayers  = room.max_players ?? 4;
    const statusClass = getStatusClass(room.status);
    const isEnded     = room.status === 'ended' || room.status === 'finished';

    // Show the current player's chip balance (if the room has cumulative scores)
    const scores = room.cumulative_scores || {};
    const myChips = scores[playerId];
    const chipsCell = myChips !== undefined
      ? `<span class="my-chips">${myChips}</span>`
      : '–';

    // Button: ended rooms show "Rejoin 重回" to return to game page (Play Again button is there)
    const btnLabel = room.match_complete ? '查看成绩' : isEnded ? '返回牌桌' : room.status === 'waiting' ? '进入房间' : '入座';

    tr.innerHTML = `
      <td>${escapeHtml(room.name || room.id)}</td>
      <td>${playerCount}/${maxPlayers}</td>
      <td><span class="${statusClass}">${formatStatus(room.status)}</span></td>
      <td>${chipsCell}</td>
      <td class="room-actions">
        <button class="room-enter" type="button">
          ${btnLabel}
        </button>
        ${room.host_id === playerId && playerId ? `<button class="room-delete" type="button" aria-label="删除房间记录" title="${room.status === 'playing' ? '对局中不能删除' : '删除房间记录'}" ${room.status === 'playing' || deletingRooms.has(room.id) ? 'disabled' : ''}>×</button>` : ''}
      </td>
    `;
    tr.querySelector('.room-enter').addEventListener('click', () => {
      if (room.match_complete) window.location.href = `results.html?room=${encodeURIComponent(room.id)}`;
      else joinRoom(room.id);
    });
    tr.querySelector('.room-delete')?.addEventListener('click', () => deleteRoom(room));
    tbody.appendChild(tr);
  });
}

async function deleteRoom(room) {
  if (deletingRooms.has(room.id)) return;
  if (!window.confirm('删除这个房间及其战绩？房间内所有玩家将退出，删除后无法恢复。')) return;
  deletingRooms.add(room.id);
  try {
    const res = await fetch(`${API_BASE}/api/rooms/${encodeURIComponent(room.id)}?player_id=${encodeURIComponent(playerId)}`, { method: 'DELETE' });
    if (!res.ok && res.status !== 404) {
      const data = await res.json();
      throw new Error(data.detail || '删除失败，请重试。');
    }
  } catch (err) {
    alert(err.message || '删除失败，请检查连接。');
  } finally {
    deletingRooms.delete(room.id);
    await fetchRooms();
  }
}

function getStatusClass(status) {
  if (!status) return '';
  const s = status.toLowerCase();
  if (s === 'waiting')            return 'status-waiting';
  if (s === 'playing')            return 'status-playing';
  if (s === 'finished' || s === 'ended') return 'status-finished';
  return '';
}

function formatStatus(status) {
  if (!status) return '未知';
  const map = {
    waiting:  '待开局',
    playing:  '对局中',
    finished: '已结束',
    ended:    '已结束',
  };
  return map[status.toLowerCase()] || status;
}

function showTableError(msg) {
  const tbody = document.getElementById('rooms-tbody');
  tbody.innerHTML = `<tr><td colspan="5" class="no-rooms" style="color:#e08080;">${escapeHtml(msg)}</td></tr>`;
}

function updateRefreshTime() {
  const el = document.getElementById('refresh-time');
  if (el) el.textContent = '已同步 ' + new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
}

/* ---------- Create room ---------- */
async function createRoom(name = '') {
  const submit = document.getElementById('btn-confirm-create');
  const errorEl = document.getElementById('create-room-error');
  if (submit.disabled) return;
  submit.disabled = true;
  submit.textContent = '正在建房…';
  errorEl.textContent = '';
  try {
    const createRes = await fetch(`${API_BASE}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name.trim() || undefined, player_id: playerId, display_name: getRequestDisplayName() })
    });
    if (!createRes.ok) {
      const error = await createRes.json().catch(() => ({}));
      throw new Error(error.detail || '房间创建失败，请重试');
    }
    const room = await createRes.json();
    clearInterval(refreshTimer);
    window.location.href = `room.html?room=${encodeURIComponent(room.id || room.room_id)}`;
  } catch (error) {
    errorEl.textContent = error.message;
  } finally {
    submit.disabled = false;
    submit.textContent = '创建房间 ↗';
  }
}

/* ---------- Join room ---------- */
async function joinRoom(roomId, skipAlert) {
  try {
    const res = await fetch(`${API_BASE}/api/rooms/${roomId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ player_id: playerId, display_name: getRequestDisplayName() })
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      alert('入座失败：' + (err.detail || res.status));
      return;
    }

    const data = await res.json();

    // Handle redirect – server may move player to a different room
    const actualRoomId = data.room_id || roomId;
    if (!skipAlert && data.was_redirected) {
      alert('原房间已满，已为你安排另一桌。');
    }

    clearInterval(refreshTimer);
    const status = data.room?.status || 'waiting';
    window.location.href = status === 'waiting'
      ? `room.html?room=${encodeURIComponent(actualRoomId)}`
      : `game.html?room=${encodeURIComponent(actualRoomId)}&player=${encodeURIComponent(playerId)}`;
  } catch (err) {
    console.error('joinRoom error:', err);
    alert('暂时无法入座：' + err.message);
  }
}

/* ---------- Helpers ---------- */
function escapeHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(str) {
  return String(str).replace(/'/g, "\\'");
}

/* ---------- Boot ---------- */
document.addEventListener('DOMContentLoaded', init);

// Allow unit testing in Node/Vitest
if (typeof globalThis !== 'undefined' && typeof window === 'undefined') {
  globalThis._lobbyTestExports = { getStatusClass, formatStatus, escapeHtml, escapeAttr };
}
