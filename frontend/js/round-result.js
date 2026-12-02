/* End-of-hand explanation and persistent controls after reviewing the table. */
(function () {
  let current = null;
  let previousFocus = null;
  const HONORS = ['EAST', 'SOUTH', 'WEST', 'NORTH', 'RED', 'GREEN', 'WHITE'];
  const SUITS = ['BAMBOO', 'CIRCLES', 'CHARACTERS'];

  function signed(value) {
    if (!Number.isFinite(value)) return '—';
    return value > 0 ? `+${value}` : String(value === 0 ? 0 : value);
  }

  function nameOf(player, viewer) {
    if (!player) return '未知玩家';
    if (typeof player.display_name === 'string' && player.display_name.trim()) return player.display_name;
    if (player.id === viewer) return '我';
    if (player.is_ai || player.id?.startsWith('ai_player_')) {
      const bot = player.id?.match(/^ai_player_(\d+)$/);
      return `电脑 ${bot ? Number(bot[1]) + 1 : (player.index ?? 0) + 1}`;
    }
    return player.id?.startsWith('p_') ? `牌友 ${player.id.slice(-4)}` : (player.id || '牌友');
  }

  function sortTiles(tiles) {
    const rank = tile => {
      const parts = String(tile).split('_');
      const suit = SUITS.indexOf(parts[0]);
      return suit >= 0 ? suit * 10 + Number(parts[1]) : 40 + HONORS.indexOf(tile);
    };
    return [...tiles].sort((a, b) => rank(a) - rank(b));
  }

  function numberOrNull(value) {
    return Number.isFinite(value) ? value : null;
  }

  function settlementTreasure(state, message, winType, winningTile) {
    const snapshot = message.treasure ?? state.treasure;
    const validTile = tile => typeof tile === 'string' && (HONORS.includes(tile)
      || /^(BAMBOO|CIRCLES|CHARACTERS)_[1-9]$/.test(tile));
    const oldKnown = Array.isArray(snapshot?.expired_tiles) && snapshot.expired_tiles.every(validTile);
    const expiredTiles = oldKnown ? [...snapshot.expired_tiles] : [];
    let activeTile = validTile(snapshot?.active_tile) ? snapshot.active_tile : null;
    const ended = state.phase === 'ended' || message.type === 'game_over';
    // A completed bao win publicly identifies the current treasure. This also
    // repairs old recipient snapshots whose current indicator was still hidden.
    if (!activeTile && ended && ['通宝胡', '摸宝胡'].includes(winType) && validTile(winningTile)) activeTile = winningTile;
    if (!activeTile && !expiredTiles.length && !(snapshot?.indicator_count > 0)) return null;
    return { expiredTiles, activeTile, oldKnown };
  }

  function paymentPartsFromEvents(state, playerId) {
    const events = state.payment_events;
    if (!Array.isArray(events) || events.length === 0) return null;
    const parts = { egg_net: 0, kong_net: 0, four_winds_net: 0, other_net: 0 };
    for (const event of events) {
      if (!Number.isInteger(event.player_idx) || !Number.isFinite(event.per_player)) return null;
      const owner = state.players?.[event.player_idx]?.id;
      if (!owner) return null;
      const change = event.per_player * (owner === playerId ? state.players.length - 1 : -1);
      const field = ['下蛋', '补蛋'].includes(event.reason) ? 'egg_net'
        : ['明杠', '暗杠'].includes(event.reason) ? 'kong_net'
        : event.reason === '四风连打' ? 'four_winds_net' : 'other_net';
      parts[field] += change;
    }
    const aggregate = state.side_payments?.[playerId];
    if (Number.isFinite(aggregate)) {
      const described = Object.values(parts).reduce((sum, value) => sum + value, 0);
      parts.other_net += aggregate - described;
    }
    return parts;
  }

  function paymentDescription(model) {
    const payers = model.rows.length === 3 ? '两家' : '三家';
    const dealer = model.rows.find(row => row.dealer);
    const dealerText = dealer ? `庄家：${dealer.name}。` : '本局庄家信息未提供。';
    if (!model.ledger) {
      const reconstructed = model.rows.every(row => [row.huNet, row.eggNet, row.kongNet, row.extraNet].every(Number.isFinite));
      return reconstructed
        ? `${dealerText}分项依据本局付款记录列出，胡牌分为总输赢扣除附加分后的金额。`
        : `${dealerText}分项账单尚未提供，缺失项目显示为“—”。`;
    }
    if (model.ledger.payment_mode === 'draw') return `${dealerText}本局流局，蛋分、杠分和四风分照常结算。`;
    if (model.ledger.payment_mode === 'self_draw') {
      const baoIncludesSelfDraw = model.ledger.self_draw_included
        ?? ['通宝胡', '摸宝胡'].includes(model.winType);
      if (baoIncludesSelfDraw) {
        const includedName = model.winType === '通宝胡' ? '通宝胡 ×8' : model.winType === '摸宝胡' ? '摸宝胡 ×4' : '原记录倍率';
        return `${dealerText}其余${payers}各付各的，${includedName}已包含自摸 ×2，不再额外翻倍。`;
      }
      return `${dealerText}自摸由其余${payers}各付各的，基础份额均乘 2。`;
    }
    const source = model.rows.find(row => row.discarder)?.name || '点炮者';
    if (model.ledger.payment_mode === 'cover') return `${dealerText}${source}未听牌，包赔${payers}的胡牌份额。`;
    return `${dealerText}${source}已听牌，各家分别支付，点炮者的份额乘 2。`;
  }

  function buildModel(state = {}, message = {}, options = {}) {
    const players = state.players || [];
    const winnerId = Object.prototype.hasOwnProperty.call(message, 'winner_id') ? message.winner_id : (state.winner ?? null);
    const winner = players.find(player => player.id === winnerId) || null;
    const discardIndex = message.win_discarder_idx ?? state.win_discarder_idx;
    const discarder = Number.isInteger(discardIndex) ? players[discardIndex] : null;
    const breakdown = message.han_breakdown ?? state.han_breakdown ?? [];
    const special = breakdown.find(item => ['通宝胡', '摸宝胡'].includes(item.name_cn));
    const ron = message.win_ron ?? state.win_ron;
    const winType = winner ? (message.win_type || state.win_type || special?.name_cn || (ron ? '点炮胡' : '自摸')) : '流局';
    const winningTile = message.winning_tile ?? state.winning_tile ?? null;
    const actualHand = sortTiles(winner?.hand?.tiles || []);
    const handTiles = [...actualHand];
    const isTongbao = winType === '通宝胡';
    let separatedTile = null;
    if (winner && winningTile && !isTongbao) {
      const index = handTiles.lastIndexOf(winningTile);
      if (index >= 0) separatedTile = handTiles.splice(index, 1)[0];
    }
    const viewer = options.playerId;
    const complete = Boolean(message.match_complete ?? state.match_complete);
    const requiredIds = [...new Set(message.next_round_required_ids ?? state.next_round_required_ids
      ?? players.filter(player => !player.is_ai && !String(player.id).startsWith('ai_player_')).map(player => player.id))];
    const readyIds = [...new Set(message.next_round_ready_ids ?? state.next_round_ready_ids ?? [])]
      .filter(id => requiredIds.includes(id));
    const canConfirm = !complete && requiredIds.includes(viewer);
    const canRematch = complete && players.some(player => player.id === viewer && !String(player.id).startsWith('ai_player_'));
    const viewerReady = readyIds.includes(viewer);
    const canContinue = canConfirm && !viewerReady;
    const winnerName = nameOf(winner, viewer);
    let outcome = winner ? `${winnerName} · ${winType}` : '流局';
    if (winner && ron) outcome += ` · ${nameOf(discarder, viewer)}点炮`;
    const scores = message.cumulative_scores ?? state.cumulative_scores ?? {};
    const changes = message.chip_changes ?? {};
    const ledger = message.settlement ?? state.settlement ?? null;
    if(winner){
      let patterns=[...new Set(breakdown.map(item=>item.name_cn).filter(name=>['门前清','门清','单吊','对对胡','小七对','豪七对'].includes(name)))];
      if(patterns.includes('小七对')||patterns.includes('豪七对'))patterns=patterns.filter(name=>!['门前清','门清','单吊'].includes(name));
      const pattern=patterns.map(name=>name==='门前清'?'门清':name).join('')||'屁胡';
      const method=ron?'':winType==='通宝胡'?'通宝':winType==='摸宝胡'?'摸宝':winType==='自摸'?'自摸':'';
      const source=ron?`（${nameOf(discarder,viewer)}点炮${ledger?.payment_mode==='cover'?'，包赔':''}）`:'';
      outcome=`${winnerName} · ${pattern}${method}${source}`;
    }
    const multiplier = message.han_total ?? state.han_total ?? 0;
    const explicitWinType = message.win_type ?? state.win_type ?? ledger?.win_type;
    const treasureWin = Boolean(special) || [winType, ledger?.win_type].some(type => ['通宝胡', '摸宝胡'].includes(type));
    const ordinarySelfDraw = Boolean(winner) && ron !== true && !treasureWin
      && !['split', 'cover', 'draw'].includes(ledger?.payment_mode)
      && (ron === false || ledger?.payment_mode === 'self_draw' || explicitWinType === '自摸');
    // The backend puts ordinary self-draw in the payment share, not han_total.
    // Move that factor into the visible total only; never rewrite the ledger/M.
    const addSelfDrawTag = ordinarySelfDraw && Number.isFinite(multiplier) && multiplier > 0
      && !breakdown.some(item => item.name_cn === '自摸');
    const selfDrawDisplayFactor = addSelfDrawTag && ledger?.self_draw_included !== true ? 2 : 1;
    const displayBreakdown = addSelfDrawTag
      ? [...breakdown, { name_cn: '自摸', multiplier: 2 }] : [...breakdown];
    const displayMultiplier = multiplier * selfDrawDisplayFactor;
    const dealerIndex = ledger?.dealer_idx ?? message.dealer_idx ?? state.dealer_idx;
    const rows = players.map(player => {
      const entry = ledger?.rows?.find(row => row.player_id === player.id);
      const eventParts = entry ? null : paymentPartsFromEvents(state, player.id);
      const parts = entry || eventParts;
      const sideTotal = parts ? ['egg_net', 'kong_net', 'four_winds_net', 'other_net']
        .reduce((sum, field) => sum + (numberOrNull(parts[field]) ?? 0), 0) : null;
      const change = numberOrNull(changes[player.id]) ?? numberOrNull(entry?.net);
      const huNet = entry ? numberOrNull(entry.hu_net)
        : sideTotal !== null && change !== null ? change - sideTotal : null;
      const eggNet = numberOrNull(parts?.egg_net);
      const kongNet = numberOrNull(parts?.kong_net);
      const fourWindsNet = numberOrNull(parts?.four_winds_net);
      const otherNet = numberOrNull(parts?.other_net);
      const partsKnown = [huNet, eggNet, kongNet, fourWindsNet, otherNet].every(Number.isFinite);
      const sum = partsKnown ? huNet + eggNet + kongNet + fourWindsNet + otherNet : null;
      return {
        id: player.id, name: nameOf(player, viewer), score: scores[player.id], change,
        winner: player.id === winnerId, discarder: Boolean(ron && discarder?.id === player.id),
        self: player.id === viewer, dealer: player.index === dealerIndex,
        huNet, eggNet, kongNet, fourWindsNet, otherNet,
        extraNet: fourWindsNet === null || otherNet === null ? null : fourWindsNet + otherNet,
        eggUnits: entry?.egg_units ?? (
          (entry?.kong_count ?? player.melds?.filter(meld => meld.length === 4).length) === 0
            ? (entry?.egg_count ?? player.eggs?.length ?? 0)
              + (entry?.egg_supplements ?? player.eggs?.reduce((total, egg) => total + Math.max(0, egg.tiles.length - 3), 0) ?? 0)
            : null
        ),
        eggCount: entry?.egg_count ?? (Array.isArray(player.eggs) ? player.eggs.length : null),
        supplementCount: entry?.egg_supplements ?? (Array.isArray(player.eggs)
          ? player.eggs.reduce((count, egg) => count + Math.max(0, (egg.tiles?.length || 0) - 3), 0) : null),
        kongCount: entry?.kong_count ?? (Array.isArray(player.melds)
          ? player.melds.filter(meld => meld.length === 4).length : null),
        baseShare: numberOrNull(entry?.base_share),
        mismatch: sum !== null && change !== null && sum !== change,
      };
    });
    return {
      winner, winnerName, winnerId, discarder, ron, winType, winningTile,
      handTiles, actualHandCount: actualHand.length, separatedTile, isTongbao,
      baoTile: ['通宝胡', '摸宝胡'].includes(winType) ? winningTile : null,
      baoIncludesSelfDraw: ledger?.self_draw_included ?? ['通宝胡', '摸宝胡'].includes(winType),
      treasure: settlementTreasure(state, message, winType, winningTile),
      breakdown, multiplier, displayBreakdown, displayMultiplier, ordinarySelfDraw, selfDrawDisplayFactor,
      outcome, canContinue, canConfirm, canRematch, complete, viewerReady, readyIds, requiredIds,
      seatShufflePending: Boolean(message.seat_shuffle_pending ?? state.seat_shuffle_pending),
      round: message.round_number ?? state.round_number ?? 1,
      completedCircles: message.completed_circles ?? state.completed_circles ?? 0,
      targetCircles: message.target_circles ?? state.target_circles ?? 1,
      rows, ledger,
      winnerChange: rows.find(row => row.winner)?.change ?? null,
      accountingMismatch: rows.some(row => row.mismatch),
    };
  }

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function button(label, className, callback) {
    const result = node('button', className, label);
    result.type = 'button';
    result.addEventListener('click', callback);
    return result;
  }

  function tileElement(tile, winning = false) {
    const factory = current.options.makeTileEl || globalThis.makeTileEl;
    let element;
    if (factory) element = factory(tile, { winning });
    else {
      element = node('span', 'tile');
      const image = node('img', 'tile-img');
      image.src = `tiles-flat/${encodeURIComponent(tile)}.svg`;
      image.alt = tile;
      element.append(image);
      element.dataset.tile = tile;
    }
    if (winning) element.classList.add('round-winning-tile');
    return element;
  }

  function continueHand() {
    if (!current || !current.model.canContinue || current.pending) return;
    current.pending = true;
    current.status.textContent = '';
    syncContinueControls();
    try {
      const requested = current;
      Promise.resolve(current.options.onContinue?.(current.model.round)).catch(error => {
        if (current === requested) setError(error?.message || '未能确认继续，请重试');
      });
    } catch (error) {
      setError(error?.message || '未能确认继续，请重试');
    }
  }

  function setError(message) {
    if (!current) return;
    current.pending = false;
    syncContinueControls();
    current.status.textContent = message;
  }

  function syncContinueControls() {
    if (!current) return;
    const { model } = current;
    const progress = `已准备 ${model.readyIds.length}/${model.requiredIds.length}`;
    for (const entry of current.continueControls) {
      entry.wrapper.hidden = model.complete;
      entry.control.hidden = !model.canConfirm;
      entry.control.disabled = !model.canContinue || current.pending;
      entry.control.textContent = model.viewerReady ? progress : current.pending ? '确认中…' : '继续下一局';
      entry.progress.hidden = model.viewerReady || current.pending;
      entry.progress.textContent = progress;
    }
  }

  function appendContinue(container) {
    const { model } = current;
    if (model.complete) return;
    const wrapper = node('span', 'round-continue');
    const progress = node('span', 'round-readiness');
    progress.setAttribute('role', 'status');
    const control = button('继续下一局', 'round-primary', continueHand);
    wrapper.append(progress, control);
    current.continueControls.push({ wrapper, progress, control });
    container.append(wrapper);
    syncContinueControls();
  }

  function appendRematch(container) {
    if (!current.model.canRematch) return;
    const control = button('回到房间', 'round-primary', () => {
      if (!current?.model.canRematch || current.rematchPending) return;
      const requested = current;
      current.rematchPending = true;
      current.status.textContent = '';
      current.rematchButtons.forEach(button => { button.disabled = true; button.textContent = '正在返回…'; });
      const failed = error => {
        if (current !== requested) return;
        current.rematchPending = false;
        current.rematchButtons.forEach(button => { button.disabled = false; button.textContent = '回到房间'; });
        current.status.textContent = error?.message || '无法回到房间，请重试。';
      };
      try { Promise.resolve(current.options.onRematch?.()).catch(failed); }
      catch (error) { failed(error); }
    });
    current.rematchButtons.push(control);
    container.append(control);
  }

  function update(state = {}, message = {}, options = {}) {
    if (!current) return false;
    const round = message.round_number ?? state.round_number ?? current.model.round;
    if (round !== current.model.round) return false;
    current.state = { ...current.state, ...state };
    current.message = { ...current.message, ...message };
    // Readiness arrives on ordinary state broadcasts as well as game_over.
    for (const field of ['next_round_ready_ids', 'next_round_required_ids', 'match_complete', 'seat_shuffle_pending', 'treasure']) {
      if (Object.prototype.hasOwnProperty.call(state, field) && !Object.prototype.hasOwnProperty.call(message, field)) {
        current.message[field] = state[field];
      }
    }
    current.options = { ...current.options, ...options };
    current.model = buildModel(current.state, current.message, current.options);
    if (current.model.viewerReady || current.model.complete) current.pending = false;
    syncContinueControls();
    renderTreasureRow(current.treasureMount, current.model.treasure);
    return true;
  }

  function review() {
    if (!current) return;
    current.overlay.hidden = true;
    current.endbar.hidden = false;
    document.body.classList.remove('round-result-visible');
    current.options.onReview?.();
    current.endbar.querySelector('button')?.focus();
  }

  function reopen() {
    if (!current) return;
    current.overlay.hidden = false;
    current.endbar.hidden = true;
    document.body.classList.add('round-result-visible');
    current.overlay.querySelector('button')?.focus();
  }

  function renderTreasureRow(mount, treasure) {
    if (!mount) return;
    const key = JSON.stringify(treasure);
    if (mount.dataset.treasureKey === key) return;
    mount.dataset.treasureKey = key;
    const hasTiles = treasure && (treasure.expiredTiles.length > 0 || treasure.activeTile);
    mount.hidden = !hasTiles;
    mount.replaceChildren();
    if (!hasTiles) return;
    const row = node('div', 'round-treasure-row');
    const old = node('div', 'round-treasure-old');
    old.hidden = treasure.expiredTiles.length === 0;
    const oldTiles = node('span', 'round-treasure-tiles');
    treasure.expiredTiles.forEach(tile => oldTiles.append(tileElement(tile)));
    old.append(oldTiles);
    const active = node('div', 'round-treasure-active');
    active.hidden = !treasure.activeTile;
    if (treasure.activeTile) active.append(tileElement(treasure.activeTile, true));
    const count = treasure.expiredTiles.length + (treasure.activeTile ? 1 : 0);
    row.setAttribute('style', `--treasure-count:${Math.max(1, count)}`);
    row.append(node('span', 'treasure-caption', '宝牌'), old, active);
    mount.append(row);
  }

  function mountTreasureRow(container, model) {
    const mount = node('div', 'round-treasures');
    mount.setAttribute('aria-label', '本局旧宝和新宝');
    current.treasureMount = mount;
    container.append(mount);
    renderTreasureRow(mount, model.treasure);
  }

  function renderHand(sheet, model) {
    if (!model.winner) {
      const line = node('div', 'round-draw-line');
      line.append(node('p', 'round-draw-explanation', '流局 · 蛋分、杠分照常结算'));
      sheet.append(line);
      return;
    }
    const section = node('section', 'round-hand-section');
    section.setAttribute('aria-label', '胡牌者完整牌组');
    const line = node('div', 'round-hand-line');
    const strip = node('div', 'round-tile-strip');
    const hand = node('div', 'round-hand');
    model.handTiles.forEach(tile => hand.append(tileElement(tile)));
    strip.append(hand);
    const fixedSections = [
      { kind: 'melds', melds: model.winner.melds || [], eggs: [] },
      { kind: 'eggs', melds: [], eggs: model.winner.eggs || [] },
    ];
    let fixedTiles = 0;
    let fixedGroups = 0;
    for (const entry of fixedSections) {
      const groups = [...entry.melds, ...entry.eggs.map(egg => egg.tiles)];
      if (!groups.length) continue;
      fixedTiles += groups.reduce((count, tiles) => count + tiles.length, 0);
      fixedGroups += groups.length;
      const fixed = node('div', 'round-fixed');
      fixed.dataset.groupType = entry.kind;
      fixed.setAttribute('aria-label', entry.kind === 'eggs' ? '蛋组' : '吃碰杠');
      if (globalThis.MeldView) {
        globalThis.MeldView.render(fixed, { ...model.winner, melds: entry.melds, eggs: entry.eggs }, model.winner.index, tile => tileElement(tile), model.rows.length);
      } else {
        for (const tiles of groups) {
          const group = node('span', 'meld-group');
          tiles.forEach(tile => group.append(tileElement(tile)));
          fixed.append(group);
        }
      }
      strip.append(fixed);
    }
    const hasFinishingTile = Boolean(model.separatedTile || model.isTongbao);
    if (hasFinishingTile) {
      const finish = node('div', 'round-finishing');
      const label = model.isTongbao ? '通宝牌' : model.winType === '摸宝胡' ? '宝牌' : '胡牌';
      finish.append(node('span', 'round-tile-label', label));
      finish.append(tileElement(model.isTongbao ? model.baoTile : model.separatedTile, true));
      strip.append(finish);
    }
    const units = model.handTiles.length * 1.04 + fixedTiles * .85 + fixedGroups * .6 + (hasFinishingTile ? 1.6 : 0) + 1;
    strip.setAttribute('style', `--tile-units:${Math.max(1, units)}`);
    line.append(strip);
    section.append(line);
    const factors = node('div', 'round-factors');
    for (const item of model.displayBreakdown) factors.append(node('span', 'round-factor', `${item.name_cn} ×${item.multiplier ?? item.fan}`));
    const total = node('strong', 'round-multiplier', `合计 ×${model.displayMultiplier || 1}`);
    if (model.selfDrawDisplayFactor === 2) total.title = `牌型倍率 ${model.multiplier} × 自摸 2；庄闲基础份额另计`;
    factors.append(total);
    section.append(factors);
    sheet.append(section);
  }

  function compactPaymentDescription(model) {
    const dealer = model.rows.find(row => row.dealer);
    const dealerText = dealer ? `庄：${dealer.name}` : '庄家待核对';
    const mode = model.ledger?.payment_mode;
    const payment = mode === 'cover' ? '点炮未听 · 包赔'
      : mode === 'split' ? '点炮已听 · 各家分付'
      : mode === 'self_draw' ? `${model.rows.length === 3 ? '两' : '三'}家分付`
      : mode === 'draw' ? '流局' : '分项待核对';
    return `${dealerText} · ${payment}`;
  }

  function scoreCell(label, value, className = '') {
    const cell = node('td', className, signed(value));
    cell.setAttribute('data-label', label);
    if (value > 0) cell.classList.add('round-positive');
    if (value < 0) cell.classList.add('round-negative');
    return cell;
  }

  function countText(value) {
    return Number.isInteger(value) ? value : '—';
  }

  function renderScores(sheet, model) {
    const notes = node('div', 'round-payment-notes');
    notes.append(node('p', 'round-payment-mode', compactPaymentDescription(model)));
    notes.title = paymentDescription(model);
    if (model.accountingMismatch) {
      notes.append(node('p', 'round-accounting-warning', '分项账单与合计不一致，请重新加载本局结算。'));
    }
    sheet.append(notes);
    const table = node('table', 'round-scores');
    table.setAttribute('aria-label', `${model.rows.length === 3 ? '三' : '四'}家本局分项账单`);
    const head = node('thead');
    const headings = node('tr');
    ['玩家', '胡牌', '蛋分', '杠分', '四风', '合计', '总分'].forEach(label => headings.append(node('th', '', label)));
    head.append(headings);
    table.append(head);
    const body = node('tbody');
    for (const row of model.rows) {
      const tr = node('tr', row.self ? 'round-self' : '');
      tr.dataset.playerId = row.id;
      const name = node('td', 'round-player-cell');
      const identity = node('div', 'round-player-identity');
      identity.append(node('span', '', row.name));
      if (row.dealer) identity.append(node('span', 'round-role role-dealer', '庄'));
      if (row.winner) identity.append(node('span', 'round-role role-winner', '胡牌'));
      if (row.discarder) identity.append(node('span', 'round-role role-discarder', '点炮'));
      name.append(identity);
      name.append(node('small', 'round-player-counts', `${countText(row.eggUnits)} 个蛋`));
      if (!row.winner && Number.isFinite(row.baseShare) && model.winner) {
        name.title = `胡牌基础份额 ${row.baseShare} × 牌型倍率 ${model.multiplier || 1}`
          + (model.selfDrawDisplayFactor === 2 ? '（份额已含自摸 ×2，上方合计也包含此倍数）' : '');
      }
      tr.append(name);
      tr.append(scoreCell('胡牌', row.huNet));
      tr.append(scoreCell('蛋分', row.eggNet));
      tr.append(scoreCell('杠分', row.kongNet));
      const extra = scoreCell('四风', row.extraNet);
      if (row.fourWindsNet !== null && row.otherNet !== null) extra.title = `四风连打 ${signed(row.fourWindsNet)}，其他 ${signed(row.otherNet)}`;
      tr.append(extra);
      tr.append(scoreCell('本局合计', row.change, 'round-row-total'));
      const total = node('td', 'round-row-score', Number.isFinite(row.score) ? String(row.score) : '—');
      total.setAttribute('data-label', '累计分数');
      tr.append(total);
      body.append(tr);
    }
    table.append(body);
    sheet.append(table);
  }

  function show(state, message, options = {}) {
    // Repeated settlement broadcasts must preserve the player's review choice.
    if (update(state, message, options)) return current.model;
    clear();
    previousFocus = document.activeElement;
    const model = buildModel(state, message, options);
    const overlay = node('section', 'round-result-overlay');
    overlay.id = 'round-result-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'round-result-title');
    const sheet = node('div', 'round-result-dialog');
    const status = node('p', 'round-result-status');
    status.setAttribute('role', 'status');
    const endbar = node('aside', 'round-endbar');
    endbar.id = 'round-endbar';
    endbar.hidden = true;
    current = { model, options, state, message, overlay, endbar, status, continueControls: [], rematchButtons: [], pending: false, rematchPending: false };
    const heading = node('header', 'round-result-header');
    const text = node('div', 'round-heading-text');
    text.append(node('p', 'round-progress', `第 ${model.round} 局 · ${model.completedCircles}/${model.targetCircles} 圈${model.complete ? ' · 本场结束' : model.seatShufflePending ? ' · 下一圈换座' : ''}`));
    const title = node('h2', '', model.outcome);
    title.id = 'round-result-title';
    title.title = model.outcome;
    const headline = node('div', 'round-headline');
    headline.append(title);
    mountTreasureRow(headline, model);
    text.append(headline);
    heading.append(text);
    if (model.winner) {
      const gain = node('div', 'round-gain');
      gain.append(node('strong', '', signed(model.winnerChange)), node('span', '', '本局净得分'));
      heading.append(gain);
    }
    sheet.append(heading);
    renderHand(sheet, model);
    renderScores(sheet, model);
    sheet.append(status);
    const actions = node('footer', 'round-result-actions');
    actions.append(button('查看牌桌', 'round-secondary', review));
    appendContinue(actions);
    actions.append(button(model.complete ? '查看总成绩' : '查看战绩', 'round-secondary', () => options.onResults?.()));
    appendRematch(actions);
    actions.append(button('返回大厅', 'round-quiet', () => options.onLobby?.()));
    sheet.append(actions);
    overlay.append(sheet);
    endbar.append(node('span', 'round-endbar-outcome', model.outcome));
    const barActions = node('div', 'round-endbar-actions');
    barActions.append(button('重新查看结算', 'round-secondary', reopen));
    appendContinue(barActions);
    barActions.append(button(model.complete ? '总成绩' : '战绩', 'round-secondary', () => options.onResults?.()));
    appendRematch(barActions);
    endbar.append(barActions);
    overlay.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); review(); }
      if (event.key === 'Tab') {
        const controls = [...sheet.querySelectorAll('button:not(:disabled)')];
        if (!controls.length) return;
        if (event.shiftKey && document.activeElement === controls[0]) {
          event.preventDefault(); controls.at(-1).focus();
        } else if (!event.shiftKey && document.activeElement === controls.at(-1)) {
          event.preventDefault(); controls[0].focus();
        }
      }
    });
    document.body.append(overlay, endbar);
    document.body.classList.add('round-result-visible');
    sheet.querySelector('button')?.focus();
    return model;
  }

  function clear() {
    current?.overlay.remove();
    current?.endbar.remove();
    current = null;
    document.body.classList.remove('round-result-visible');
    if (previousFocus?.isConnected) previousFocus.focus();
    previousFocus = null;
  }

  globalThis.RoundResult = { show, update, clear, review, reopen, setError, buildModel, sortTiles, signed, paymentDescription };
})();
