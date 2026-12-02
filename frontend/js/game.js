/* ============================================================
   game.js – Mahjong Game Board
   ============================================================ */

const API_BASE = '';
const WS_BASE = `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`;

/* ---------- URL params ---------- */
const urlParams  = new URLSearchParams(window.location.search);
const ROOM_ID    = urlParams.get('room')   || '';
const PLAYER_ID  = urlParams.get('player') || '';

/* ---------- App State ---------- */
let ws             = null;
let reconnectTimer = null;
let connectionStopMessage = '';
let gameState      = null;
let myPlayerIdx    = -1;
let selectedTile   = null;
let pendingActions = [];
let inClaimWindow  = false;
let statusDismissTimer = null;
let claimCountdownTimer = null;
let claimPrompt = null;
let handActionPreview = null;
// When true, the post-game board reveals all players' hands face-up.
// Set by the Close button on the game-over modal; reset when a new game starts.
window._endReveal = false;
// Tracks which claim action the local player most recently sent ('chow' | 'pung' |
// 'kong' | 'win' | null).  Used in handleGameState to decide whether a meld that
// appeared for ANOTHER player should cancel a pending local claim sound.
let _myClaimSent = null;

// Tracks whether the local player just sent a discard or a win claim.
// Used to suppress redundant sound announcements from server broadcasts.
let _myDiscardSent = null;
let _myWinSent = false;

// A tap pair must belong to the same rendered tile and server snapshot.
let _dblTapTimer = null;
let _dblTapElement = null;
let discardPending = false;

function clearDiscardTap() {
  clearTimeout(_dblTapTimer);
  _dblTapTimer = null;
  _dblTapElement = null;
}

function resetDiscardInput() {
  clearDiscardTap();
  discardPending = false;
}

// Discard pile spatial layout: rebuild when myPlayerIdx changes after a shuffle.
// Running on every game_state causes repeated style recalculations and flicker.
let _discardLayoutReady = false;

// Deal animation: track which round we last animated so the same round_number
// arriving multiple times (reconnect, board re-render) doesn't re-trigger.
let _lastDealRound = -1;
let stateRevision = 0;
let lastDrawnTile = null;
let eggPromptKey = null;
let activeEggKey = null;
let specialActionPending = false;

/* ---------- Speech engine singleton ---------- */
let _speech = null;
function getSpeech() {
  if (globalThis.MAHJONG_MUTED) return null;
  if (_speech === null && typeof SpeechEngine !== 'undefined') {
    _speech = new SpeechEngine();
  }
  return _speech;
}

/* ============================================================
   TILE DISPLAY
   ============================================================ */
const TILE_MAP = (() => {
  const m = {};
  const HANZI = ['一','二','三','四','五','六','七','八','九'];

  // Bamboo 1-9 (条子)
  for (let i = 1; i <= 9; i++) {
    m[`BAMBOO_${i}`] = { text: HANZI[i-1], sub: '条', label: `B${i}`, cls: 'tile-bamboo', suit: 'B' };
  }
  // Circles 1-9 (筒子/饼)
  for (let i = 1; i <= 9; i++) {
    m[`CIRCLES_${i}`] = { text: HANZI[i-1], sub: '饼', label: `C${i}`, cls: 'tile-circles', suit: 'C' };
  }
  // Characters 1-9 (万字)
  for (let i = 1; i <= 9; i++) {
    m[`CHARACTERS_${i}`] = { text: HANZI[i-1], sub: '萬', label: `M${i}`, cls: 'tile-characters', suit: 'M' };
  }
  // Winds
  m['EAST']  = { text: '東', label: 'E',  cls: 'tile-wind' };
  m['SOUTH'] = { text: '南', label: 'S',  cls: 'tile-wind' };
  m['WEST']  = { text: '西', label: 'W',  cls: 'tile-wind' };
  m['NORTH'] = { text: '北', label: 'N',  cls: 'tile-wind' };
  // Dragons
  m['RED']   = { text: '中', label: '中', cls: 'tile-dragon tile-red' };
  m['GREEN'] = { text: '發', label: '發', cls: 'tile-dragon tile-green' };
  m['WHITE'] = { text: '白', label: '白', cls: 'tile-dragon tile-white' };
  // Flowers
  m['FLOWER_1'] = { text: '梅', label: '梅', cls: 'tile-flower' };
  m['FLOWER_2'] = { text: '蘭', label: '蘭', cls: 'tile-flower' };
  m['FLOWER_3'] = { text: '菊', label: '菊', cls: 'tile-flower' };
  m['FLOWER_4'] = { text: '竹', label: '竹', cls: 'tile-flower' };
  // Seasons
  m['SEASON_1'] = { text: '春', label: '春', cls: 'tile-season' };
  m['SEASON_2'] = { text: '夏', label: '夏', cls: 'tile-season' };
  m['SEASON_3'] = { text: '秋', label: '秋', cls: 'tile-season' };
  m['SEASON_4'] = { text: '冬', label: '冬', cls: 'tile-season' };

  return m;
})();

/**
 * Normalize player.hand from server format to a plain tile array.
 * Server sends: {tiles:[...], hidden:false} for own hand,
 *               {hidden:true, count:N}      for opponents.
 * Returns [] for hidden hands (count shown separately via getHandCount).
 */
function getHandTiles(player) {
  if (!player) return [];
  const h = player.hand;
  if (!h) return [];
  if (Array.isArray(h)) return h;          // legacy / direct array
  if (h.hidden) return [];                 // opponent hidden hand
  return h.tiles || [];                   // own hand: {tiles:[...], hidden:false}
}

/**
 * Return a sorted copy of a hand tile array.
 * Sort order: Bamboo (B) → Circles (C) → Characters (M) → Winds/Dragons/Flowers/Seasons.
 * Within each suit, tiles are sorted by their label (B1 < B2 … < B9).
 * The original array is not mutated.
 */
const _SUIT_ORDER = { B: 0, C: 1, M: 2 };
function sortHandTiles(hand) {
  return [...hand].sort((a, b) => {
    const ia = TILE_MAP[a] || {};
    const ib = TILE_MAP[b] || {};
    const sa = ia.suit !== undefined ? _SUIT_ORDER[ia.suit] : 3;
    const sb = ib.suit !== undefined ? _SUIT_ORDER[ib.suit] : 3;
    if (sa !== sb) return sa - sb;
    return (ia.label || a).localeCompare(ib.label || b);
  });
}

/**
 * Return the number of tiles in a player's hand (works for hidden hands too).
 */
function getHandCount(player) {
  if (!player) return 0;
  const h = player.hand;
  if (!h) return 0;
  if (Array.isArray(h)) return h.length;
  if (h.hidden) return h.count || 0;
  return (h.tiles || []).length;
}

/**
 * Convert tile string to display info.
 * Returns { text, label, cls } or a fallback.
 */
function tileToDisplay(tileStr) {
  if (!tileStr) return { text: '?', label: '?', cls: '' };
  const info = TILE_MAP[tileStr];
  if (info) return info;
  return { text: tileStr.slice(0, 3), label: tileStr, cls: '' };
}

/* ============================================================
   TILE IMAGE MAP  (Wikimedia Cangjie6 oblique SVG tiles)
   Files are in frontend/tiles/{TILE_KEY}.svg
   ============================================================ */
const TILE_SVG_MAP = (() => {
  const m = {};
  ['BAMBOO','CIRCLES','CHARACTERS'].forEach(suit => {
    for (let i = 1; i <= 9; i++) m[`${suit}_${i}`] = `tiles-flat/${suit}_${i}.svg`;
  });
  ['EAST','SOUTH','WEST','NORTH','RED','GREEN','WHITE'].forEach(k => { m[k] = `tiles-flat/${k}.svg`; });
  ['FLOWER_1','FLOWER_2','FLOWER_3','FLOWER_4',
   'SEASON_1','SEASON_2','SEASON_3','SEASON_4'].forEach(k => { m[k] = `tiles-flat/${k}.svg`; });
  return m;
})();

function tileFaceLabel(tileStr) {
  const info = tileToDisplay(tileStr);
  const suit = { B: '条', C: '筒', M: '万' }[info.suit];
  return suit ? `${info.text}${suit}` : tileStr === 'WHITE' ? '白板' : info.text || tileStr || '?';
}

/** Keep a readable face while the image is downloading or being decoded. */
function setTileFace(el, tileStr) {
  const version = (el._tileFaceVersion || 0) + 1;
  el._tileFaceVersion = version;
  el.dataset.tile = tileStr;
  el.title = tileFaceLabel(tileStr);
  el.innerHTML = '';
  const fallback = document.createElement('span');
  fallback.classList.add('tile-face-fallback');
  fallback.textContent = tileFaceLabel(tileStr);
  el.appendChild(fallback);
  const svgPath = TILE_SVG_MAP[tileStr];
  if (!svgPath) return;
  const img = document.createElement('img');
  const honors={EAST:1,SOUTH:2,WEST:3,NORTH:4,RED:5,GREEN:6,WHITE:7};
  const match=/^(BAMBOO|CIRCLES|CHARACTERS)_([1-9])$/.exec(tileStr);
  const file=honors[tileStr]?`${honors[tileStr]}z`:match?`${match[2]}${{BAMBOO:'s',CIRCLES:'p',CHARACTERS:'m'}[match[1]]}`:null;
  const png=file?`/lotus/themes/llm-anime/v1/tiles/${file}.png`:null;
  const sources=png?[png,svgPath,png+'?retry=1']:[svgPath,svgPath+'?retry=1'];
  let attempt=0;
  img.decoding='async';img.loading='eager';img.draggable=false;
  img.alt = tileFaceLabel(tileStr);
  img.classList.add('tile-img');
  img.style.visibility = 'hidden';
  img.onload = async () => {
    const loadedSource=img.src;
    try { if (typeof img.decode === 'function') await img.decode(); }
    catch { if(el._tileFaceVersion!==version||img.src!==loadedSource)return;if(!img.naturalWidth){img.onerror();return;} }
    if (el._tileFaceVersion !== version || img.src!==loadedSource) return;
    img.style.display = '';
    img.style.visibility = 'visible';
    fallback.style.display = 'none';
  };
  img.onerror = () => {
    if (el._tileFaceVersion !== version) return;
    img.style.display = 'none';
    img.style.visibility = 'hidden';fallback.style.display='';
    if(++attempt<sources.length)img.src=sources[attempt];
  };
  // Register handlers before assigning src, including when the image is cached.
  img.src = sources[0];
  el.appendChild(img);
}

/* ============================================================
   REMOVED: inline SVG generators (_makeBamboo1SVG, _makeBambooSVG, _makeCircleSVG)
   All tile rendering now uses <img> tags pointing to Cangjie6 oblique SVG files.
   ============================================================ */

/**
 * Build a tile DOM element.
 * Uses Cangjie6 oblique SVG images from frontend/tiles/.
 * Falls back to text if image is missing.
 * @param {string} tileStr  e.g. "BAMBOO_1", "EAST", "RED"
 * @param {object} options  { clickable, selected, faceDown }
 */
function makeTileEl(tileStr, options = {}) {
  const el = document.createElement('span');
  el.classList.add('tile');

  if (options.faceDown || tileStr == null) {
    el.classList.add('tile-back');
    el.title = 'Face-down tile';
    return el;
  }

  setTileFace(el, tileStr);

  if (options.winning) el.classList.add('tile-winning');
  if (options.selected) el.classList.add('selected');
  if (options.clickable) {
    el.style.cursor = 'pointer';
    el.style.touchAction = 'manipulation';
    let ignoreMouseUntil = 0;
    let touchStart = null;
    let mouseStart = null;
    const moved = (start, point) => Math.hypot(point.clientX - start.x, point.clientY - start.y) > 10;

    function discardThisTile() {
      if (!canDiscardTile(tileStr) || !canUseHandTileElement(tileStr, el) || !el.isConnected) return;
      selectTile(tileStr, el);
      sendDiscard();
    }

    el.addEventListener('click', () => {
      if (Date.now() < ignoreMouseUntil) return;
      selectTile(tileStr, el);
    });
    el.addEventListener('mousedown', event => {
      mouseStart = { x: event.clientX, y: event.clientY, moved: false };
    });
    el.addEventListener('mousemove', event => {
      if (mouseStart && event.buttons === 1 && moved(mouseStart, event)) mouseStart.moved = true;
    });
    el.addEventListener('mouseup', event => {
      if (mouseStart && (mouseStart.moved || moved(mouseStart, event))) ignoreMouseUntil = Date.now() + 350;
      mouseStart = null;
    });
    el.addEventListener('dblclick', () => {
      if (Date.now() < ignoreMouseUntil) return;
      discardThisTile();
    });

    el.addEventListener('touchstart', event => {
      ignoreMouseUntil = Date.now() + 700;
      if (event.touches.length !== 1) {
        touchStart = null;
        clearDiscardTap();
        return;
      }
      const touch = event.touches[0];
      touchStart = { id: touch.identifier, x: touch.clientX, y: touch.clientY, moved: false };
    }, { passive: true });
    el.addEventListener('touchmove', event => {
      const touch = [...event.touches].find(point => point.identifier === touchStart?.id);
      if (touchStart && (event.touches.length !== 1 || !touch || moved(touchStart, touch))) {
        touchStart.moved = true;
        clearDiscardTap();
      }
    }, { passive: true });
    el.addEventListener('touchcancel', () => {
      touchStart = null;
      clearDiscardTap();
    });
    el.addEventListener('touchend', event => {
      ignoreMouseUntil = Date.now() + 700;
      const touch = [...event.changedTouches].find(point => point.identifier === touchStart?.id);
      const valid = touchStart && touch && !touchStart.moved && !moved(touchStart, touch) && event.touches.length === 0;
      touchStart = null;
      if (!valid || !el.isConnected || !canUseHandTileElement(tileStr, el)) {
        clearDiscardTap();
        return;
      }
      // Handle selection here and suppress compatibility mouse/click events.
      event.preventDefault();
      const isDoubleTap = _dblTapTimer !== null && _dblTapElement === el;
      clearDiscardTap();
      selectTile(tileStr, el, false);
      if (isDoubleTap) {
        discardThisTile();
      } else {
        _dblTapElement = el;
        _dblTapTimer = setTimeout(clearDiscardTap, 330);
      }
    }, { passive: false });
  }

  return el;
}

/* ============================================================
   WEBSOCKET
   ============================================================ */
function connect() {
  if (connectionStopMessage) return;
  if (new URLSearchParams(window.location.search).get('demo') === 'eggs-draw') {
    import('./egg-draw-demo.js?v=full-process2').then(module=>module.openEggDrawDemo()).catch(error=>setStatus(`测试牌局加载失败：${error.message}`,'error'));
    return;
  }
  if (!ROOM_ID || !PLAYER_ID) {
    setStatus('房间信息不完整，请返回大厅入座。', 'error');
    return;
  }

  setConnStatus('connecting');
  const url = `${WS_BASE}/ws/${ROOM_ID}/${PLAYER_ID}`;
  ws = new WebSocket(url);

  ws.onopen = () => {
    clearTimeout(reconnectTimer);
    setConnStatus('connected');
    setStatus('已连接，正在同步牌桌…', 'info');
  };

  ws.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      handleServerMessage(msg);
    } catch (err) {
      console.error('WS parse error:', err, event.data);
    }
  };

  ws.onerror = (err) => {
    console.error('WebSocket error:', err);
    setConnStatus('disconnected');
  };

  ws.onclose = () => {
    hideClaimOverlay();
    resetDiscardInput();
    setConnStatus('disconnected');
    globalThis.EggPicker?.close();
    activeEggKey = null;
    disableAllActionButtons();
    if (connectionStopMessage) { setStatus(connectionStopMessage, 'error'); return; }
    setStatus('连接中断，正在重新连接…', 'error');
    reconnectTimer = setTimeout(connect, 2000);
  };
}

function autoPlayActive() {
  return gameState?.self_controls?.auto_play === true;
}

function sendAction(type, data = {}) {
  if (autoPlayActive() && ['discard','pung','chow','kong','win','skip','ready','draw','lay_egg','finish_eggs','supplement_egg'].includes(type)) return false;
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    setStatus('尚未连接服务器，请稍候。', 'error');
    return;
  }
  const msg = { type, ...data };
  if (inClaimWindow && ['pung', 'chow', 'kong', 'win', 'skip'].includes(type)
      && Number.isInteger(gameState?.claim_generation)) {
    msg.claim_generation = gameState.claim_generation;
  }
  clearHandActionPreview();
  globalThis.RiverInspect?.clear();
  ws.send(JSON.stringify(msg));
}

/* ============================================================
   MESSAGE HANDLERS
   ============================================================ */
function handleServerMessage(msg) {
  switch (msg.type) {
    case 'kicked':
    case 'history_expired':
      connectionStopMessage = typeof msg.message === 'string' && msg.message
        ? msg.message : msg.type === 'kicked' ? '你已被房主移出房间，请返回大厅。' : '本场战绩已按内存上限清理，请返回大厅。';
      clearTimeout(reconnectTimer);
      hideClaimOverlay();
      resetDiscardInput();
      disableAllActionButtons();
      globalThis.RoundResult?.setError(connectionStopMessage);
      setStatus(connectionStopMessage, 'error');
      break;
    case 'game_state':
      handleGameState(msg.state);
      break;
    case 'action_required':
      if (!autoPlayActive()) handleActionRequired(msg);
      break;
    case 'claim_window':
      if (!autoPlayActive()) handleClaimWindow(msg);
      break;
    case 'game_over':
      handleGameOver(msg);
      break;
    case 'player_controls':
      if (globalThis.PlayerControls?.acknowledge(msg.controls) && gameState) {
        gameState.self_controls = {...msg.controls};
        if (autoPlayActive()) {
          gameState.available_actions = [];
          selectedTile = null; pendingActions = [];
          hideClaimOverlay(); clearHandActionPreview();
          globalThis.EggPicker?.close(); activeEggKey = null;
          document.getElementById('egg-supplement-choices')?.replaceChildren();
          updateActionButtons([]);
        }
      }
      break;
    case 'match_archived':
      if (msg.room_id === ROOM_ID) window.location.href = `results.html?room=${encodeURIComponent(ROOM_ID)}`;
      break;
    case 'next_round_ready':
      if (gameState?.phase === 'ended' && msg.round_number === gameState.round_number) {
        gameState = { ...gameState, ...msg };
        globalThis.RoundResult?.update?.(gameState, msg);
      }
      break;
    case 'error':
      globalThis.PlayerControls?.fail(msg.message);
      globalThis.RoundResult?.setError(msg.message || '操作失败，请重试');
      resetDiscardInput();
      specialActionPending = false;
      if (claimPrompt?.submitted && gameState?.phase === 'claiming') {
        claimPrompt.submitted = false;
        syncClaimPrompt(gameState);
      }
      updateActionButtons(pendingActions);
      setStatus('操作失败：' + (msg.message || '未知错误'), 'error');
      break;
    case 'room_update':
      // Lobby-only broadcast; no action needed on the game page.
      break;
    default:
      console.warn('Unknown message type:', msg.type);
  }
}

function syncPlayerSeat(state) {
  if (!Array.isArray(state.players)) return;
  const nextIndex = state.players.findIndex(player => player.id === PLAYER_ID);
  if (nextIndex !== myPlayerIdx) {
    myPlayerIdx = nextIndex;
    _discardLayoutReady = false;
    selectedTile = null;
    globalThis.EggPicker?.close();
    activeEggKey = null;
  }
}

function handleGameState(state) {
  resetDiscardInput();
  // Detect any discard (by anyone, including AI) before updating gameState
  const prevState = gameState;
  const discardMove = globalThis.DiscardMotion?.capture(prevState, state, myPlayerIdx);
  gameState = state;
  globalThis.PlayerControls?.update(state, PLAYER_ID);
  globalThis.HandRequirements?.update(state, PLAYER_ID);
  if (state.phase === 'winning') {
    selectedTile = null;
    pendingActions = [...(state.available_actions || [])];
  }
  stateRevision += 1;
  specialActionPending = false;
  lastDrawnTile = state.last_drawn_tile ?? null;
  document.getElementById('egg-supplement-choices')?.replaceChildren();

  // Seats may change between circles; identity always remains the player ID.
  syncPlayerSeat(state);

  // Auto-close the game-over modal when another player restarts the game.
  // Without this, the modal stays visible for non-initiators after restart.
  if (state.phase !== 'ended') {
    globalThis.RoundResult?.clear();
    const modal = document.getElementById('game-over-modal');
    if (modal && !modal.classList.contains('hidden')) {
      modal.classList.add('hidden');
    }
    // Reset end-of-game reveal mode so a fresh game renders normally.
    window._endReveal = false;
  } else {
    // Game ended: immediately reveal all players' tiles on the board.
    // The modal background is transparent, so the board is visible behind it.
    window._endReveal = true;
    globalThis.RoundResult?.update?.(state);
  }

  // Announce the discarded tile (covers AI discards arriving via game_state).
  // Bug fix: use 'queue' instead of default 'skip' so the tile name is not
  // silently dropped when another sound (e.g. local player's '碰！') is
  // still playing at the moment this game_state arrives.
  if (prevState && state.last_discard && state.last_discard !== prevState.last_discard) {
    if (state.last_discard !== _myDiscardSent) {
      playDiscardEffect();
      getSpeech()?.speakTile(state.last_discard, 'queue');
    }
    _myDiscardSent = null;
  }

  // Detect meld actions (碰/吃/杠) by OTHER players and announce them.
  // Local player's own actions are already announced via sendPung/sendChow/sendKong.
  if (prevState && prevState.players && state.players && myPlayerIdx >= 0) {
    state.players.forEach((player, idx) => {
      if (idx === myPlayerIdx) return;  // self: already announced on send
      const prevMelds = prevState.players[idx]?.melds || [];
      const currMelds = player.melds || [];

      if (currMelds.length > prevMelds.length) {
        // New meld appeared (pung / chow / claimed kong).
        const newMeld = currMelds[currMelds.length - 1];
        if (newMeld && newMeld.length >= 3) {
          const sound = newMeld[0] === newMeld[1]
            ? (newMeld.length >= 4 ? '杠' : '碰')
            : '吃';
          // Bug fix: if the local player had just submitted a claim action
          // (sendChow → '吃！' queued/playing) but ANOTHER player's meld
          // won instead, use 'immediate' to cancel the local '吃！' and
          // announce the actual winner's action.  Otherwise use 'queue' so
          // the sound plays naturally after the discard tile name.
          const mode = _myClaimSent ? 'immediate' : 'queue';
          if (sound === '碰') playPungEffect();
          else if (sound === '吃') playChowEffect();
          else                     playKongEffect();
          getSpeech()?.speak(sound, mode);
        }
      } else if (currMelds.length === prevMelds.length) {
        // Check for extend-pung → kong (same meld count, but one meld grew to 4)
        currMelds.forEach((meld, mi) => {
          if (prevMelds[mi] && meld.length === 4 && prevMelds[mi].length === 3) {
            playKongEffect();
            getSpeech()?.speak('杠', 'queue');
          }
        });
      }
    });
    // Clear the claim flag regardless of outcome (own claim succeeded → no other
    // player's meld was detected above; another player won → already used & reset).
    _myClaimSent = null;
  }

  // Claim windows survive unrelated snapshots from other players' responses.
  pendingActions = state.available_actions || [];
  selectedTile = readyDrawnTile(state, pendingActions);

  // Detect a freshly-dealt hand so we can play the dealing animation.
  // Only fires when a previous state existed and the round number ticked up
  // (covers "Play Again" restarts).  Pure reconnects (prevState=null) are
  // excluded — no need to re-animate an already-running game.
  const newRound  = state.round_number  ?? 0;
  const prevRound = prevState?.round_number ?? 0;
  const isDealEvent =
    prevState !== null &&
    state.phase !== 'ended' &&
    newRound > prevRound &&
    newRound !== _lastDealRound;

  if (isDealEvent) _lastDealRound = newRound;

  renderBoard(state);
  globalThis.DiscardMotion?.play(discardMove);
  if (prevState && (prevState.round_number ?? 0) === (state.round_number ?? 0)) {
    (state.players || []).forEach((player, index) => {
      if (player.declared_ready && !prevState.players?.[index]?.declared_ready) announceReady(index);
    });
  }
  updateActionButtonsForState(state);
  if (state.phase !== 'waiting' && state.phase !== 'lobby') updateActionButtons(pendingActions);
  syncChangchunState(state);
  syncClaimPrompt(state);
  refreshHandActionPreview();
  globalThis.ListeningTiles?.update(state, PLAYER_ID);
  globalThis.RiverInspect?.update(state, PLAYER_ID);
  globalThis.__lotusSnapshot = [state, myPlayerIdx];
  globalThis.LotusBridge?.update(state, myPlayerIdx);

  // Fade the board back in (removes the instant-hide class set by "Play Again").
  const boardEl = document.querySelector('.board-wrapper');
  if (boardEl?.classList.contains('board-dealing')) {
    requestAnimationFrame(() => boardEl.classList.remove('board-dealing'));
  }

  // Trigger tile-by-tile deal animation after the new frame has painted.
  if (isDealEvent) {
    requestAnimationFrame(() => _triggerDealAnimation());
  }
}

function handleActionRequired(msg) {
  if (msg.player_idx === myPlayerIdx) {
    const lockedReady = Boolean(gameState?.players?.[myPlayerIdx]?.declared_ready);
    if (lockedReady && msg.actions?.includes('discard')
        && (gameState.phase !== 'discarding' || gameState.current_turn !== myPlayerIdx
          || (msg.drawn_tile && msg.drawn_tile !== gameState.last_drawn_tile))) return;
    // 立即记录 pendingActions（双击出牌等逻辑依赖此值），
    // 但延迟显示操作按钮，等待上一轮 AI 动作的语音播完，
    // 使音效与界面操作在时序上保持一致（最长等 1.5 秒）。
    pendingActions = lockedReady && Array.isArray(gameState?.available_actions)
      ? (msg.actions || []).filter(action => gameState.available_actions.includes(action)) : msg.actions || [];
    if (gameState) {
      gameState.ready_waits = Array.isArray(msg.ready_waits) ? [...msg.ready_waits] : [];
      if (Array.isArray(msg.listening_waits)) gameState.listening_waits = [...msg.listening_waits];
      if (Object.prototype.hasOwnProperty.call(msg, 'hand_requirements')) gameState.hand_requirements = msg.hand_requirements;
      gameState.discard_waits = msg.discard_waits && typeof msg.discard_waits === 'object' ? msg.discard_waits : {};
      if (msg.possible_remaining_counts && typeof msg.possible_remaining_counts === 'object') {
        gameState.possible_remaining_counts = msg.possible_remaining_counts;
      }
    }

    const revision = stateRevision;
    const showUI = () => {
      if (revision !== stateRevision || discardPending) return;
      lastDrawnTile = lockedReady ? gameState?.last_drawn_tile ?? null : msg.drawn_tile ?? gameState?.last_drawn_tile ?? null;
      if (lockedReady) syncReadyDrawSelection(gameState, pendingActions);
      updateActionButtons(pendingActions);
      syncChangchunState(gameState);
      globalThis.RiverInspect?.update({...gameState, available_actions:pendingActions}, PLAYER_ID);
      globalThis.ListeningTiles?.update(gameState, PLAYER_ID);
      globalThis.HandRequirements?.update(gameState, PLAYER_ID);

      if (pendingActions.includes('discard')) {
        setStatus('轮到你了，选择一张牌出牌', 'info');

        // Auto-select the just-drawn tile when the server tells us which it is.
        if (!lockedReady && msg.drawn_tile && selectedTile === null) {
          // Deselect any previous selection first.
          const prev = document.querySelector('.my-hand .tile.selected');
          if (prev) prev.classList.remove('selected');
          selectedTile = null;

          // Find the drawn tile element in the hand and select it.
          const handEl = document.getElementById('my-hand');
          if (handEl) {
            const tiles = [...handEl.querySelectorAll('.tile[data-tile]')];
            const tileEl = tiles.filter(el => el.dataset.tile === msg.drawn_tile).at(-1);
            if (tileEl) selectTile(msg.drawn_tile, tileEl);
          }
          // 不播报自己摸到的牌牌名（避免每次摸牌都念）
        }
      } else if (gameState?.phase === 'winning' && pendingActions.includes('win')) {
        setStatus(`${gameState.pending_bao_win?.win_type || '胡牌'}，点击胡牌确认`, 'success');
      } else if (gameState?.phase === 'drawing' && pendingActions.includes('ready')) {
        setStatus('摸牌前可选择报听，或先摸牌', 'info');
      } else {
        setStatus('轮到你了，请选择操作', 'info');
      }
    };

    if (lockedReady) { showUI(); return; }
    const speech = getSpeech();
    if (speech && speech.isSpeaking()) {
      speech.onSilent(showUI, 1500); // 最长等 1.5 秒
    } else {
      showUI();
    }
  } else {
    pendingActions = [];
    updateActionButtons([]);
    const who = getPlayerName(msg.player_idx);
    setStatus(`等待${who}操作…`);
  }
}

function handleClaimWindow(msg) {
  // A delayed message from an older response window must not reopen it.
  if (Number.isInteger(msg.claim_generation) && Number.isInteger(gameState?.claim_generation)
      && msg.claim_generation < gameState.claim_generation) return;
  const sameWindow = Number.isInteger(msg.claim_generation)
    && msg.claim_generation === gameState?.claim_generation;
  if (sameWindow && (gameState.phase !== 'claiming' || gameState.last_discard !== msg.tile)) return;
  clearDiscardTap();
  globalThis.EggPicker?.close();
  activeEggKey = null;
  pendingActions = sameWindow && Array.isArray(gameState.available_actions)
    ? (msg.actions || []).filter(action => gameState.available_actions.includes(action)) : (msg.actions || []);
  if (!pendingActions.some(action => ['win', 'kong', 'pung', 'chow'].includes(action))) {
    hideClaimOverlay({ forget: false });
    return;
  }
  if (showClaimOverlay(msg.tile, pendingActions, msg.timeout ?? 30, msg)) {
    getSpeech()?.speakTile(msg.tile);
    setStatus('请选择响应操作，或点击过牌');
  }
}

function handleGameOver(msg) {
  if (Number.isInteger(msg.round_number) && Number.isInteger(gameState?.round_number)
      && msg.round_number < gameState.round_number) return;
  hideClaimOverlay();
  globalThis.EggPicker?.close();
  activeEggKey = null;
  if (gameState) {
    gameState = { ...gameState, phase: 'ended', winner: msg.winner_id,
      winning_tile: msg.winning_tile, win_ron: msg.win_ron,
      win_discarder_idx: msg.win_discarder_idx, win_type: msg.win_type,
      treasure: msg.treasure ?? gameState.treasure,
      cumulative_scores: msg.cumulative_scores || gameState.cumulative_scores };
    renderBoard(gameState);
  }
  const winningPlayer = gameState?.players?.find(player => player.id === msg.winner_id);
  const winnerName = winningPlayer ? displayPlayerName(winningPlayer) : (msg.winner_id || '无人');

  // Derive win type from win_ron flag and han breakdown.
  // win_ron: true=荣和, false=自摸, null/undefined=流局
  const hasWinner = msg.winner_idx !== null && msg.winner_idx !== undefined && msg.winner_idx >= 0;
  let winType = null;  // null means draw (流局)
  if (hasWinner) {
    const isLingshang = (msg.han_breakdown || []).some(h => h.name_cn === '嶺上開花');
    const treasureWin = (msg.han_breakdown || []).find(h => ['通宝胡', '摸宝胡'].includes(h.name_cn));
    if (treasureWin) {
      winType = treasureWin.name_cn;
    } else if (isLingshang) {
      winType = '嶺上開花';
    } else if (msg.win_ron === false) {
      winType = '自摸';
    } else {
      winType = '点炮';
    }
  }

  // Don't replay sounds when reconnecting to an already-finished game.
  if (!msg.is_reconnect) {
    if (hasWinner) {
      const winTypeText = winType ? `${winType}！` : '';
      if (!_myWinSent) {
        getSpeech()?.speak(`胡！${winTypeText}`, 'immediate');
        playWinEffect();   // 程序化音效：锣 → 五声音阶 → 和弦 → 闪烁
      } else {
        // Local player already heard "胡！" — queue the win type only.
        getSpeech()?.speak(winTypeText, 'queue');
      }
    } else {
      playDrawEffect();
      getSpeech()?.speak('流局', 'immediate');
    }
  }
  _myWinSent = false;

  const requiredPlayers = msg.next_round_required_ids ?? gameState?.next_round_required_ids
    ?? gameState?.players?.filter(player => !player.is_ai && !player.id.startsWith('ai_player_')).map(player => player.id) ?? [];
  const readyPlayers = msg.next_round_ready_ids ?? gameState?.next_round_ready_ids ?? [];
  const canRestart = !msg.match_complete && requiredPlayers.includes(PLAYER_ID) && !readyPlayers.includes(PLAYER_ID);

  // chip_changes is computed by the backend at settlement time and persisted on
  // the Room, so it's correct even for reconnects (where prevChips == newChips).
  const chipChanges = msg.chip_changes || {};

  // Resolve current-round dealer player ID from dealer_idx.
  const dealerIdx = msg.dealer_idx ?? gameState?.dealer_idx ?? 0;
  const dealerId  = gameState?.players?.[dealerIdx]?.id ?? null;

  if (globalThis.RoundResult) {
    document.getElementById('game-over-modal')?.classList.add('hidden');
    RoundResult.show(gameState, msg, {
      playerId: PLAYER_ID,
      canContinue: canRestart,
      makeTileEl,
      onContinue: roundNumber => {
        if (!ws || ws.readyState !== WebSocket.OPEN) throw new Error('尚未连接服务器，请稍后重试');
        sendAction('restart_game', { round_number: roundNumber });
      },
      onReview: () => { window._endReveal = true; renderBoard(gameState); },
      onResults: () => { window.location.href = `results.html?room=${encodeURIComponent(ROOM_ID)}`; },
      onRematch: async () => {
        const response = await fetch(`/api/rooms/${encodeURIComponent(ROOM_ID)}/rematch`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ player_id: PLAYER_ID }),
        }).catch(() => { throw new Error('网络连接失败，请重试。'); });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : '暂时无法回到房间，请重试。');
        const room = data.room || data;
        if (typeof room.id !== 'string' || !room.id) throw new Error('未收到准备房间，请重试。');
        window.location.href = `room.html?room=${encodeURIComponent(room.id)}`;
      },
      onLobby: () => { window.location.href = 'index.html'; },
    });
  } else {
  showGameOverModal(
    winnerName,
    msg.scores || {},
    msg.cumulative_scores || {},
    msg.round_number,
    msg.han_breakdown || [],
    msg.han_total || 0,
    canRestart,
    chipChanges,
    dealerId,
    winType
  );
  }
  setStatus(hasWinner ? `本局结束，${winnerName}胡牌` : '流局，蛋分和杠分照常结算', 'success');
  disableAllActionButtons();
  if (msg.match_complete) setStatus('本场圈数已完成，可查看总成绩或复盘牌桌。', 'success');
}

/* ============================================================
   RENDER BOARD
   ============================================================ */
function tableTreasure(state) {
  const treasure = state?.treasure;
  // Older ended snapshots hid the active indicator from non-ready viewers.
  // A confirmed bao win already publishes that exact indicator as winning_tile.
  if (state?.phase === 'ended' && ['通宝胡', '摸宝胡'].includes(state.win_type)
      && state.winning_tile && !treasure?.active_tile) {
    return { ...treasure, expired_tiles: treasure?.expired_tiles ?? null,
      active_tile: state.winning_tile };
  }
  return treasure;
}

function renderTreasure(treasure) {
  const oldTiles = document.getElementById('expired-treasures');
  const active = document.getElementById('active-treasure');
  if (!oldTiles || !active) return;
  oldTiles.replaceChildren();
  active.replaceChildren();
  for (const tile of treasure?.expired_tiles || []) oldTiles.append(makeTileEl(tile));
  oldTiles.hidden = !oldTiles.childElementCount;
  if (!treasure?.indicator_count && !treasure?.active_tile) {
    active.textContent = '未打宝';
    return;
  }
  const hidden = treasure.active_tile == null;
  const tile = makeTileEl(treasure.active_tile, { faceDown: hidden });
  tile.setAttribute('aria-label', hidden ? '新宝牌，报听后可见' : tile.title);
  if (hidden) tile.title = '报听后可见';
  if (!hidden) tile.classList.add('round-winning-tile');
  active.append(tile);
}

function tableRonSource(state) {
  if (state?.phase !== 'ended' || state.win_ron !== true || !state.winning_tile) return null;
  const players = state.players || [];
  const winnerIndex = players.findIndex(player => player.id === state.winner);
  const sourceIndex = state.win_discarder_idx;
  if (winnerIndex < 0 || !Number.isInteger(sourceIndex) || !players[sourceIndex] || sourceIndex === winnerIndex) return null;
  return { playerIndex: sourceIndex, winnerIndex, tile: state.winning_tile };
}

function tableHandTiles(player, state) {
  const tiles = [...getHandTiles(player)];
  const source = tableRonSource(state);
  if (source && player.id === state.winner) {
    const index = tiles.lastIndexOf(source.tile);
    if (index >= 0) tiles.splice(index, 1);
  }
  return tiles;
}

function handDrawPresentation(player, playerIdx, state) {
  const tiles = sortHandTiles(tableHandTiles(player, state));
  const pending = state.phase === 'winning' && state.current_turn === playerIdx ? state.pending_bao_win : null;
  const endedBao = state.phase === 'ended' && state.winner === player.id && ['通宝胡','摸宝胡'].includes(state.win_type);
  const type = pending?.win_type || (endedBao ? state.win_type : null);
  const drawn = pending?.winning_tile || (endedBao ? state.winning_tile : null)
    || (state.phase === 'discarding' && state.current_turn === playerIdx ? state.last_drawn_tile : null);
  const virtual = type === '通宝胡' && Boolean(drawn);
  if (drawn) {
    const index=tiles.lastIndexOf(drawn);
    if (virtual) tiles.push(drawn);
    else if(index>=0) tiles.push(tiles.splice(index,1)[0]);
  }
  return {tiles,drawn,virtual,bao:Boolean(type)};
}

function tablePlayerCount(state = gameState) {
  return state?.players?.length === 3 ? 3 : 4;
}

function tablePosition(playerIndex, state = gameState, viewerIndex = myPlayerIdx) {
  const count = tablePlayerCount(state);
  const relative = (playerIndex - Math.max(0, viewerIndex) + count) % count;
  return (count === 3 ? ['bottom', 'right', 'left'] : ['bottom', 'right', 'top', 'left'])[relative];
}

function syncTablePositions(state) {
  const occupied = new Set(state.players.map((_, index) => tablePosition(index, state)));
  for (const position of ['bottom', 'right', 'top', 'left']) {
    const hidden = !occupied.has(position);
    for (const id of [`area-${position}`, `${position}-strip`, `score-${position}`, `wind-${position}`]) {
      const element = document.getElementById(id);
      if (element) element.hidden = hidden;
    }
    if (hidden) {
      for (const id of [`${position}-hand`, `${position}-melds`]) {
        const element = document.getElementById(id);
        if (element) { element.replaceChildren(); delete element.dataset.tilesKey; delete element.dataset.meldsKey; }
      }
    }
  }
  document.getElementById('compass-scores')?.setAttribute('aria-label', `${state.players.length === 3 ? '三' : '四'}家分数`);
}

function renderBoard(state) {
  if (!state?.players) return;
  globalThis.LotusEggZones?.update(state, myPlayerIdx);
  syncTablePositions(state);
  renderTreasure(tableTreasure(state));
  (state.players || []).forEach((player, index) => {
    const position = tablePosition(index, state);
    const area = document.getElementById(`area-${position}`);
    if (!area) return;
    area.classList.toggle('round-winner', state.phase === 'ended' && player.id === state.winner);
    area.classList.toggle('round-discarder', state.phase === 'ended' && state.win_ron && index === state.win_discarder_idx);
  });
  if (!state || !state.players) return;

  const players  = state.players;
  const discards = state.discards || [];
  // Render each player
  for (let i = 0; i < players.length; i++) {
    const pos = tablePosition(i, state);
    const player = players[i];

    if (pos === 'bottom') {
      renderMyHand(player, i, state);
    } else {
      renderOpponent(player, i, pos, state, discards[i] || []);
    }
  }

  // Center table
  renderCenterTable(state, discards, players);

  // Status update for current turn (if no pending action message overrode it)
  if (pendingActions.length === 0 && !inClaimWindow) {
    const phase = state.phase || '';
    const currentTurnIdx = state.current_turn ?? -1;

    if (phase === 'ended') {
      setStatus('本局已结束，可查看结算或继续下一局。');
    } else if (phase === 'waiting' || phase === 'lobby') {
      setStatus('准备好后由房主开始对局');
    } else if (phase === 'claiming') {
      setStatus('正在处理其他玩家的响应…');
    } else if (phase === 'winning') {
      setStatus(`等待${getPlayerName(currentTurnIdx)}确认胡牌…`);
    } else if (currentTurnIdx === myPlayerIdx) {
      setStatus('轮到你了，选择一张牌出牌');
    } else {
      setStatus(`等待${getPlayerName(currentTurnIdx)}出牌…`);
    }
  }
}

/* ---------- My Hand ---------- */
function renderMyHand(player, playerIdx, state) {
  const handEl   = document.getElementById('my-hand');
  const meldsEl  = document.getElementById('my-melds');
  const labelEl  = document.getElementById('my-label');
  sizeOwnMelds(player, state);

  if (labelEl) {
    const chips = (state.cumulative_scores || {})[player.id] ?? '–';
    const isDealer = (state.dealer_idx === playerIdx);
    const dealerBadge = isDealer ? '<span class="dealer-badge">庄</span>' : '';
    labelEl.innerHTML = `<span class="player-name">${escapeHtml(player.id)}${dealerBadge}</span>
      <span class="player-score">筹码: ${chips}</span>`;
  }

  // Render hand tiles
  handEl.innerHTML = '';
  const hand = tableHandTiles(player, state);
  sortHandTiles(hand).forEach(tileStr => {
    const el = makeTileEl(tileStr, { clickable: true, selected: tileStr === selectedTile });
    handEl.appendChild(el);
  });

  // Render melds
  meldsEl.innerHTML = '';
  (player.melds || []).forEach(meld => {
    const group = document.createElement('span');
    group.classList.add('meld-group');
    meld.forEach(t => group.appendChild(makeTileEl(t)));
    meldsEl.appendChild(group);
  });

  // Flowers
  (player.flowers || []).forEach(t => {
    const el = makeTileEl(t);
    el.style.marginLeft = '4px';
    meldsEl.appendChild(el);
  });

  // Highlight my area if it's my turn
  const myArea = document.getElementById('area-bottom');
  if (myArea) {
    myArea.classList.toggle('active-turn', state.current_turn === playerIdx);
  }
}

/* ---------- Opponent ---------- */
function revealOpponentHand(player, state) {
  return state?.phase === 'ended' && Boolean(state.winner) && player?.id === state.winner
    && player?.hand?.hidden !== true && getHandTiles(player).length > 0;
}

function fixedTileUnits(player) {
  const melds = (player.melds || []).reduce((count, meld, index) => {
    const metadata = player.meld_sources?.[index];
    const called = metadata?.from_player != null && metadata?.called_tile != null;
    return count + meld.length - (metadata?.kind === 'added_kong' ? 1 : 0) + (called ? .4 : 0);
  }, 0);
  return melds + (globalThis.LotusEggZones ? 0 : (player.eggs || []).reduce((count, egg) => count + Math.min(6, egg.tiles?.length || 0), 0));
}

function sizeOwnMelds(player, state) {
  const el = document.getElementById('my-melds');
  if (!el?.style?.setProperty) return;
  el.style.setProperty('--self-hand-count', tableHandTiles(player, state).length);
  el.style.setProperty('--self-fixed-units', Math.max(1, fixedTileUnits(player)));
  el.style.setProperty('--self-fixed-groups', (player.melds?.length || 0) + (player.eggs?.length || 0));
}

function sizeOpponentRail(player, position, state) {
  const strip = document.getElementById(`${position}-strip`);
  const handEl = document.getElementById(`${position}-hand`);
  const revealed = revealOpponentHand(player, state);
  handEl?.classList.toggle('is-revealed', revealed);
  if (!strip?.style?.setProperty) return;
  const concealed = revealed ? 0 : getHandCount(player);
  const handUnits = revealed ? tableHandTiles(player, state).length : 0;
  strip.style.setProperty('--concealed-count', concealed);
  strip.style.setProperty('--public-units', Math.max(1, handUnits + fixedTileUnits(player)));
  strip.style.setProperty('--rail-groups', (player.melds?.length || 0) + (player.eggs?.length || 0));
}

function renderOpponent(player, playerIdx, position, state, discardPile) {
  const areaId = `area-${position}`;
  const area = document.getElementById(areaId);
  if (!area) return;

  area.classList.toggle('active-turn', state.current_turn === playerIdx);

  // Label
  let labelEl = area.querySelector('.player-label');
  if (!labelEl) {
    labelEl = document.createElement('div');
    labelEl.className = 'player-label';
    area.insertBefore(labelEl, area.firstChild);
  }
  const chips = (state.cumulative_scores || {})[player.id] ?? '–';
  const isDealer = (state.dealer_idx === playerIdx);
  const dealerBadge = isDealer ? '<span class="dealer-badge">庄</span>' : '';
  labelEl.innerHTML = `<span class="player-name">${escapeHtml(player.id)}${dealerBadge}</span>
    <span class="player-score">筹码: ${chips}</span>`;

  // Concealed hands stay hidden after a draw or another player's win.
  let handEl = area.querySelector('.opponent-hand');
  if (!handEl) {
    handEl = document.createElement('div');
    handEl.className = 'opponent-hand';
    area.appendChild(handEl);
  }
  handEl.innerHTML = '';
  const revealed = revealOpponentHand(player, state);
  handEl.classList.toggle('is-revealed', revealed);
  if (revealed) {
    const source = tableRonSource(state);
    let marked = false;
    sortHandTiles(tableHandTiles(player, state)).forEach(tile => {
      const winning = !source && !marked && tile === state.winning_tile;
      if (winning) marked = true;
      handEl.appendChild(makeTileEl(tile, { winning }));
    });
  } else {
    for (let i = 0; i < getHandCount(player); i++) handEl.appendChild(makeTileEl('?', { faceDown: true }));
  }
  sizeOpponentRail(player, position, state);

  // Melds (shown face-up)
  let meldsEl = area.querySelector('.opp-melds');
  if (!meldsEl) {
    meldsEl = document.createElement('div');
    meldsEl.className = 'opp-melds';
    meldsEl.style.display = 'flex';
    meldsEl.style.flexWrap = 'wrap';
    meldsEl.style.gap = '2px';
    meldsEl.style.justifyContent = 'center';
    meldsEl.style.marginTop = '2px';
    area.appendChild(meldsEl);
  }
  meldsEl.innerHTML = '';
  (player.melds || []).forEach(meld => {
    const group = document.createElement('span');
    group.classList.add('meld-group');
    meld.forEach(t => {
      const te = makeTileEl(t);
      te.style.width  = '18px';
      te.style.height = '24px';
      te.style.fontSize = '0.55rem';
      group.appendChild(te);
    });
    meldsEl.appendChild(group);
  });
}

/* ---------- Center Table ---------- */
function renderCenterTable(state, discards, players) {
  const ronSource = tableRonSource(state);
  // Wall count — guard against same-value writes.
  const wallEl = document.getElementById('wall-count');
  if (wallEl) {
    const wallTxt = String(state.wall_remaining ?? state.wall_count ?? '?');
    if (wallEl.textContent !== wallTxt) wallEl.textContent = wallTxt;
  }

  // Assign physical rivers from the actual player count, including shuffled seats.
  {
    for (let i = 0; i < 4; i++) {
      const position = tablePosition(i, state);
      const el  = document.getElementById(`discard-pile-${i}`);
      if (!el) continue;
      const absent = i >= players.length;
      el.hidden = absent;
      if (el.parentElement?.classList.contains('river-seat')) {
        el.parentElement.hidden = absent;
        el.parentElement.dataset.seat = absent ? 'unused' : position;
      }
      if (absent) { el.replaceChildren(); delete el.dataset.ronMarkerKey; continue; }
      el.style.gridArea = position === 'bottom' ? 'my-pile' : `${position}-pile`;
      el.classList.toggle('my-discard-pile', position === 'bottom');
    }
    _discardLayoutReady = true;
  }

  // Discards for each player — incremental update to avoid SVG re-decode flicker.
  // Helper: compare two string arrays for equality.
  const _arrEq = (a, b) => a.length === b.length && a.every((v, k) => v === b[k]);

  for (let i = 0; i < players.length; i++) {
    const pileEl = document.getElementById(`discard-pile-${i}`);
    if (!pileEl) continue;

    const pile    = (discards[i] || []);
    // The server owns the completed winning hand. On the table, display the
    // claimed winning tile once at its source, alongside that player's river.
    const visible = ronSource?.playerIndex === i ? [...pile, ronSource.tile] : pile;

    // Update the label text without touching tiles (guard against no-op writes).
    const lblText = players[i] ? players[i].id : `P${i + 1}`;
    let lbl = pileEl.querySelector('.discard-pile-label');
    if (lbl) {
      if (lbl.textContent !== lblText) lbl.textContent = lblText;
    } else {
      lbl = document.createElement('div');
      lbl.className = 'discard-pile-label';
      lbl.textContent = lblText;
      pileEl.prepend(lbl);
    }

    // Determine what tiles are currently in the DOM.
    const existingTileEls  = [...pileEl.querySelectorAll(':scope > .tile')];
    const existingKeys     = existingTileEls.map(el => el.dataset.tile);

    if (_arrEq(existingKeys, visible)) {
      // Identical — nothing to do.
    } else if (visible.length === existingKeys.length + 1 &&
               _arrEq(existingKeys, visible.slice(0, -1))) {
      // Normal discard: one tile appended at the end.
      pileEl.appendChild(makeTileEl(visible[visible.length - 1]));
    } else if (visible.length === existingKeys.length - 1 &&
               _arrEq(visible, existingKeys.slice(0, -1))) {
      // Tile was claimed (pung / chow / kong): remove the last DOM element.
      existingTileEls[existingTileEls.length - 1].remove();
    } else if (visible.length === existingKeys.length &&
               _arrEq(existingKeys.slice(1), visible.slice(0, -1))) {
      // Sliding window: pile grew past 12. Remove first element, append new last.
      existingTileEls[0].remove();
      pileEl.appendChild(makeTileEl(visible[visible.length - 1]));
    } else {
      // Full rebuild: new game or other structural change.
      pileEl.innerHTML = '';
      const rebuildLbl = document.createElement('div');
      rebuildLbl.className = 'discard-pile-label';
      rebuildLbl.textContent = lblText;
      pileEl.appendChild(rebuildLbl);
      visible.forEach(tStr => pileEl.appendChild(makeTileEl(tStr)));
    }
    const markerKey = ronSource?.playerIndex === i
      ? `${state.round_number}:${state.winner}:${ronSource.tile}:${visible.length}` : '';
    if (markerKey && pileEl.dataset.ronMarkerKey !== markerKey) pileEl.scrollTop = pileEl.scrollHeight;
    pileEl.dataset.ronMarkerKey = markerKey;
  }

  players.forEach((player, index) => {
    const pile = document.getElementById(`discard-pile-${index}`);
    pile?.querySelectorAll(':scope > .tile').forEach((tile, tileIndex) => {
      const isDeclaration = player.declared_ready && player.ready_discard_index === tileIndex;
      const isRonTile = ronSource?.playerIndex === index && tileIndex === (discards[index] || []).length;
      tile.classList.toggle('ready-discard', isDeclaration);
      tile.classList.toggle('tile-winning', isRonTile);
      tile.classList.toggle('ron-discard-tile', isRonTile);
      const label = isRonTile ? `${displayPlayerName(player)}点炮 · ${claimTileName(tile.dataset.tile)}`
        : isDeclaration ? `报听宣告牌 ${claimTileName(tile.dataset.tile)}` : claimTileName(tile.dataset.tile);
      tile.setAttribute('aria-label', label);
      tile.title = label;
    });
  });

  const round = document.getElementById('table-round');
  if (round) round.textContent = `第 ${state.round_number || 1} 局`;
  players.forEach((player, index) => {
    const score = document.getElementById(`score-${tablePosition(index, state)}`);
    if (!score) return;
    const value = (state.cumulative_scores || {})[player.id] ?? state.starting_score ?? state.settings?.starting_score ?? 0;
    score.textContent = `${index === state.dealer_idx ? '庄 ' : ''}${value}`;
    score.classList.toggle('score-active', index === state.current_turn);
    const wind = document.getElementById(`wind-${tablePosition(index, state)}`);
    if (wind) {
      wind.textContent = ['东', '南', '西', '北'][(index - state.dealer_idx + players.length) % players.length];
      wind.classList.toggle('wind-dealer', index === state.dealer_idx);
    }
  });

  // Reuse the tile body; show the new full text face until its image is decoded.
  const lastDiscardEl = document.getElementById('last-discard');
  if (lastDiscardEl) {
    if (state.last_discard) {
      const existingTile = lastDiscardEl.querySelector('.tile');
      if (!existingTile) {
        // First appearance — create from scratch.
        lastDiscardEl.innerHTML = '';
        lastDiscardEl.appendChild(makeTileEl(state.last_discard));
      } else if (existingTile.dataset.tile !== state.last_discard) {
        setTileFace(existingTile, state.last_discard);
      }
    } else {
      if (lastDiscardEl.innerHTML !== '') lastDiscardEl.innerHTML = '';
    }
  }

  // Phase / turn info in center — guard against same-value writes.
  const phaseEl = document.getElementById('center-phase');
  if (phaseEl) {
    const phaseTxt = formatPhase(state.phase);
    if (phaseEl.textContent !== phaseTxt) phaseEl.textContent = phaseTxt;
  }
}

function announceReady(playerIndex) {
  const area = document.getElementById(`area-${tablePosition(playerIndex)}`);
  if (!area) return;
  area.querySelector('.ready-announcement')?.remove();
  const banner = document.createElement('div');
  banner.className = 'ready-announcement';
  banner.textContent = '报听';
  banner.setAttribute('role', 'status');
  area.append(banner);
  getSpeech()?.speak('报听', 'immediate');
  setTimeout(() => banner.remove(), 1600);
}

function formatPhase(phase) {
  if (!phase) return '';
  const map = {
    waiting: '等待开局',
    dealing: '发牌中',
    drawing: '摸牌中',
    discarding: '等待出牌',
    claiming: '响应中',
    winning: '等待胡牌确认',
    finished: '已结束', ended: '已结束',
    lobby: '大厅',
  };
  return map[phase.toLowerCase()] || phase;
}

/* ============================================================
   ACTION BUTTONS
   ============================================================ */
const ACTION_BTNS = {
  discard: 'btn-discard',
  pung:    'btn-pung',
  chow:    'btn-chow',
  kong:    'btn-kong',
  win:     'btn-win',
  skip:    'btn-skip',
  ready: 'btn-ready',
  draw: 'btn-draw',
  lay_egg: 'btn-lay-egg',
  finish_eggs: 'btn-finish-eggs',
  supplement_egg: 'btn-supplement-egg',
  start_game: 'btn-start',
};

function updateActionButtonsForState(state) {
  const phase = (state.phase || '').toLowerCase();
  const isMyTurn = state.current_turn === myPlayerIdx;

  // Start Game button: visible in waiting/lobby phase
  setButtonVisible('btn-start', phase === 'waiting' || phase === 'lobby');

  // During normal play
  if (phase !== 'waiting' && phase !== 'lobby') {
    // Discard: my turn + discarding phase + tile selected
    const canDiscard = isMyTurn && phase === 'discarding' && !!selectedTile;
    setButtonEnabled('btn-discard', canDiscard);

    // Claim buttons hidden unless we get action_required or claim_window
    if (!inClaimWindow && pendingActions.length === 0) {
      setButtonEnabled('btn-pung', false);
      setButtonEnabled('btn-chow', false);
      setButtonEnabled('btn-kong', false);
      setButtonEnabled('btn-win',  false);
      setButtonEnabled('btn-skip', false);
    }
  }
}

function updateActionButtons(actions) {
  const actionSet = new Set(autoPlayActive() ? [] : gameState?.phase === 'winning'
    ? (gameState.current_turn === myPlayerIdx && actions.includes('win') ? ['win'] : [])
    : actions);

  // Discard
  const canDiscard = actionSet.has('discard') && !!selectedTile;
  setButtonEnabled('btn-discard', canDiscard);
  setButtonVisible('btn-discard', actionSet.has('discard'));

  // Claim actions
  const hasClaimChoice = ['pung', 'chow', 'kong', 'win'].some(action => actionSet.has(action));
  ['pung', 'chow', 'kong', 'win', 'skip'].forEach(act => {
    const available = actionSet.has(act) && (act !== 'skip' || hasClaimChoice);
    setButtonEnabled(act === 'skip' ? 'btn-skip' : `btn-${act}`, available);
    setButtonVisible(act === 'skip' ? 'btn-skip' : `btn-${act}`, available);
  });

  for (const action of ['ready', 'draw', 'lay_egg', 'finish_eggs', 'supplement_egg']) {
    const id = ACTION_BTNS[action];
    const allowed = ['ready', 'draw'].includes(action)
      ? canChooseBeforeDraw(action, actionSet)
      : actionSet.has(action);
    setButtonVisible(id, allowed);
    setButtonEnabled(id, allowed && !specialActionPending && !discardPending);
  }
  if (gameState?.players?.[myPlayerIdx]?.declared_ready && selectedTile !== lastDrawnTile) {
    setButtonEnabled('btn-discard', false);
  }
  // Start game hidden during active play
  setButtonVisible('btn-start', false);
}

function disableAllActionButtons() {
  Object.values(ACTION_BTNS).forEach(id => {
    const el = document.getElementById(id);
    if (el) el.disabled = true;
  });
}

function setButtonEnabled(id, enabled) {
  const el = document.getElementById(id);
  if (el) el.disabled = !enabled;
}

function setButtonVisible(id, visible) {
  const el = document.getElementById(id);
  if (el) el.classList.toggle('hidden', !visible);
}

/* ============================================================
   TILE SELECTION
   ============================================================ */
function readyDrawnTile(state = gameState, actions = state?.available_actions || []) {
  const player = state?.players?.[myPlayerIdx];
  return player?.declared_ready && state.phase === 'discarding' && state.current_turn === myPlayerIdx
    && !state.self_controls?.auto_play && actions.includes('discard') && state.last_drawn_tile
    && getHandTiles(player).includes(state.last_drawn_tile) ? state.last_drawn_tile : null;
}

function readyDrawnElement(state = gameState) {
  const tile = readyDrawnTile(state, pendingActions);
  return tile ? [...(document.getElementById('my-hand')?.querySelectorAll('.tile[data-tile]') || [])]
    .filter(element => element.dataset.tile === tile).at(-1) || null : null;
}

function canUseHandTileElement(tile, element) {
  if (!gameState?.players?.[myPlayerIdx]?.declared_ready) return true;
  return tile === readyDrawnTile(gameState, pendingActions) && element === readyDrawnElement();
}

function syncReadyDrawSelection(state = gameState, actions = state?.available_actions || []) {
  if (!state?.players?.[myPlayerIdx]?.declared_ready) return;
  selectedTile = readyDrawnTile(state, actions);
  const hand = document.getElementById('my-hand');
  const target = readyDrawnElement(state);
  hand?.querySelectorAll('.tile').forEach(tile => tile.classList.toggle('selected', tile === target && selectedTile !== null));
  if (hand?.dataset) delete hand.dataset.selectedTile;
}

function selectTile(tileStr, el, scroll = true) {
  if (autoPlayActive() || discardPending || specialActionPending || gameState?.phase === 'winning') return;
  if (!canUseHandTileElement(tileStr, el)) return;
  const previous = document.querySelector('.my-hand .tile.selected');
  if (previous && previous !== el) previous.classList.remove('selected');
  selectedTile = tileStr;
  el.classList.add('selected');

  // Re-evaluate discard button
  if (gameState) {
    const phase = (gameState.phase || '').toLowerCase();
    const isMyTurn = gameState.current_turn === myPlayerIdx;
    const canDiscard = (isMyTurn && phase === 'discarding' && !!selectedTile)
                    || (pendingActions.includes('discard') && !!selectedTile);
    setButtonEnabled('btn-discard', canDiscard);
  }

  if (gameState) setButtonEnabled('btn-ready', canChooseBeforeDraw('ready') && !specialActionPending);

  // 手机端：选中的牌自动滚动到手牌区中央，方便查看
  if (scroll && el && el.scrollIntoView) {
    el.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }
}

/* ============================================================
   WIN SOUND EFFECT  (Web Audio API — zero audio files)

   Four-layer procedural fanfare:
   ① Deep gong  ② Pentatonic rising arpeggio (C E G A C)
   ③ Full triumphant chord  ④ Sparkle cascade
   ============================================================ */

/* ============================================================
   SHARED AUDIO CONTEXT

   Mobile browsers (especially iOS Safari) require AudioContext
   to be created or resumed within a synchronous user gesture.
   We maintain a single shared context: initialized on first
   touch/click, kept alive, and resumed if suspended (e.g. after
   the app is backgrounded).  All SFX functions use _getAC()
   instead of creating a new context on every call.
   ============================================================ */

let _sharedAudioCtx = null;

function _getAC() {
  if (globalThis.MAHJONG_MUTED) return null;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  if (!_sharedAudioCtx) {
    try { _sharedAudioCtx = new AC(); } catch (_) { return null; }
  }
  if (_sharedAudioCtx.state === 'suspended') {
    _sharedAudioCtx.resume().catch(() => {});
  }
  return _sharedAudioCtx;
}

// Unlock the shared AudioContext on the first user gesture so that
// subsequent calls from WebSocket handlers (non-gesture) also produce sound.
if (typeof document !== 'undefined') {
  const _unlockAudio = () => _getAC();
  document.addEventListener('touchstart', _unlockAudio, { passive: true });
  document.addEventListener('click',      _unlockAudio, { passive: true });
}

/* ============================================================
   MELD SOUND EFFECTS (Web Audio API)
   ============================================================ */

function playDiscardEffect() {
  const ctx = _getAC();
  if (!ctx) return;
  try {
    const t = ctx.currentTime;
    // Short, crisp tile-on-table click (~120ms)
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.value = 300;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.18, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    o.connect(g);
    g.connect(ctx.destination);
    o.start(t);
    o.stop(t + 0.15);
  } catch (_) {}
}

function playChowEffect() {
  const ctx = _getAC();
  if (!ctx) return;
  try {
    const t = ctx.currentTime;
    // A quick rising two-note sequence (like picking up something swiftly)
    // C5 -> E5
    function beep(freq, start) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = freq;
      g.gain.setValueAtTime(0, start);
      g.gain.linearRampToValueAtTime(0.3, start + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.3);
      o.connect(g);
      g.connect(ctx.destination);
      o.start(start);
      o.stop(start + 0.35);
    }
    beep(523.25, t);
    beep(659.25, t + 0.1);
  } catch (_) {}
}

function playPungEffect() {
  const ctx = _getAC();
  if (!ctx) return;
  try {
    const t = ctx.currentTime;
    // A resonant double-strike (like two tiles clacking together)
    function clack(freq, start) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'triangle';
      o.frequency.value = freq;
      g.gain.setValueAtTime(0, start);
      g.gain.linearRampToValueAtTime(0.4, start + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.25);
      o.connect(g);
      g.connect(ctx.destination);
      o.start(start);
      o.stop(start + 0.3);
    }
    clack(440, t);
    clack(440, t + 0.12);
  } catch (_) {}
}

function playKongEffect() {
  const ctx = _getAC();
  if (!ctx) return;
  try {
    const t = ctx.currentTime;
    // A heavy, powerful metallic strike (like a gong or heavy object)
    function strike(freq, start, duration, vol) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'square';
      o.frequency.value = freq;
      g.gain.setValueAtTime(0, start);
      g.gain.linearRampToValueAtTime(vol, start + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, start + duration);
      o.connect(g);
      g.connect(ctx.destination);
      o.start(start);
      o.stop(start + duration + 0.1);
    }
    strike(220, t, 0.6, 0.4);
    strike(110, t, 0.8, 0.5);
    strike(330, t + 0.05, 0.5, 0.2); // metallic overtone
  } catch (_) {}
}

function playWinEffect() {
  const ctx = _getAC();
  if (!ctx) return;
  try {
    const master = ctx.createGain();
    master.gain.value = 0.45;
    master.connect(ctx.destination);

    const t = ctx.currentTime;

    /**
     * Play a sine oscillator with a sharp attack and exponential release.
     * @param {number} freq     Frequency in Hz
     * @param {number} start    Start time (AudioContext time)
     * @param {number} decay    Duration until gain fades to ~0
     * @param {number} peak     Peak gain (0–1)
     * @param {string} [type]   Oscillator type (default 'sine')
     */
    function osc(freq, start, decay, peak, type = 'sine') {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = type;
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(peak, start + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, start + decay);
      o.connect(g);
      g.connect(master);
      o.start(start);
      o.stop(start + decay + 0.05);
    }

    /** Bell tone = fundamental + inharmonic overtone (classic bell ratio 2.76) */
    function bell(freq, start, decay, peak) {
      osc(freq,        start, decay,        peak);
      osc(freq * 2.76, start, decay * 0.55, peak * 0.35);
    }

    // ── ① Deep resonant gong (t = 0 s) ────────────────────────
    osc(55,  t, 3.0, 1.0);   // sub-bass rumble
    osc(110, t, 2.2, 0.75);
    osc(220, t, 1.4, 0.50);
    osc(440, t, 0.7, 0.25);

    // ── ② Rising pentatonic arpeggio (t = 0.12 – 0.60 s) ──────
    // C5 E5 G5 A5 C6  (Chinese pentatonic scale, celebratory feel)
    [523, 659, 784, 880, 1047].forEach((freq, i) => {
      bell(freq, t + 0.12 + i * 0.1, 0.85, 0.60);
    });

    // ── ③ Triumphant full chord (t = 0.85 s) ──────────────────
    [131, 165, 196, 262].forEach(f => osc(f, t + 0.85, 2.2, 0.50));   // bass
    [523, 659, 784].forEach(f => bell(f, t + 0.85, 2.0, 0.45));        // mid
    [1047, 1319, 1568].forEach(f => bell(f, t + 0.90, 1.6, 0.25));     // high

    // ── ④ Sparkle cascade (t = 0.92 – 1.28 s) ─────────────────
    [2093, 2637, 3136, 3729, 4186, 3729, 3136, 2637, 2093, 2637, 4186]
      .forEach((f, i) => osc(f, t + 0.92 + i * 0.035, 0.16, 0.18));
  } catch (_) {}
}

function playDrawEffect() {
  const ctx = _getAC();
  if (!ctx) return;
  try {
    const t = ctx.currentTime;
    // Two descending tones: neutral, slightly melancholic (流局 / draw)
    function tone(freq, start, duration) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = freq;
      g.gain.setValueAtTime(0, start);
      g.gain.linearRampToValueAtTime(0.28, start + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, start + duration);
      o.connect(g);
      g.connect(ctx.destination);
      o.start(start);
      o.stop(start + duration + 0.05);
    }
    tone(440, t,        0.4);   // A4
    tone(330, t + 0.35, 0.5);   // E4
  } catch (_) {}
}

/* ============================================================
   SEND ACTIONS
   ============================================================ */
function canDiscardTile(tile) {
  return !autoPlayActive() && !!tile && !discardPending && !specialActionPending && !inClaimWindow
    && pendingActions.includes('discard')
    && gameState?.phase === 'discarding' && gameState.current_turn === myPlayerIdx
    && (!gameState.players?.[myPlayerIdx]?.declared_ready || tile === lastDrawnTile);
}

function sendDiscard() {
  if (!canDiscardTile(selectedTile)) return;
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    setStatus('尚未连接服务器，请稍候。', 'error');
    return;
  }
  const tile = selectedTile;
  discardPending = true;
  clearDiscardTap();
  disableAllActionButtons();
  _myDiscardSent = tile;
  playDiscardEffect();
  getSpeech()?.speakTile(tile, 'immediate');
  sendAction('discard', { tile });
  selectedTile = null;
}

function sendPung() {
  if (!submitClaim('pung')) return;
  playPungEffect();
  getSpeech()?.speak('碰！', 'immediate');
}

function sendChow(handTiles) {
  if (!claimPrompt || claimPrompt.submitted || !claimPrompt.actions.includes('chow')) return;
  const hand = getHandTiles(gameState?.players?.[myPlayerIdx]);
  const options = getAllChows(claimPrompt.tile, hand);
  if (!Array.isArray(handTiles)) {
    if (options.length > 1) {
      showChowOptions();
      return;
    }
    handTiles = options[0];
  }
  if (!handTiles || !options.some(option => [...option].sort().join('|') === [...handTiles].sort().join('|'))) return;
  if (!submitClaim('chow', { tiles: [...handTiles] })) return;
  playChowEffect();
  getSpeech()?.speak('吃！', 'immediate');
}

function autoSelectChow(discardedTile, hand) {
  const results = getAllChows(discardedTile, hand);
  return results.length > 0 ? results[0] : null;
}

/**
 * Return every valid chow combination for a discarded tile.
 * Each entry is a 2-element array of hand tiles needed (the third tile
 * is the discarded tile sent by the server).
 */
function getAllChows(discardedTile, hand) {
  if (!discardedTile) return [];
  const info = TILE_MAP[discardedTile];
  if (!info || !info.suit) return [];

  const num = parseInt(info.label.slice(1));
  if (isNaN(num)) return [];
  const suit = info.suit;

  // Three positions for the discarded tile in a sequence:
  //   last   (n-2, n-1, n)  → hand needs [n-2, n-1]
  //   middle (n-1, n, n+1)  → hand needs [n-1, n+1]
  //   first  (n, n+1, n+2)  → hand needs [n+1, n+2]
  const combos = [
    [num - 2, num - 1],
    [num - 1, num + 1],
    [num + 1, num + 2],
  ];

  const suitMap = { B: 'BAMBOO', C: 'CIRCLES', M: 'CHARACTERS' };
  const prefix  = suitMap[suit];
  if (!prefix) return [];

  const results = [];
  for (const combo of combos) {
    if (combo.every(n => n >= 1 && n <= 9)) {
      const needed = combo.map(n => `${prefix}_${n}`);
      const handCopy = [...hand];
      const found = needed.every(t => {
        const idx = handCopy.indexOf(t);
        if (idx !== -1) { handCopy.splice(idx, 1); return true; }
        return false;
      });
      if (found) results.push(needed);
    }
  }
  return results;
}

function chooseSelfKongTile() {
  const player = gameState?.players?.[myPlayerIdx];
  const hand = getHandTiles(player);
  const melds = player?.melds || [];
  const permitted = tile => !Array.isArray(gameState?.kong_options) || gameState.kong_options.includes(tile);
  const added = tile => hand.includes(tile) && melds.some(meld =>
    meld.length === 3 && meld.every(member => member === tile));
  const concealed = tile => hand.filter(member => member === tile).length >= 4;
  if (selectedTile && permitted(selectedTile) && (added(selectedTile) || concealed(selectedTile))) return selectedTile;
  for (const meld of melds) {
    if (permitted(meld[0]) && added(meld[0])) return meld[0];
  }
  return hand.find(tile => permitted(tile) && concealed(tile)) || null;
}

function handPreviewContextKey() {
  return JSON.stringify([gameState?.room_id || ROOM_ID, gameState?.round_number,
    gameState?.phase, gameState?.current_turn, myPlayerIdx,
    inClaimWindow ? claimPrompt?.key : null, getHandTiles(gameState?.players?.[myPlayerIdx])]);
}

function clearHandActionPreview() {
  handActionPreview = null;
  const handEl = document.getElementById('my-hand');
  handEl?.classList.remove('hand-action-preview');
  if (handEl?.dataset) delete handEl.dataset.previewAction;
  handEl?.querySelectorAll?.('.action-preview-tile').forEach(tile => tile.classList.remove('action-preview-tile'));
}

function showHandActionPreview(action, handTiles = null) {
  const handEl = document.getElementById('my-hand');
  const player = gameState?.players?.[myPlayerIdx];
  const hand = getHandTiles(player);
  let needed = null;
  if (!handEl || !player || autoPlayActive() || specialActionPending || discardPending) {
    clearHandActionPreview(); return false;
  }
  if (inClaimWindow && gameState?.phase === 'claiming' && claimPrompt && !claimPrompt.submitted
      && claimPrompt.actions.includes(action)
      && claimWindowKey(gameState.last_discard, gameState) === claimPrompt.key) {
    if (action === 'pung') needed = Array(2).fill(claimPrompt.tile);
    else if (action === 'kong') needed = Array(3).fill(claimPrompt.tile);
    else if (action === 'chow' && Array.isArray(handTiles)
        && getAllChows(claimPrompt.tile, hand).some(option => [...option].sort().join('|') === [...handTiles].sort().join('|'))) {
      needed = [...handTiles];
    }
  } else if (action === 'kong' && !inClaimWindow && gameState?.phase === 'discarding'
      && gameState.current_turn === myPlayerIdx && pendingActions.includes('kong')) {
    const tile = chooseSelfKongTile();
    if (tile) {
      const added = (player.melds || []).some(meld => meld.length === 3 && meld.every(member => member === tile));
      needed = Array(added ? 1 : 4).fill(tile);
    }
  }
  if (!needed) { clearHandActionPreview(); return false; }
  // Select physical DOM tiles, not every copy with the same face.
  const tiles = [...(handEl.querySelectorAll?.(':scope > .tile') || [])];
  const chosen = new Set();
  const remaining = [...hand];
  for (const tile of needed) {
    const handIndex = remaining.indexOf(tile);
    if (handIndex < 0) { clearHandActionPreview(); return false; }
    remaining.splice(handIndex, 1);
    const element = tiles.find(candidate => candidate.dataset.tile === tile && !chosen.has(candidate));
    if (!element) { clearHandActionPreview(); return false; }
    chosen.add(element);
  }
  handEl.classList.add('hand-action-preview');
  handEl.dataset.previewAction = action;
  tiles.forEach(tile => tile.classList.toggle('action-preview-tile', chosen.has(tile)));
  handActionPreview = { action, handTiles: Array.isArray(handTiles) ? [...handTiles] : null, key: handPreviewContextKey() };
  return true;
}

function refreshHandActionPreview() {
  if (!handActionPreview) return;
  const previous = handActionPreview;
  if (previous.key !== handPreviewContextKey()) clearHandActionPreview();
  else showHandActionPreview(previous.action, previous.handTiles);
}

function bindOwnKongPreview(button) {
  if (!button) return;
  button.addEventListener('pointerenter', event => {
    if (['mouse', 'pen'].includes(event.pointerType) && !button.disabled) showHandActionPreview('kong');
  });
  button.addEventListener('focus', () => { if (!button.disabled) showHandActionPreview('kong'); });
  button.addEventListener('pointerleave', clearHandActionPreview);
  button.addEventListener('blur', clearHandActionPreview);
}

function sendKong() {
  if (autoPlayActive()) return;
  if (inClaimWindow) {
    // Claiming a kong from another player's discard.
    // Server uses gs.last_discard when no tile is specified.
    if (!submitClaim('kong')) return;
    playKongEffect();
    getSpeech()?.speak('杠！', 'immediate');
    return;
  }

  if (specialActionPending || discardPending || !pendingActions.includes('kong')
      || gameState?.phase !== 'discarding' || gameState.current_turn !== myPlayerIdx
      || !ws || ws.readyState !== WebSocket.OPEN) return;

  // Preview and submission share selected-tile, added-kong, concealed-kong order.
  const tileToKong = chooseSelfKongTile();

  if (tileToKong) {
    specialActionPending = true;
    disableAllActionButtons();
    playKongEffect();
    getSpeech()?.speak('杠！', 'immediate');
    sendAction('kong', { tile: tileToKong });
    // Do NOT call hideClaimOverlay() here: we are not in a claim window.
    // pendingActions must stay intact until the server responds with
    // game_state + action_required.  Calling hideClaimOverlay() would clear
    // pendingActions and leave the player with no buttons if the server
    // rejects the kong (e.g. wrong tile).
  } else {
    setStatus('请选择要杠的牌。', 'error');
  }
}

function sendWin() {
  if (autoPlayActive()) return;
  if (inClaimWindow || claimPrompt) {
    if (!submitClaim('win')) return;
  } else {
    if (specialActionPending || discardPending || !pendingActions.includes('win')
        || !['discarding', 'winning'].includes(gameState?.phase) || gameState.current_turn !== myPlayerIdx
        || !ws || ws.readyState !== WebSocket.OPEN) return;
    specialActionPending = true;
    disableAllActionButtons();
    sendAction('win');
  }
  _myWinSent = true;
  getSpeech()?.speak('胡！', 'immediate');
  playWinEffect();
}

function sendSkip() {
  submitClaim('skip');
}

function sendStartGame() {
  sendAction('start_game');
}

/* ============================================================
   CLAIM WINDOW OVERLAY
   ============================================================ */
function claimWindowKey(tile, details = {}) {
  const state = gameState || {};
  const generation = details.claim_generation ?? state.claim_generation;
  const identity = generation ?? [state.last_discard_player, tile, state.claim_type,
    ...(state.discards || []).map(pile => pile.length)].join(':');
  return `${state.room_id || ROOM_ID}:${state.round_number || 0}:${identity}`;
}

function syncClaimPrompt(state) {
  const actions = state.available_actions || [];
  const hasChoice = actions.some(action => ['chow', 'pung', 'kong', 'win'].includes(action));
  const key = claimWindowKey(state.last_discard, state);
  if (state.phase === 'claiming' && state.last_discard_player !== myPlayerIdx && hasChoice) {
    showClaimOverlay(state.last_discard, actions, 30, state);
  } else {
    hideClaimOverlay({ forget: state.phase !== 'claiming' || claimPrompt?.key !== key });
  }
}

function showClaimOverlay(tileStr, actions, timeout, details = {}) {
  const overlay = document.getElementById('claim-overlay');
  if (!overlay || !tileStr) return false;
  if (!actions.some(action => ['win', 'kong', 'pung', 'chow'].includes(action))) {
    pendingActions = [];
    hideClaimOverlay({ forget: false });
    updateActionButtons([]);
    return false;
  }
  const key = claimWindowKey(tileStr, details);
  const isNew = !claimPrompt || claimPrompt.key !== key;
  if (!isNew && claimPrompt.submitted) {
    pendingActions = [];
    hideClaimOverlay({ forget: false });
    return false;
  }
  if (isNew) {
    hideClaimOverlay();
    const seconds = Number.isFinite(Number(timeout)) ? Math.max(0, Number(timeout)) : 30;
    claimPrompt = { key, tile: tileStr, deadline: Date.now() + seconds * 1000,
      submitted: false, choosingChow: false };
  }
  if (!isNew && details.type === 'claim_window' && Number.isFinite(Number(timeout))) {
    claimPrompt.deadline = Math.min(claimPrompt.deadline, Date.now() + Math.max(0, Number(timeout)) * 1000);
  }
  claimPrompt.actions = [...new Set(actions.filter(action => ['chow', 'pung', 'kong', 'win', 'skip'].includes(action)))];
  if (!claimPrompt.actions.includes('chow')) claimPrompt.choosingChow = false;
  claimPrompt.kind = details.claim_type || gameState?.claim_type || 'normal';
  overlay.dataset.claimType = claimPrompt.kind;
  pendingActions = [...claimPrompt.actions];
  inClaimWindow = true;
  document.body.classList.add('claim-active');

  const tileDisp = document.getElementById('claim-tile-display');
  const tileName = document.getElementById('claim-tile-name');
  if (tileDisp) {
    tileDisp.replaceChildren(makeTileEl(tileStr));
    tileDisp.setAttribute('aria-label', `响应牌 ${claimTileName(tileStr)}`);
  }
  if (tileName) { tileName.dataset.tile = tileStr; tileName.textContent = claimTileName(tileStr); }
  const context = document.getElementById('claim-context');
  if (context) {
    const source = ({ right: '下家', top: '对家', left: '上家' })[tablePosition(gameState.last_discard_player)] || '玩家';
    const action = claimPrompt.kind === 'supplement_egg' ? '补蛋' : claimPrompt.kind === 'rob_kong' ? '加杠' : '打出';
    context.textContent = `${source}${action} · ${claimTileName(tileStr)}`;
  }
  const actionsEl = document.getElementById('claim-actions-btns');
  if (actionsEl) {
    actionsEl.replaceChildren();
    const definitions = [
      ['win', '胡', sendWin], ['kong', '杠', sendKong], ['pung', '碰', sendPung],
      ['chow', '吃', sendChow], ['skip', '过', sendSkip],
    ];
    definitions.forEach(([action, label, handler]) => {
      if (!claimPrompt.actions.includes(action)) return;
      const button = makeClaimBtn(label, `claim-action claim-${action} table-action action-${action}`, () => {
        if (claimPrompt?.key === key && !claimPrompt.submitted) handler();
      });
      button.dataset.action = action;
      button.setAttribute('aria-label', action === 'skip' ? '过牌' : label);
      if (action === 'chow') {
        button.setAttribute('aria-controls', 'claim-options');
        button.setAttribute('aria-expanded', String(claimPrompt.choosingChow));
        const preview = () => {
          if (claimPrompt?.key !== key || claimPrompt.submitted) return;
          if (!claimPrompt.choosingChow) showChowOptions();
        };
        button.addEventListener('pointerenter', event => {
          if (event.pointerType === 'mouse' || event.pointerType === 'pen') preview();
        });
        button.addEventListener('focus', preview);
      }
      if (action === 'pung' || action === 'kong') {
        const preview = () => {
          if (claimPrompt?.key === key && !claimPrompt.submitted) showHandActionPreview(action);
        };
        button.addEventListener('pointerenter', event => {
          if (event.pointerType === 'mouse' || event.pointerType === 'pen') preview();
        });
        button.addEventListener('focus', preview);
        const clear = () => { if (claimPrompt?.key === key) clearHandActionPreview(); };
        button.addEventListener('pointerleave', clear);
        button.addEventListener('blur', clear);
      }
      actionsEl.append(button);
    });
  }
  if (claimPrompt.choosingChow) showChowOptions();
  else document.getElementById('claim-options')?.replaceChildren();
  _highlightClaimTile();
  overlay.classList.remove('hidden');
  _startClaimCountdown();
  return !claimPrompt?.submitted;
}

function claimTileName(tile) {
  const info = tileToDisplay(tile);
  return `${info.text || info.label || tile}${info.sub || ''}`;
}

function showChowOptions() {
  if (!claimPrompt || claimPrompt.submitted || !claimPrompt.actions.includes('chow')) return;
  const rail = document.getElementById('claim-options');
  if (!rail) return;
  const key = claimPrompt.key;
  claimPrompt.choosingChow = true;
  document.querySelector('#claim-actions-btns [data-action="chow"]')?.setAttribute('aria-expanded', 'true');
  rail.replaceChildren();
  rail.classList.add('claim-combinations');
  rail.classList.remove('hidden');
  const hand = getHandTiles(gameState?.players?.[myPlayerIdx]);
  getAllChows(claimPrompt.tile, hand).forEach(handTiles => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'claim-combination';
    const tiles = [...handTiles, claimPrompt.tile].sort((a, b) => Number(a.split('_')[1]) - Number(b.split('_')[1]));
    button.setAttribute('aria-label', `吃 ${tiles.map(claimTileName).join(' ')}`);
    tiles.forEach(tile => {
      const element = makeTileEl(tile);
      if (tile === claimPrompt.tile) element.classList.add('claim-called-tile');
      button.append(element);
    });
    button.addEventListener('click', () => {
      if (claimPrompt?.key === key && !claimPrompt.submitted) sendChow(handTiles);
    });
    const preview = () => {
      if (claimPrompt?.key === key && !claimPrompt.submitted) showHandActionPreview('chow', handTiles);
    };
    button.addEventListener('pointerenter', event => {
      if (event.pointerType === 'mouse' || event.pointerType === 'pen') preview();
    });
    button.addEventListener('focus', preview);
    const clear = () => { if (claimPrompt?.key === key) clearHandActionPreview(); };
    button.addEventListener('pointerleave', clear);
    button.addEventListener('blur', clear);
    rail.append(button);
  });
  const back = makeClaimBtn('返回', 'claim-back', () => {
    if (claimPrompt?.key !== key) return;
    clearHandActionPreview();
    claimPrompt.choosingChow = false;
    document.querySelector('#claim-actions-btns [data-action="chow"]')?.setAttribute('aria-expanded', 'false');
    rail.replaceChildren();
    rail.classList.add('hidden');
  });
  rail.append(back);
}

function submitClaim(action, data = {}) {
  if (autoPlayActive() || !claimPrompt || claimPrompt.submitted || !inClaimWindow
      || !claimPrompt.actions.includes(action) || gameState?.phase !== 'claiming'
      || claimWindowKey(gameState.last_discard, gameState) !== claimPrompt.key
      || !ws || ws.readyState !== WebSocket.OPEN) return false;
  claimPrompt.submitted = true;
  _myClaimSent = action === 'skip' ? null : action;
  sendAction(action, data);
  pendingActions = [];
  hideClaimOverlay({ forget: false });
  disableAllActionButtons();
  return true;
}

function _highlightClaimTile() {
  (document.querySelectorAll?.('.claim-target') || []).forEach(tile => tile.classList.remove('claim-target'));
  const pointer = document.getElementById('claim-pointer');
  pointer?.classList.add('hidden');
  if (!claimPrompt || claimPrompt.kind !== 'normal' || claimPrompt.submitted) return;
  const idx = gameState?.last_discard_player;
  const pile = document.getElementById(`discard-pile-${idx}`);
  const tiles = pile?.querySelectorAll(':scope > .tile');
  const latest = tiles?.[tiles.length - 1];
  if (latest?.dataset.tile !== claimPrompt.tile) return;
  latest.classList.add('claim-target');
  if (pointer && latest.getBoundingClientRect) {
    const rect = latest.getBoundingClientRect();
    pointer.style.left = `${rect.left + rect.width / 2}px`;
    pointer.style.top = `${Math.max(8, rect.top - 14)}px`;
    pointer.classList.remove('hidden');
  }
}

window.addEventListener?.('resize', () => {
  if (inClaimWindow) _highlightClaimTile();
});
document.addEventListener('scroll', () => {
  if (inClaimWindow) _highlightClaimTile();
}, true);

function makeClaimBtn(text, cls, handler) {
  const btn = document.createElement('button');
  btn.className = `btn ${cls}`;
  btn.textContent = text;
  btn.style.touchAction = 'manipulation'; // 消除 iOS 300ms 点击延迟
  btn.addEventListener('click', handler);
  return btn;
}

function _startClaimCountdown() {
  _clearClaimCountdown();
  if (!claimPrompt || claimPrompt.submitted) return;
  const key = claimPrompt.key;
  const tick = () => {
    if (!claimPrompt || claimPrompt.key !== key || claimPrompt.submitted) {
      _clearClaimCountdown();
      return;
    }
    const seconds = Math.max(0, Math.ceil((claimPrompt.deadline - Date.now()) / 1000));
    _updateClaimCountdownDisplay(seconds);
    if (seconds === 0) {
      _clearClaimCountdown();
      sendSkip();
    }
  };
  tick();
  if (!claimPrompt.submitted) claimCountdownTimer = setInterval(tick, 250);
}

function _clearClaimCountdown() {
  if (claimCountdownTimer !== null) {
    clearInterval(claimCountdownTimer);
    claimCountdownTimer = null;
  }
}

function _updateClaimCountdownDisplay(seconds) {
  const el = document.getElementById('claim-countdown');
  if (el) el.textContent = seconds;
  const bar = document.getElementById('claim-countdown-bar');
  if (bar) bar.classList.toggle('urgent', seconds <= 10);
}

function hideClaimOverlay({ forget = true } = {}) {
  document.getElementById('claim-overlay')?.classList.add('hidden');
  const options = document.getElementById('claim-options');
  options?.replaceChildren();
  options?.classList.add('hidden');
  document.body.classList.remove('claim-active');
  document.getElementById('claim-pointer')?.classList.add('hidden');
  (document.querySelectorAll?.('.claim-target') || []).forEach(tile => tile.classList.remove('claim-target'));
  _clearClaimCountdown();
  inClaimWindow = false;
  if (forget) claimPrompt = null;
}

/* ============================================================
   GAME OVER MODAL
   ============================================================ */
function showGameOverModal(winnerName, scores, cumulativeScores, roundNumber, hanBreakdown, hanTotal, canRestart = true, chipChanges = {}, dealerId = null, winType = null) {
  const modal     = document.getElementById('game-over-modal');
  const winnerEl  = document.getElementById('winner-name');
  const scoresEl  = document.getElementById('scores-body');
  const roundEl   = document.getElementById('round-number-label');
  const hanSect   = document.getElementById('han-breakdown-section');
  const hanBody   = document.getElementById('han-body');
  const hanTotalEl = document.getElementById('han-total');

  if (!modal) return;

  winnerEl.textContent = winnerName;

  // Show win type label beneath the winner name.
  const winTypeEl = document.getElementById('win-type-label');
  if (winTypeEl) {
    if (winType) {
      const winTypeMap = { '自摸': '自摸', '点炮': '点炮', '嶺上開花': '杠上开花' };
      winTypeEl.textContent = winTypeMap[winType] || winType;
      winTypeEl.style.display = '';
    } else {
      winTypeEl.textContent = '流局 Draw';
      winTypeEl.style.display = '';
    }
  }

  if (roundEl && roundNumber) {
    roundEl.textContent = `第 ${roundNumber} 局`;
  }

  // ── Fan (Han) breakdown table ──────────────────────────────
  if (hanSect && hanBody && hanBreakdown && hanBreakdown.length > 0) {
    hanBody.innerHTML = '';
    hanBreakdown.forEach(item => {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${escapeHtml(item.name_cn)} <span style="color:var(--text-muted);font-size:0.8em">${escapeHtml(item.name_en)}</span></td><td>×${Number(item.multiplier ?? item.fan)}</td>`;
      hanBody.appendChild(tr);
    });
    if (hanTotalEl) hanTotalEl.textContent = `×${hanTotal}`;
    hanSect.classList.remove('hidden');
  } else if (hanSect) {
    hanSect.classList.add('hidden');
  }

  // ── Chip scores table ──────────────────────────────────────
  scoresEl.innerHTML = '';
  const allPids = Object.keys(cumulativeScores || scores);
  allPids.sort((a, b) => ((cumulativeScores || {})[b] ?? 0) - ((cumulativeScores || {})[a] ?? 0));
  allPids.forEach(pid => {
    const delta = chipChanges[pid] ?? 0;
    const deltaStr = delta > 0 ? `+${delta}` : `${delta}`;
    const deltaClass = delta > 0 ? 'chip-gain' : delta < 0 ? 'chip-loss' : 'chip-zero';
    const chips = (cumulativeScores || {})[pid] ?? '–';
    const dealerBadge = pid === dealerId ? ' <span class="dealer-badge">庄</span>' : '';
    const tr = document.createElement('tr');
    if (pid === winnerName) tr.classList.add('winner-row');
    tr.innerHTML = `<td>${escapeHtml(pid)}${dealerBadge}</td><td class="${deltaClass}">${deltaStr}</td><td>${chips}</td>`;
    scoresEl.appendChild(tr);
  });

  // Control "Play Again" button based on dealer authority.
  // Only the dealer (庄家) may restart; others see a disabled hint.
  const playAgainBtn = document.getElementById('btn-play-again');
  if (playAgainBtn) {
    if (canRestart) {
      playAgainBtn.disabled = false;
      playAgainBtn.title = '';
      playAgainBtn.textContent = 'Play Again 再来一局';
    } else {
      playAgainBtn.disabled = true;
      playAgainBtn.title = '只有庄家可以重开 / Only the dealer can restart';
      playAgainBtn.textContent = '等待庄家重开…';
    }
  }

  modal.classList.remove('hidden');
}

/* ============================================================
   STATUS BAR
   ============================================================ */
function setStatus(msg, type) {
  const bar = document.getElementById('status-bar');
  if (!bar) return;

  // Guard: skip DOM writes when content and type are identical.
  const newClass = type ? `status-bar ${type}` : 'status-bar';
  if (bar.textContent === msg && bar.className === newClass) return;

  bar.textContent = msg;
  bar.className   = 'status-bar';
  if (type) bar.classList.add(type);

  clearTimeout(statusDismissTimer);
  if (type === 'error') {
    statusDismissTimer = setTimeout(() => {
      if (bar.classList.contains('error')) {
        bar.textContent = '';
        bar.className   = 'status-bar';
      }
    }, 5000);
  }
}

function setConnStatus(state) {
  globalThis.PlayerControls?.setConnected(state === 'connected');
  if (state !== 'connected') globalThis.HandRequirements?.disconnected();
  const dot  = document.getElementById('conn-dot');
  const text = document.getElementById('conn-text');
  if (!dot || !text) return;

  dot.className = 'conn-indicator ' + state;
  text.textContent = state === 'connected'    ? '已连接'
                   : state === 'connecting'   ? '连接中'
                   : '连接断开';
}

/* ============================================================
   HELPERS
   ============================================================ */
function displayPlayerName(player) {
  if (!player) return '等待入座';
  if (typeof player.display_name === 'string' && player.display_name.trim()) return player.display_name;
  if (player.is_ai || player.id?.startsWith('ai_player_')) {
    const bot = player.id?.match(/^ai_player_(\d+)$/);
    return '电脑 ' + (bot ? Number(bot[1]) + 1 : (player.index ?? 0) + 1);
  }
  if (player.id === PLAYER_ID) return '我';
  return player.id?.startsWith('p_') ? '牌友 ' + player.id.slice(-4) : player.id;
}

function getPlayerName(idx) {
  if (gameState && gameState.players && gameState.players[idx]) {
    return displayPlayerName(gameState.players[idx]);
  }
  return `Player ${idx + 1}`;
}

function escapeHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ============================================================
   BOOT
   ============================================================ */
document.addEventListener('DOMContentLoaded', () => {
  globalThis.PlayerControls?.init({send: patch => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    sendAction('set_player_controls', patch); return true;
  }});
  globalThis.RiverInspect?.init({makeTile:tile=>makeTileEl(tile),tileName:claimTileName});
  globalThis.ListeningTiles?.init({makeTile:tile=>makeTileEl(tile),tileName:claimTileName});
  globalThis.HandRequirements?.init();
  // Show room/player info in topbar
  const roomInfoEl = document.getElementById('room-info');
  if (roomInfoEl) {
    roomInfoEl.textContent = `好友房 · ${ROOM_ID.slice(0, 6).toUpperCase()}`;
  }

  // Speech toggle button
  const btnSpeech  = document.getElementById('btn-speech');
  const speechIcon = document.getElementById('speech-icon');
  const sp = getSpeech();
  if (btnSpeech) {
    // Sync icon with persisted state
    if (sp && !sp.isEnabled()) {
      speechIcon && (speechIcon.textContent = '🔇');
      btnSpeech.classList.add('muted');
    }
    btnSpeech.addEventListener('click', () => {
      const engine = getSpeech();
      if (!engine) return;
      if (engine.isEnabled()) {
        engine.disable();
        speechIcon && (speechIcon.textContent = '🔇');
        btnSpeech.classList.add('muted');
      } else {
        engine.enable();
        speechIcon && (speechIcon.textContent = '🔊');
        btnSpeech.classList.remove('muted');
      }
    });
  }

  // Wire up action buttons
  document.getElementById('btn-discard')?.addEventListener('click', sendDiscard);
  document.getElementById('btn-pung')   ?.addEventListener('click', sendPung);
  document.getElementById('btn-chow')   ?.addEventListener('click', sendChow);
  document.getElementById('btn-kong')   ?.addEventListener('click', sendKong);
  bindOwnKongPreview(document.getElementById('btn-kong'));
  document.getElementById('btn-win')    ?.addEventListener('click', sendWin);
  document.getElementById('btn-skip')   ?.addEventListener('click', sendSkip);
  document.getElementById('btn-start')  ?.addEventListener('click', sendStartGame);
  document.getElementById('btn-ready')?.addEventListener('click', sendReady);
  document.getElementById('btn-draw')?.addEventListener('click', sendDraw);
  document.getElementById('btn-lay-egg')?.addEventListener('click', openEggPicker);
  document.getElementById('btn-finish-eggs')?.addEventListener('click', () => sendSpecialAction('finish_eggs'));
  document.getElementById('btn-supplement-egg')?.addEventListener('click', showSupplementChoices);

  // Game-over modal buttons
  document.getElementById('btn-play-again')?.addEventListener('click', () => {
    sendAction('restart_game', { round_number: gameState?.round_number });
  });
  document.getElementById('btn-view-results')?.addEventListener('click', () => {
    window.location.href = `results.html?room=${encodeURIComponent(ROOM_ID)}`;
  });
  document.getElementById('btn-back-lobby')?.addEventListener('click', () => {
    window.location.href = 'index.html';
  });
  document.getElementById('btn-close-modal')?.addEventListener('click', () => {
    document.getElementById('game-over-modal')?.classList.add('hidden');
    // Tiles are already revealed (set by handleGameState when phase=ended).
    // Force a re-render so any pending tilesKey cache gets flushed.
    if (gameState && gameState.phase === 'ended') {
      renderBoard(gameState);
    }
  });

  // Start hidden state
  ['btn-pung','btn-chow','btn-kong','btn-win','btn-skip'].forEach(id => {
    setButtonVisible(id, false);
    setButtonEnabled(id, false);
  });
  setButtonEnabled('btn-discard', false);

  // Connect WebSocket
  connect();

  // 手机端：手牌区左右滑动时阻止页面上下滚动穿透
  const myHandEl = document.getElementById('my-hand');
  if (myHandEl) {
    let touchStartX = 0;
    let touchStartY = 0;
    myHandEl.addEventListener('touchstart', (e) => {
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
    }, { passive: true });
    myHandEl.addEventListener('touchmove', (e) => {
      const dx = Math.abs(e.touches[0].clientX - touchStartX);
      const dy = Math.abs(e.touches[0].clientY - touchStartY);
      // 以横向滑动为主时阻止页面纵向滚动
      if (dx > dy) {
        e.preventDefault();
      }
    }, { passive: false }); // passive:false 才能 preventDefault
  }
});

/* ============================================================
   DEALING ANIMATION + SOUND EFFECTS
   ============================================================ */

/**
 * Shuffling sound: filtered white-noise burst (~450ms) — simulates tiles
 * being mixed on a table.
 */
function _playShuffleSound() {
  const ctx = _getAC();
  if (!ctx) return;
  try {
    const sr  = ctx.sampleRate;
    const len = Math.floor(sr * 0.45);
    const buf = ctx.createBuffer(1, len, sr);
    const d   = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      // Envelope: fast attack (10%), long decay; slight random amplitude flutter
      const t   = i / len;
      const env = t < 0.10 ? t / 0.10 : Math.pow(1 - (t - 0.10) / 0.90, 1.8);
      d[i] = (Math.random() * 2 - 1) * env * (0.6 + Math.random() * 0.4);
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    // Band-pass centred ~900 Hz to get the papery tile-shuffle timbre
    const bp  = ctx.createBiquadFilter();
    bp.type   = 'bandpass';
    bp.frequency.value = 900;
    bp.Q.value         = 1.2;
    const hp  = ctx.createBiquadFilter();
    hp.type   = 'highpass';
    hp.frequency.value = 300;
    const g   = ctx.createGain();
    g.gain.value = 0.45;
    src.connect(bp); bp.connect(hp); hp.connect(g); g.connect(ctx.destination);
    src.start();
  } catch (_) {}
}

/**
 * Single tile-place sound: short woody click/clack.
 * Noise transient + decaying sine for the resonant body.
 */
function _playTileClackSound() {
  const ctx = _getAC();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    // Noise transient (the sharp "clack" attack)
    const nLen = Math.floor(ctx.sampleRate * 0.04);
    const nBuf = ctx.createBuffer(1, nLen, ctx.sampleRate);
    const nd   = nBuf.getChannelData(0);
    for (let i = 0; i < nLen; i++) {
      nd[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / nLen, 4);
    }
    const noise = ctx.createBufferSource();
    noise.buffer = nBuf;
    // Tonal body: tile resonance (600–850 Hz, decays in ~100ms)
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(680 + Math.random() * 170, now);
    osc.frequency.exponentialRampToValueAtTime(280, now + 0.09);
    const oscG = ctx.createGain();
    oscG.gain.setValueAtTime(0.18, now);
    oscG.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    const noiseG = ctx.createGain();
    noiseG.gain.value = 0.3;
    const master = ctx.createGain();
    master.gain.value = 0.75;
    osc.connect(oscG);   oscG.connect(master);
    noise.connect(noiseG); noiseG.connect(master);
    master.connect(ctx.destination);
    noise.start(now);
    osc.start(now); osc.stop(now + 0.13);
  } catch (_) {}
}

/**
 * Main dealing animation.  Called once per new hand, after renderBoard()
 * has painted the fresh tiles.
 *
 * Timeline:
 *   t =   0 ms  shuffle sound + TTS "发牌" + center shimmer
 *   t = 280 ms  tiles begin appearing: my hand from below, opponents
 *               from their respective directions.  Each tile is staggered
 *               by STAGGER ms with an audible clack.
 */
function _triggerDealAnimation() {
  const DELAY   = 280;  // ms before first tile appears
  const STAGGER = 68;   // ms between consecutive tiles

  // ── sounds & TTS ──────────────────────────────────────────────────────
  _playShuffleSound();
  getSpeech()?.speak('发牌', 'immediate');

  // Shimmer the center table
  const centerEl = document.querySelector('.center-table');
  if (centerEl) {
    centerEl.classList.remove('dealing-shimmer'); // reset if already set
    void centerEl.offsetWidth;                    // force reflow to restart
    centerEl.classList.add('dealing-shimmer');
    centerEl.addEventListener('animationend',
      () => centerEl.classList.remove('dealing-shimmer'), { once: true });
  }

  // ── helper: stamp one tile with animation + clack sound ───────────────
  function animTile(tile, cssClass, delayMs) {
    tile.style.animationDelay = `${delayMs}ms`;
    tile.classList.add(cssClass);
    setTimeout(_playTileClackSound, delayMs);
    tile.addEventListener('animationend', () => {
      tile.classList.remove(cssClass);
      tile.style.animationDelay = '';
    }, { once: true });
  }

  // ── my hand (slide up from below, face-up) ────────────────────────────
  const myHand = document.getElementById('my-hand');
  if (myHand) {
    [...myHand.querySelectorAll('.tile')].forEach((tile, i) =>
      animTile(tile, 'deal-in-bottom', DELAY + i * STAGGER));
  }

  // ── opponent hands (face-down tiles, from their direction) ────────────
  const oppConfig = [
    { id: 'top-hand',   cls: 'deal-in-top'   },
    { id: 'left-hand',  cls: 'deal-in-left'  },
    { id: 'right-hand', cls: 'deal-in-right' },
  ];
  oppConfig.forEach(({ id, cls }) => {
    const el = document.getElementById(id);
    if (!el) return;
    [...el.querySelectorAll('.tile-back')].forEach((tile, i) =>
      animTile(tile, cls, DELAY + 40 + i * (STAGGER - 18)));
  });
}

// Allow unit testing in Node/Vitest
if (typeof globalThis !== 'undefined' && typeof window === 'undefined') {
  const _resetSharedAC = () => { _sharedAudioCtx = null; };
  globalThis._mahjongTestExports = { getHandTiles, getHandCount, tileToDisplay, formatPhase, autoSelectChow, getAllChows, escapeHtml, TILE_MAP, sortHandTiles, TILE_SVG_MAP, makeTileEl, makeClaimBtn, selectTile, showGameOverModal, playDiscardEffect, playDrawEffect, _resetSharedAC };
}

/* Changchun-specific actions always use the latest server-authorized options. */
const EGG_NAMES = { wind: '风蛋', dragon: '元蛋', one: '幺蛋', nine: '九蛋', wild: '癞子蛋' };

function appendEggs(container, eggs, small = false) {
  for (const egg of eggs) {
    const group = document.createElement('span');
    group.className = 'meld-group egg-meld';
    const label = document.createElement('span');
    label.className = 'egg-label';
    label.textContent = EGG_NAMES[egg.kind] || '蛋';
    group.appendChild(label);
    for (const tile of egg.tiles || []) {
      const element = makeTileEl(tile);
      if (small) {
        element.style.width = '16px';
        element.style.height = '22px';
      }
      group.appendChild(element);
    }
    container.appendChild(group);
  }
}

function eggStateKey(state = gameState) {
  if (!state || state.self_controls?.auto_play || state.current_turn !== myPlayerIdx || !pendingActions.includes('lay_egg')) return null;
  const hand = getHandTiles(state.players?.[myPlayerIdx]);
  return JSON.stringify([state.round_number, state.phase, state.current_turn, hand, state.egg_options]);
}

function syncChangchunState(state) {
  if (!state) return;
  const key = eggStateKey(state);
  if (activeEggKey !== null && activeEggKey !== key) {
    globalThis.EggPicker?.close();
    activeEggKey = null;
  }
  if (!key) eggPromptKey = null;
  if (key && key !== eggPromptKey && !specialActionPending) {
    eggPromptKey = key;
    // Complete the initial egg-group selection before offering supplements.
    openEggPicker();
  }
  const ready = state.players?.[myPlayerIdx]?.declared_ready;
  const hand = document.getElementById('my-hand');
  const readyTarget = ready ? readyDrawnElement(state) : null;
  hand?.querySelectorAll('.tile').forEach(tile => {
    const locked = state.phase === 'winning'
      || (!!ready && tile !== readyTarget && state.phase !== 'ended');
    tile.classList.toggle('ready-locked', locked);
    tile.classList.remove('ready-discard');
    tile.setAttribute('aria-disabled', String(locked));
  });
  const finish = document.getElementById('btn-finish-eggs');
  if (finish) finish.textContent = '完成下蛋';
  const notice = document.getElementById('changchun-notice');
  if (notice) {
    if (state.phase === 'ended') notice.textContent = '';
    else if (state.phase === 'winning') notice.textContent = state.current_turn === myPlayerIdx
      ? `${state.pending_bao_win?.win_type || '胡牌'} · 点击胡牌确认`
      : `等待${getPlayerName(state.current_turn)}确认胡牌`;
    else if (state.final_round) notice.textContent = '最后一轮，只摸牌检查自摸';
    else if (ready) notice.textContent = '已报听，手牌锁定，可胡牌或杠牌';
    else if (canChooseBeforeDraw('ready')) notice.textContent = '摸牌前选择：报听、打宝判断通宝，或先摸牌';
    else notice.textContent = '';
  }
}

function sendSpecialAction(action, payload = {}) {
  if (autoPlayActive() || discardPending || specialActionPending || !pendingActions.includes(action)) return false;
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    setStatus('连接已断开，请等待重连。', 'error');
    return false;
  }
  specialActionPending = true;
  disableAllActionButtons();
  sendAction(action, payload);
  return true;
}

function canChooseBeforeDraw(action, actions = new Set(pendingActions)) {
  return gameState?.phase === 'drawing'
    && gameState.current_turn === myPlayerIdx
    && !inClaimWindow
    && actions.has(action)
    && (action !== 'ready' || !gameState.players?.[myPlayerIdx]?.declared_ready);
}

function sendReady() {
  if (!canChooseBeforeDraw('ready')) return;
  sendSpecialAction('ready');
}

function sendDraw() {
  if (!canChooseBeforeDraw('draw')) return;
  sendSpecialAction('draw');
}

function openEggPicker() {
  const key = eggStateKey();
  if (!key || !globalThis.EggPicker || specialActionPending) return;
  const hand = sortHandTiles(getHandTiles(gameState.players[myPlayerIdx]));
  const beforeDraw = gameState.phase === 'drawing';
  activeEggKey = key;
  const opened = globalThis.EggPicker.open(hand, makeTileEl, choice => {
    activeEggKey = null;
    if (eggStateKey() !== key) return;
    const valid = (gameState.egg_options || []).some(option =>
      globalThis.EggPicker.optionKey(option) === globalThis.EggPicker.optionKey(choice));
    if (valid) sendSpecialAction('lay_egg', { kind: choice.kind, tiles: choice.tiles });
  }, {
    options: gameState.egg_options || [],
    beforeDraw,
    cancel: () => {
      activeEggKey = null;
      if (eggStateKey() === key) sendSpecialAction('finish_eggs');
    },
  });
  if (!opened) activeEggKey = null;
}

function showSupplementChoices() {
  const canChoose = () => gameState?.phase === 'discarding'
    && gameState.current_turn === myPlayerIdx && !inClaimWindow
    && !pendingActions.includes('lay_egg')
    && pendingActions.includes('supplement_egg') && !specialActionPending && !discardPending;
  if (!canChoose()) return;
  const container = document.getElementById('egg-supplement-choices');
  if (!container) return;
  container.replaceChildren();
  const revision = stateRevision;
  for (const option of gameState.supplement_options || []) {
    const { egg_index: eggIndex, tile } = option;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-secondary supplement-choice';
    const eggs = gameState.players[myPlayerIdx].eggs || [];
    const egg = eggs[eggIndex];
    const sameKindCount = eggs.filter(candidate => candidate.kind === egg?.kind).length;
    const eggName = (EGG_NAMES[egg?.kind] || '蛋') + (sameKindCount > 1 ? ` ${eggIndex + 1}` : '');
    const tileInfo = tileToDisplay(tile);
    button.setAttribute('aria-label', `用${tileInfo.text}${tileInfo.sub || ''}补入${eggName}`);
    button.append(makeTileEl(tile));
    const text = document.createElement('span');
    text.textContent = `补入${eggName}`;
    button.append(text);
    button.onclick = () => {
      if (revision !== stateRevision || !canChoose()) return;
      const stillAllowed = (gameState.supplement_options || []).some(candidate =>
        candidate.egg_index === eggIndex && candidate.tile === tile);
      if (stillAllowed && sendSpecialAction('supplement_egg', { egg_index: eggIndex, tile })) container.replaceChildren();
    };
    container.append(button);
  }
  container.querySelector('button')?.focus();
}
