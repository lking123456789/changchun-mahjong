(function () {
  const SEAT_LABELS = ['一号位', '二号位', '三号位', '四号位'];
  const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
  let currentResults = null;
  let loading = false;
  let refreshTimer = null;
  let roomId = '';
  let viewerId = '';
  let rematchPending = false;

  function scoreNumber(value) {
    if (value === null || value === undefined || value === '') return null;
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : null;
  }

  function formatScore(value, signed = false) {
    const numeric = scoreNumber(value);
    if (numeric === null) return '—';
    const sign = signed && numeric > 0 ? '+' : '';
    return sign + numberFormat.format(Object.is(numeric, -0) ? 0 : numeric);
  }

  function scoreClass(value) {
    const numeric = scoreNumber(value);
    return numeric > 0 ? 'score-positive' : numeric < 0 ? 'score-negative' : 'score-neutral';
  }

  function playerName(player, viewer = viewerId) {
    if (!player) return '未知玩家';
    if (typeof player.display_name === 'string' && player.display_name.trim()) return player.display_name;
    if (player.player_id === viewer) return '我';
    if (player.is_ai || String(player.player_id || '').startsWith('ai_player_')) {
      const bot = String(player.player_id || '').match(/^ai_player_(\d+)$/);
      return `电脑 ${bot ? Number(bot[1]) + 1 : Number(player.seat_index ?? 0) + 1}`;
    }
    const id = String(player.player_id || '玩家');
    return id.startsWith('p_') ? `牌友 ${id.slice(-4)}` : id;
  }

  function rankedPlayers(players) {
    const sorted = [...players].sort((left, right) =>
      (scoreNumber(right.score) ?? 0) - (scoreNumber(left.score) ?? 0)
      || Number(left.seat_index ?? 0) - Number(right.seat_index ?? 0));
    return sorted.map((player, index) => ({
      ...player,
      rank: index > 0 && player.score === sorted[index - 1].score
        ? sorted.findIndex(previous => previous.score === player.score) + 1 : index + 1,
    }));
  }

  function historySeats(hand, players) {
    if (Array.isArray(hand.seats) && hand.seats.length) return hand.seats;
    if (Array.isArray(hand.settlement?.rows) && hand.settlement.rows.length) {
      return hand.settlement.rows.map(row => ({ player_id: row.player_id, seat_index: row.seat_index,
        delta: row.net, score: hand.scores_after?.[row.player_id] }));
    }
    const changes = hand.chip_changes || {};
    return Object.keys(changes).map((id, index) => {
      const player = players.find(candidate => candidate.player_id === id);
      return {
        player_id: id,
        seat_index: player?.seat_index ?? index,
        is_ai: player?.is_ai ?? id.startsWith('ai_player_'),
        delta: changes[id],
        score: hand.scores_after?.[id],
      };
    });
  }

  function handWinInfo(hand, players = []) {
    if (!hand.winner_id) return { label: '流局', ron: null, discarderId: null };
    const ledger = hand.settlement;
    const type = hand.win_type || ledger?.win_type;
    const mode = ledger?.payment_mode;
    const seats = historySeats(hand, players);
    const index = hand.win_discarder_idx ?? ledger?.discarder_idx;
    const discarderId = hand.win_discarder_id ?? seats.find(seat => seat.seat_index === index)?.player_id ?? null;
    const ron = typeof hand.win_ron === 'boolean' ? hand.win_ron
      : ['split', 'cover'].includes(mode) || ['点炮胡', '点炮', '荣和'].includes(type) ? true
      : mode === 'self_draw' || ['自摸', '摸宝胡', '通宝胡'].includes(type) ? false
      : discarderId ? true : null;
    const label = type === '摸宝胡' ? '摸宝自摸' : type === '通宝胡' ? '通宝自摸'
      : ron === true ? '点炮胡' : ron === false ? '自摸' : '胡牌';
    return { label, ron, discarderId: ron === true ? discarderId : null };
  }

  function handOutcome(hand, players, viewer = viewerId) {
    if (!hand.winner_id) return '流局';
    const seats = historySeats(hand, players);
    const winner = seats.find(player => player.player_id === hand.winner_id)
      || { player_id: hand.winner_id, display_name: hand.winner_name };
    const info = handWinInfo(hand, players);
    const discarder = seats.find(player => player.player_id === info.discarderId)
      || { player_id: info.discarderId };
    const source = info.ron ? ` · ${info.discarderId ? playerName(discarder, viewer) + '点炮' : '点炮者未记录'}` : '';
    if (!Array.isArray(hand.han_breakdown)) return `${playerName(winner, viewer)} · ${info.label}${source}`;
    let patterns=[...new Set(hand.han_breakdown.map(item=>item.name_cn).filter(name=>['门前清','门清','单吊','对对胡','小七对','豪七对'].includes(name)))];
    if(patterns.includes('小七对')||patterns.includes('豪七对'))patterns=patterns.filter(name=>!['门前清','门清','单吊'].includes(name));
    const pattern=patterns.map(name=>name==='门前清'?'门清':name).join('')||'屁胡';
    const type=hand.win_type||hand.settlement?.win_type;
    const method=info.ron?'':type==='通宝胡'?'通宝':type==='摸宝胡'?'摸宝':info.ron===false?'自摸':'';
    const cover=hand.settlement?.payment_mode==='cover'?'，包赔':'';
    const who=info.ron?`（${info.discarderId?playerName(discarder,viewer)+'点炮':'点炮者未记录'}${cover}）`:'';
    return `${playerName(winner,viewer)} · ${pattern}${method}${who}`;
  }

  function handFinancialRows(hand, players = []) {
    const info = handWinInfo(hand, players);
    return [...historySeats(hand, players)].sort((left, right) => Number(left.seat_index) - Number(right.seat_index)).map(seat => {
      const entry = hand.settlement?.rows?.find(row => row.player_id === seat.player_id);
      const total = scoreNumber(entry?.net) ?? scoreNumber(seat.delta) ?? scoreNumber(hand.chip_changes?.[seat.player_id]);
      const side = scoreNumber(seat.side_payment) ?? scoreNumber(hand.side_payments?.[seat.player_id]);
      const hu = scoreNumber(entry?.hu_net) ?? (total !== null && side !== null ? total - side : null);
      const egg = scoreNumber(entry?.egg_net), kong = scoreNumber(entry?.kong_net), fourWinds = scoreNumber(entry?.four_winds_net);
      return { ...seat, total, hu, egg, kong, fourWinds, side,
        dealer: typeof entry?.is_dealer==='boolean' ? entry.is_dealer
          : hand.dealer_id ? seat.player_id===hand.dealer_id
          : (Array.isArray(hand.seats)||Array.isArray(hand.settlement?.rows)) && Number.isInteger(hand.settlement?.dealer_idx??hand.dealer_idx)
            && seat.seat_index===(hand.settlement?.dealer_idx??hand.dealer_idx),
        other: scoreNumber(entry?.other_net),
        incomplete: [hu, egg, kong, fourWinds].some(value => value === null),
        winnerLabel: seat.player_id === hand.winner_id ? info.label : null,
        discarder: seat.player_id === info.discarderId,
      };
    });
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text);
    return node;
  }

  function put(id, value) {
    const node = document.getElementById(id);
    if (node) node.textContent = value;
  }

  function renderRanking(players) {
    const list = document.getElementById('ranking-list');
    list.replaceChildren();
    for (const player of rankedPlayers(players)) {
      const mine = player.player_id === viewerId;
      const row = element('li', `ranking-row${mine ? ' is-me' : ''}`);
      row.append(element('span', `rank-number${player.rank === 1 ? ' rank-first' : ''}`, player.rank));
      const identity = element('div', 'rank-player');
      identity.append(element('strong', 'rank-name', playerName(player)));
      identity.append(element('span', 'rank-seat', SEAT_LABELS[player.seat_index] || '玩家'));
      row.append(identity);
      const delta = element('strong', `rank-net ${scoreClass(player.net_score)}`, formatScore(player.net_score, true));
      delta.setAttribute('aria-label', `净输赢 ${formatScore(player.net_score, true)} 分`);
      row.append(delta);
      row.append(element('span', 'rank-score', formatScore(player.score)));
      row.append(element('span', 'rank-wins', formatScore(player.wins)));
      row.append(element('span', 'rank-count rank-self-draw', formatScore(player.self_draw_wins)));
      row.append(element('span', 'rank-count rank-discard-loss', formatScore(player.discard_losses)));
      list.append(row);
    }
  }

  function renderHistory(hands, players) {
    const container = document.getElementById('hand-history');
    const opened = new Set([...container.querySelectorAll('details[open]')].map(detail => detail.dataset.round));
    container.replaceChildren();
    for (const hand of [...hands].reverse()) {
      const detail = element('details', 'hand-result');
      detail.dataset.round = String(hand.round_number);
      detail.open = opened.has(detail.dataset.round);
      const summary = element('summary', 'hand-summary');
      summary.append(element('span', 'hand-number', `第 ${hand.round_number} 局`));
      summary.append(element('span', 'hand-outcome', handOutcome(hand, players)));
      const seats = historySeats(hand, players);
      const mine = seats.find(seat => seat.player_id === viewerId);
      if (mine) summary.append(element('strong', `hand-net ${scoreClass(mine.delta)}`, formatScore(mine.delta, true)));
      summary.append(element('span', 'hand-expand', '明细'));
      detail.append(summary);
      const table = element('table', 'hand-table');
      const head = element('thead');
      const header = element('tr');
      for (const label of ['玩家', '胡牌', '蛋分', '杠分', '四风', '本局合计', '结算后']) {
        header.append(element('th', '', label));
      }
      head.append(header);
      table.append(head);
      const body = element('tbody');
      const financialRows = handFinancialRows(hand, players);
      for (const seat of financialRows) {
        const row = element('tr');
        row.dataset.playerId = seat.player_id;
        const name = element('td', 'hand-player');
        const identity = element('div', 'hand-player-identity');
        identity.append(element('span', 'hand-player-name', playerName(seat)));
        if (seat.dealer) identity.append(element('span', 'hand-role hand-role-dealer', '庄'));
        if (seat.winnerLabel) identity.append(element('span', 'hand-role hand-role-winner', seat.winnerLabel));
        if (seat.discarder) identity.append(element('span', 'hand-role hand-role-discarder', '点炮'));
        name.append(identity);
        if (seat.incomplete && seat.side !== null) name.append(element('small', 'hand-legacy-side', `附加 ${formatScore(seat.side, true)}`));
        else if (seat.other) name.append(element('small', 'hand-legacy-side', `未分类附加 ${formatScore(seat.other, true)}`));
        row.append(name);
        for (const value of [seat.hu, seat.egg, seat.kong, seat.fourWinds]) {
          row.append(element('td', scoreClass(value), formatScore(value, true)));
        }
        row.append(element('td', `hand-total ${scoreClass(seat.total)}`, formatScore(seat.total, true)));
        row.append(element('td', '', formatScore(seat.score)));
        body.append(row);
      }
      table.append(body);
      const wrap = element('div', 'hand-table-wrap');
      wrap.append(table);
      if (financialRows.some(row => row.incomplete || row.other)) {
        wrap.append(element('p', 'hand-legacy-note', '旧记录缺失的分项显示“—”；附加分和本局合计沿用原账单。'));
      }
      detail.append(wrap);
      container.append(detail);
    }
  }

  function renderResults(data) {
    currentResults = data;
    const hands = Array.isArray(data.hands) ? data.hands : [];
    const players = Array.isArray(data.players) ? data.players : [];
    const content = document.getElementById('results-content');
    const empty = document.getElementById('results-empty');
    content.hidden = hands.length === 0;
    empty.hidden = hands.length !== 0;
    const roomUrl = `room.html?room=${encodeURIComponent(roomId)}`;
    document.getElementById('empty-return-room').href = roomUrl;
    const returnRoom = document.getElementById('results-return-room');
    returnRoom.href = roomUrl;
    returnRoom.hidden = Boolean(data.match_complete);
    const rematch = document.getElementById('results-rematch');
    rematch.hidden = !canRematch(data);
    rematch.disabled = rematchPending;
    rematch.textContent = rematchPending ? '正在返回…' : '回到房间';
    if (!hands.length) return;

    put('results-title', data.match_complete ? '整场成绩' : '阶段战绩');
    put('results-room', data.name || `好友房 · ${roomId.slice(0, 6).toUpperCase()}`);
    put('results-progress', `已完成 ${data.completed_circles ?? 0} / ${data.target_circles ?? 1} 圈 · 已结算 ${hands.length} 局`);
    put('hand-count', `${hands.length} 局`);
    const mine = players.find(player => player.player_id === viewerId);
    const personal = document.getElementById('personal-result');
    personal.hidden = !mine;
    if (mine) {
      put('personal-label', mine.net_score > 0 ? '本场赢分' : mine.net_score < 0 ? '本场输分' : '本场净得分');
      const net = document.getElementById('personal-net');
      net.textContent = formatScore(mine.net_score, true);
      net.className = scoreClass(mine.net_score);
      put('personal-detail', `累计 ${formatScore(mine.score)} 分 · 胡牌 ${formatScore(mine.wins ?? 0)} 次`);
    }
    renderRanking(players);
    renderHistory(hands, players);
  }

  function canRematch(data = currentResults) {
    return Boolean(data?.match_complete) && (data.players || []).some(player =>
      player.player_id === viewerId && !String(player.player_id).startsWith('ai_player_'));
  }

  async function returnToRoom() {
    if (rematchPending || !canRematch()) return;
    rematchPending = true;
    const control = document.getElementById('results-rematch');
    control.disabled = true;
    control.textContent = '正在返回…';
    showMessage('');
    try {
      const response = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/rematch`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ player_id: viewerId }),
      }).catch(() => { throw new Error('网络连接失败，请重试。'); });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : '暂时无法回到房间，请重试。');
      const nextRoom = data.room || data;
      if (typeof nextRoom.id !== 'string' || !nextRoom.id) throw new Error('未收到准备房间，请重试。');
      window.location.href = `room.html?room=${encodeURIComponent(nextRoom.id)}`;
    } catch (error) {
      rematchPending = false;
      control.disabled = false;
      control.textContent = '回到房间';
      showMessage(error.message || '网络连接失败，请重试。', true);
    }
  }

  function showMessage(message, isError = false) {
    const node = document.getElementById('results-message');
    node.textContent = message;
    node.classList.toggle('is-error', isError);
    node.hidden = !message;
  }

  async function loadResults() {
    if (loading || !roomId) return;
    loading = true;
    const refresh = document.getElementById('results-refresh');
    if (refresh) refresh.disabled = true;
    try {
      const response = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/results`, { cache: 'no-store' });
      if (!response.ok) {
        if (response.status === 404) throw new Error('房间不存在，或服务重启后战绩已清空。');
        throw new Error('暂时无法读取成绩，请稍后重试。');
      }
      renderResults(await response.json());
      showMessage('');
      if (currentResults.match_complete && refreshTimer !== null) {
        clearInterval(refreshTimer);
        refreshTimer = null;
      }
    } catch (error) {
      showMessage(error.message || '网络连接失败，请稍后重试。', true);
    } finally {
      loading = false;
      if (refresh) refresh.disabled = false;
    }
  }

  function init() {
    const params = new URLSearchParams(window.location.search);
    roomId = params.get('room') || '';
    try { viewerId = localStorage.getItem('mahjong_player_id') || params.get('player') || ''; }
    catch { viewerId = params.get('player') || ''; }
    if (!roomId) {
      showMessage('缺少房间信息，请返回大厅选择房间。', true);
      return;
    }
    document.getElementById('results-refresh').addEventListener('click', loadResults);
    document.getElementById('results-rematch').addEventListener('click', returnToRoom);
    refreshTimer = setInterval(() => {
      if (!document.hidden) loadResults();
    }, 5000);
    window.addEventListener('pagehide', () => {
      clearInterval(refreshTimer);
      refreshTimer = null;
    });
    loadResults();
  }

  document.addEventListener('DOMContentLoaded', init);
  if (typeof globalThis !== 'undefined') {
    globalThis.MahjongResults = { formatScore, scoreClass, playerName, rankedPlayers, historySeats, handWinInfo, handOutcome, handFinancialRows, canRematch, returnToRoom, renderResults, loadResults, init };
  }
})();
