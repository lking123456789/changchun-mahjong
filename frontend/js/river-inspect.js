/* Read-only discard/wait previews; remaining upper bounds come from the server. */
(function () {
  let state = null, viewerId = '', hand, readyButton, tooltip, options = {}, active = null;
  let touchFocusUntil = 0, listeningRoot = null;
  const validTile = tile => typeof tile === 'string' && (/^(BAMBOO|CIRCLES|CHARACTERS)_[1-9]$/.test(tile)
    || ['EAST','SOUTH','WEST','NORTH','RED','GREEN','WHITE'].includes(tile));
  const knownTiles = selector => [...document.querySelectorAll(selector)]
    .filter(tile => !tile.classList.contains('tile-back') && validTile(tile.dataset.tile));
  const riverTiles = () => knownTiles('.discard-pile > .tile[data-tile]');
  const meldTiles = () => knownTiles('#my-melds .tile[data-tile],#top-melds .tile[data-tile],#left-melds .tile[data-tile],#right-melds .tile[data-tile],.lotus-egg-zone .tile[data-tile]');
  const tableTiles = () => [...new Set([...riverTiles(),...meldTiles()])];
  const viewerIndex = () => state?.players?.findIndex(player => player.id === viewerId) ?? -1;
  const contextKey = () => {
    const index=viewerIndex(), player=state?.players?.[index];
    return JSON.stringify([state?.room_id,state?.round_number,state?.phase,state?.current_turn,state?.claim_generation,
      index,player?.hand?.tiles,player?.declared_ready,state?.last_drawn_tile,state?.self_controls?.auto_play]);
  };
  const validWaits = value => Array.isArray(value) ? [...new Set(value.filter(validTile))] : [];

  function clear() {
    tableTiles().forEach(tile => tile.classList.remove('river-inspect-match'));
    document.body.classList.remove('river-inspecting');
    if (active?.source) {
      const ids = (active.source.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== 'river-inspect-tip');
      if (ids.length) active.source.setAttribute('aria-describedby', ids.join(' '));
      else active.source.removeAttribute('aria-describedby');
    }
    active = null;
    if (tooltip) { tooltip.hidden = true; tooltip.replaceChildren(); }
  }

  function canInspectReady() {
    const index = viewerIndex();
    return index >= 0 && state.phase === 'drawing' && state.current_turn === index
      && !state.self_controls?.auto_play && state.available_actions?.includes('ready')
      && !readyButton?.disabled && !readyButton?.classList.contains('hidden');
  }

  function canInspectListening(source) {
    const mine = state?.players?.[viewerIndex()];
    return mine?.declared_ready && listeningRoot?.contains(source)
      && validWaits(state.listening_waits).includes(source.dataset.tile);
  }

  function discardWaits(face) {
    const index=viewerIndex(), player=state?.players?.[index];
    if (index < 0 || state.phase !== 'discarding' || state.current_turn !== index
        || state.final_round || state.self_controls?.auto_play || !state.available_actions?.includes('discard')
        || !player.hand?.tiles?.includes(face)
        || (player.declared_ready && face !== state.last_drawn_tile)) return [];
    return validWaits(state.discard_waits?.[face]);
  }

  function position() {
    if (!active || !tooltip) return;
    const anchor = active.source.getBoundingClientRect();
    const box = tooltip.getBoundingClientRect();
    const top = Math.max(8, anchor.top - box.height - 8);
    const clampLeft = value => Math.max(8, Math.min(innerWidth - box.width - 8, value));
    const candidates = [...new Set([anchor.left + anchor.width / 2 - box.width / 2, anchor.left,
      anchor.left + anchor.width - box.width].map(clampLeft))];
    const avoid = [...document.querySelectorAll('#player-controls,#area-bottom .self-avatar,#listening-tiles')]
      .filter(node => !node.hidden).map(node => node.getBoundingClientRect());
    const overlap = left => avoid.reduce((sum, rect) => sum
      + Math.max(0, Math.min(left + box.width, rect.left + rect.width) - Math.max(left, rect.left))
      * Math.max(0, Math.min(top + box.height, rect.top + rect.height) - Math.max(top, rect.top)), 0);
    const left = candidates.reduce((best, value) => overlap(value) < overlap(best) ? value : best);
    tooltip.style.left = `${left}px`; tooltip.style.top = `${top}px`;
  }

  function paint() {
    if (!active) return;
    const afterDiscard=active.kind==='hand' ? discardWaits(active.source.dataset.tile) : [];
    const faces = active.kind === 'ready' ? validWaits(state.ready_waits)
      : afterDiscard.length ? afterDiscard : [active.source.dataset.tile];
    if (!faces.length) { clear(); return; }
    const rivers = riverTiles(), melds = meldTiles(), tiles = [...new Set([...rivers,...melds])];
    tiles.forEach(tile => tile.classList.toggle('river-inspect-match', faces.includes(tile.dataset.tile)));
    tooltip.replaceChildren();
    const heading = document.createElement('span'); heading.className = 'river-inspect-heading';
    heading.textContent = active.kind === 'ready' ? '可胡牌 · 最多剩余'
      : active.kind === 'listening' ? '所听牌 · 最多剩余'
      : afterDiscard.length ? '打出后可胡 · 最多剩余' : '牌山可能剩余';
    const items = document.createElement('div'); items.className = 'river-inspect-items';
    for (const face of faces) {
      const supplied = state.possible_remaining_counts?.[face];
      const remaining = Number.isInteger(supplied) && supplied >= 0 && supplied <= 4 ? supplied : null;
      const riverCount = rivers.filter(tile => tile.dataset.tile === face).length;
      const meldCount = melds.filter(tile => tile.dataset.tile === face).length;
      const item = document.createElement('span'); item.className = 'river-inspect-count'; item.dataset.tile = face;
      item.classList.toggle('river-inspect-exhausted', remaining === 0);
      const amount = remaining === null ? '余量未知' : `最多 ${remaining} 张`;
      item.title = `弃牌 ${riverCount} 张，吃碰杠和蛋 ${meldCount} 张。已扣本人手牌及已知公开牌，未扣他人未公开的牌；数量为牌山可能余量上限。`;
      item.setAttribute('aria-label', `${options.tileName?.(face) || face}，${amount}；${item.title}`);
      if (options.makeTile) item.append(options.makeTile(face));
      else { const label = document.createElement('span'); label.textContent = options.tileName?.(face) || face; item.append(label); }
      const label = document.createElement('span'); label.textContent = amount;
      item.append(label); items.append(item);
    }
    tooltip.append(heading, items); tooltip.hidden = false;
    document.body.classList.add('river-inspecting'); position();
  }

  function show(kind, source) {
    if (!state || !source?.isConnected || !state.players?.some(player => player.id === viewerId)) return;
    if (kind === 'ready' && !canInspectReady()) { clear(); return; }
    if (kind === 'listening' && !canInspectListening(source)) { clear(); return; }
    if (kind === 'hand' && (!hand.contains(source) || !validTile(source.dataset.tile))) return;
    clear(); active = {kind, source, context:contextKey(), face:source.dataset.tile};
    const ids = (source.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
    source.setAttribute('aria-describedby', [...new Set([...ids, 'river-inspect-tip'])].join(' '));
    paint();
  }

  function ownTile(target) {
    const tile = target?.closest?.('.tile[data-tile]');
    return tile && hand?.contains(tile) && tile.parentElement === hand ? tile : null;
  }

  function update(nextState, playerId) {
    state = nextState; viewerId = playerId;
    // Focusing a tile inspects it only; Enter/Space are not wired to discard.
    hand?.querySelectorAll(':scope > .tile[data-tile]').forEach(tile => tile.setAttribute('tabindex', '0'));
    if (!active) return;
    if (active.context !== contextKey() || !active.source.isConnected
        || (active.kind === 'hand' && (!hand.contains(active.source) || active.face !== active.source.dataset.tile))
        || (active.kind === 'ready' && !canInspectReady())
        || (active.kind === 'listening' && !canInspectListening(active.source))) { clear(); return; }
    paint();
  }

  function init(settings = {}) {
    if (tooltip) return;
    options = settings;
    hand = document.getElementById('my-hand'); readyButton = document.getElementById('btn-ready');
    if (!hand || !readyButton) return;
    tooltip = document.createElement('aside'); tooltip.id = 'river-inspect-tip'; tooltip.hidden = true;
    tooltip.setAttribute('role', 'tooltip'); document.body.append(tooltip);
    const touch = event => { if (event.pointerType === 'touch') { touchFocusUntil = Date.now() + 800; clear(); return true; } return false; };
    hand.addEventListener('pointerdown', touch);
    const treasure=document.getElementById('treasure-panel');
    const treasureTile=target=>{
      const tile=target?.closest?.('.tile[data-tile]');
      return tile&&treasure?.contains(tile)&&!tile.classList.contains('tile-back')&&validTile(tile.dataset.tile)?tile:null;
    };
    treasure?.addEventListener('pointerover',event=>{
      if(!['mouse','pen'].includes(event.pointerType)||event.buttons)return;
      const tile=treasureTile(event.target);if(tile)show('treasure',tile);
    });
    treasure?.addEventListener('pointerout',event=>{
      if(active?.kind==='treasure'&&active.source.contains(event.target)&&!active.source.contains(event.relatedTarget))clear();
    });
    treasure?.addEventListener('focusin',event=>{const tile=treasureTile(event.target);if(tile)show('treasure',tile);});
    treasure?.addEventListener('focusout',()=>{if(active?.kind==='treasure')clear();});
    hand.addEventListener('pointerover', event => {
      if (touch(event) || !['mouse','pen'].includes(event.pointerType) || event.buttons) return;
      const tile = ownTile(event.target); if (tile && !tile.contains(event.relatedTarget)) show('hand', tile);
    });
    hand.addEventListener('pointerout', event => {
      if (active?.kind === 'hand' && active.source.contains(event.target) && !active.source.contains(event.relatedTarget)) clear();
    });
    hand.addEventListener('focusin', event => {
      if (Date.now() < touchFocusUntil) return;
      const tile = ownTile(event.target); if (tile) show('hand',tile);
    });
    hand.addEventListener('focusout', event => {
      if (active?.kind === 'hand' && active.source.contains(event.target) && !active.source.contains(event.relatedTarget)) clear();
    });
    readyButton.addEventListener('pointerdown', touch);
    readyButton.addEventListener('pointerenter', event => {
      if (!touch(event) && ['mouse','pen'].includes(event.pointerType) && !event.buttons) show('ready',readyButton);
    });
    readyButton.addEventListener('pointerleave', () => { if (active?.kind === 'ready') clear(); });
    readyButton.addEventListener('focus', () => { if (Date.now() >= touchFocusUntil) show('ready',readyButton); });
    readyButton.addEventListener('blur', () => { if (active?.kind === 'ready') clear(); });
    document.addEventListener('keydown', event => { if (event.key === 'Tab') touchFocusUntil = 0; if (event.key === 'Escape') clear(); });
    window.addEventListener('resize', clear);
  }

  function attachListening(root) {
    if (!root || listeningRoot === root) return;
    listeningRoot = root;
    const tileAt = target => {const tile=target?.closest?.('.tile[data-tile]');return tile?.parentElement===root?tile:null;};
    root.addEventListener('pointerdown', event => {if(event.pointerType==='touch'){touchFocusUntil=Date.now()+800;clear();}});
    root.addEventListener('pointerover', event => {
      if (!['mouse','pen'].includes(event.pointerType) || event.buttons) return;
      const tile=tileAt(event.target);if(tile&&!tile.contains(event.relatedTarget))show('listening',tile);
    });
    root.addEventListener('pointerout', event => {
      if(active?.kind==='listening'&&active.source.contains(event.target)&&!active.source.contains(event.relatedTarget))clear();
    });
    root.addEventListener('focusin', event => {const tile=tileAt(event.target);if(tile&&Date.now()>=touchFocusUntil)show('listening',tile);});
    root.addEventListener('focusout', event => {
      if(active?.kind==='listening'&&active.source.contains(event.target)&&!active.source.contains(event.relatedTarget))clear();
    });
  }

  globalThis.RiverInspect = {init,update,clear,attachListening};
})();
