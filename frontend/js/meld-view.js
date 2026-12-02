/* Visual layout of fixed melds. Seat rotation belongs to the table stylesheet. */
(function () {
  const KIND_LABELS = {
    chow: '吃', pung: '碰', open_kong: '明杠', concealed_kong: '暗杠',
    added_kong: '加杠', unknown: '副露',
  };
  const EGG_LABELS = { wind: '风', dragon: '元', one: '1', nine: '9', wild: '癞' };

  function sourceDirection(fromPlayer, playerIdx, playerCount = 4) {
    const count = playerCount === 3 ? 3 : 4;
    if (!Number.isInteger(fromPlayer) || !Number.isInteger(playerIdx)
        || fromPlayer < 0 || fromPlayer >= count || playerIdx < 0 || playerIdx >= count) return null;
    const relative = (fromPlayer - playerIdx + count) % count;
    return (count === 3 ? { 2: 'upper', 1: 'lower' } : { 3: 'upper', 2: 'opposite', 1: 'lower' })[relative] || null;
  }

  function layoutMeld(meld, metadata, playerIdx, playerCount = 4) {
    const tiles = [...meld];
    const kind = tiles.every(tile => tile == null) ? 'concealed_kong' : (metadata?.kind || 'unknown');
    const direction = kind === 'concealed_kong' ? null : sourceDirection(metadata?.from_player, playerIdx, playerCount);
    const calledTile = metadata?.called_tile;
    const canMarkCall = direction !== null && calledTile != null && tiles.includes(calledTile);
    if (!canMarkCall) {
      return { kind, direction: null, slots: tiles.map(tile => ({ tile, sideways: false })) };
    }
    const added = kind === 'added_kong' && tiles.length === 4;
    if (added) tiles.pop();
    tiles.splice(tiles.indexOf(calledTile), 1);
    const calledIndex = direction === 'upper' ? 0 : direction === 'opposite' ? 1 : tiles.length;
    const slots = tiles.map(tile => ({ tile, sideways: false }));
    const calledSlot = { tile: calledTile, sideways: true };
    if (added) calledSlot.stackedTile = calledTile;
    slots.splice(calledIndex, 0, calledSlot);
    return { kind, direction, slots };
  }

  function renderSlot(slot, makeTileEl) {
    const cell = document.createElement('span');
    cell.className = 'meld-slot';
    if (slot.sideways) cell.classList.add('meld-called');
    const tile = makeTileEl(slot.tile, { faceDown: slot.tile == null });
    tile.classList.add('meld-face');
    cell.append(tile);
    if (slot.stackedTile !== undefined) {
      cell.classList.add('meld-stack');
      const upper = makeTileEl(slot.stackedTile, { faceDown: slot.stackedTile == null });
      upper.classList.add('meld-face', 'meld-stacked');
      cell.append(upper);
    }
    return cell;
  }

  function renderMeld(meld, metadata, playerIdx, makeTileEl, playerCount) {
    const layout = layoutMeld(meld, metadata, playerIdx, playerCount);
    const group = document.createElement('span');
    group.className = 'meld-group';
    group.classList.add(layout.kind === 'concealed_kong' ? 'meld-concealed' : 'meld-open');
    group.dataset.meldKind = layout.kind;
    if (layout.direction) group.dataset.sourceDirection = layout.direction;
    const directionLabel = { upper: '上家', opposite: '对家', lower: '下家' }[layout.direction];
    const title = (KIND_LABELS[layout.kind] || '副露') + (directionLabel ? `，来自${directionLabel}` : '');
    group.title = title;
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', title);
    layout.slots.forEach(slot => group.append(renderSlot(slot, makeTileEl)));
    return group;
  }

  function renderEgg(egg, makeTileEl) {
    const group = document.createElement('span');
    group.className = 'meld-group egg-meld';
    group.dataset.eggKind = egg.kind;
    const label = document.createElement('span');
    label.className = 'egg-label';
    label.textContent = EGG_LABELS[egg.kind] || '蛋';
    group.append(label);
    const tiles = egg.tiles || [];
    group.setAttribute('style', `--egg-levels:${Math.max(0, Math.ceil(tiles.length / 3) - 1)}`);
    const title = `${label.textContent}蛋${tiles.length > 3 ? `，已补 ${tiles.length - 3} 张` : ''}`;
    group.title = title;
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', title);
    tiles.forEach((tile, index) => {
      const cell = renderSlot({ tile, sideways: false }, makeTileEl);
      if (index >= 3) cell.classList.add('egg-supplement');
      // All layers share the same three footprints; only tile thickness offsets them.
      cell.setAttribute('style', `grid-column:${index % 3 + 1};grid-row:1;--egg-level:${Math.floor(index / 3)}`);
      group.append(cell);
    });
    return group;
  }

  function render(container, player, playerIdx, makeTileEl, playerCount = 4) {
    if (!container) return;
    container.replaceChildren();
    (player.melds || []).forEach((meld, index) => {
      container.append(renderMeld(meld, player.meld_sources?.[index], playerIdx, makeTileEl, playerCount));
    });
    const eggZone = globalThis.LotusEggZones?.zone(container);
    if (eggZone) eggZone.replaceChildren();
    (player.eggs || []).forEach(egg => (eggZone || container).append(renderEgg(egg, makeTileEl)));
  }

  globalThis.MeldView = { sourceDirection, layoutMeld, render };
})();
