/* Each candidate retains physical hand indices so wildcard copies stay distinct. */
(function () {
  const GROUPS = {
    wind: { label: '风', tiles: ['EAST', 'SOUTH', 'WEST', 'NORTH'] },
    dragon: { label: '元', tiles: ['RED', 'GREEN', 'WHITE'] },
    one: { label: '1', tiles: ['CHARACTERS_1', 'CIRCLES_1', 'BAMBOO_1'] },
    nine: { label: '9', tiles: ['CHARACTERS_9', 'CIRCLES_9', 'BAMBOO_9'] },
  };

  function optionKey(option) {
    return `${option.kind}:${[...option.tiles].sort().join(',')}`;
  }

  function candidates(hand, serverOptions) {
    const result = [];
    for (let first = 0; first < hand.length - 2; first++) {
      for (let second = first + 1; second < hand.length - 1; second++) {
        for (let third = second + 1; third < hand.length; third++) {
          const indices = [first, second, third];
          const tiles = indices.map(index => hand[index]);
          const natural = tiles.filter(tile => tile !== 'BAMBOO_1');
          if (natural.length === 0) {
            result.push({ kind: 'wild', label: '三张一条癞子蛋', indices, tiles });
          } else if (new Set(natural).size === natural.length) {
            for (const [kind, group] of Object.entries(GROUPS)) {
              if (natural.every(tile => group.tiles.includes(tile))) {
                result.push({ kind, label: group.label, indices, tiles });
              }
            }
          }
        }
      }
    }
    if (!Array.isArray(serverOptions)) return result;
    const allowed = new Set(serverOptions.map(optionKey));
    return result.filter(option => allowed.has(optionKey(option)));
  }

  let currentClose = null;
  function close() {
    currentClose?.();
  }

  function open(hand, makeTile, confirm, settings = {}) {
    close();
    const options = candidates(hand, settings.options);
    if (options.length === 0) return false;

    const overlay = document.createElement('div');
    overlay.id = 'egg-picker';
    overlay.dataset.beforeDraw = String(Boolean(settings.beforeDraw));
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'egg-picker-title');
    const panel = document.createElement('div');
    panel.className = 'egg-picker-panel';
    const heading = document.createElement('h3');
    heading.id = 'egg-picker-title';
    heading.textContent = '下蛋';
    const hint = document.createElement('p');
    hint.textContent = settings.beforeDraw ? '摸牌前选择三张下蛋' : '先选完蛋组，再补蛋';
    const buttons = document.createElement('div');
    buttons.className = 'egg-group-buttons';
    const cards = document.createElement('div');
    cards.className = 'egg-hand';
    cards.setAttribute('aria-label', '可下蛋手牌');
    const status = document.createElement('p');
    status.className = 'egg-picker-status';
    status.setAttribute('aria-live', 'polite');
    const submit = document.createElement('button');
    submit.type = 'button';
    submit.className = 'egg-confirm';
    submit.textContent = '确认下蛋';
    submit.disabled = true;
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'egg-pass';
    cancel.textContent = settings.beforeDraw ? '完成下蛋，摸牌' : '完成下蛋';
    const footer = document.createElement('div');
    footer.className = 'egg-picker-footer';

    let selected = [];
    let category = null;
    const categoryOptions = () => options.filter(option =>
      category === null || option.kind === category || option.kind === 'wild');
    const chosen = () => categoryOptions().find(option =>
      selected.length === 3 && option.indices.every(index => selected.includes(index)));

    function refresh() {
      const categoryCandidates = categoryOptions();
      const possible = categoryCandidates.filter(option =>
        selected.every(index => option.indices.includes(index)));
      panel.dataset.selectedKind = chosen()?.kind || category || '';
      [...cards.children].forEach((button, index) => {
        const eligible = possible.some(option => option.indices.includes(index));
        const belongsToCategory = categoryCandidates.some(option => option.indices.includes(index));
        button.hidden = !belongsToCategory && !selected.includes(index);
        button.disabled = !eligible && !selected.includes(index);
        button.classList.toggle('egg-eligible', eligible);
        button.classList.toggle('egg-selected', selected.includes(index));
        button.setAttribute('aria-pressed', String(selected.includes(index)));
      });
      const choice = chosen();
      submit.disabled = !choice;
      status.textContent = choice?.kind === 'wild'
        ? '已选三张一条，确认后组成癞子蛋'
        : `已选 ${selected.length}/3 张`;
    }

    for (const [kind, group] of Object.entries(GROUPS)) {
      if (!options.some(option => option.kind === kind || option.kind === 'wild')) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `egg-ribbon egg-category-${kind}`;
      button.dataset.kind = kind;
      button.textContent = group.label;
      button.setAttribute('aria-pressed', 'false');
      button.onclick = () => {
        category = kind;
        selected = [];
        const choices = categoryOptions();
        // Identical copies do not create a new decision: compare tile multisets,
        // then select one concrete authorized set of physical indices.
        if (new Set(choices.map(optionKey)).size === 1) {
          selected = [...choices[0].indices];
          if (!chosen()) selected = [];
        }
        [...buttons.children].forEach(other => {
          other.classList.toggle('active', other === button);
          other.setAttribute('aria-pressed', String(other === button));
        });
        refresh();
      };
      buttons.append(button);
    }

    hand.forEach((tile, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'egg-card';
      button.dataset.handIndex = String(index);
      button.append(makeTile(tile));
      button.setAttribute('aria-label', `${button.firstElementChild?.title || tile}，第 ${index + 1} 张`);
      button.onclick = () => {
        if (button.disabled || button.hidden) return;
        if (selected.includes(index)) selected = selected.filter(value => value !== index);
        else if (selected.length < 3) selected.push(index);
        refresh();
      };
      cards.append(button);
    });

    const previous = document.activeElement;
    const background = [...document.body.children].filter(element => element.tagName !== 'SCRIPT'
      && !['player-controls', 'player-control-status'].includes(element.id));
    const inertStates = background.map(element => element.inert);
    function dismiss() {
      overlay.remove();
      background.forEach((element, index) => { element.inert = inertStates[index]; });
      currentClose = null;
      if (previous?.isConnected) previous.focus();
    }
    currentClose = dismiss;
    function cancelSelection() {
      dismiss();
      settings.cancel?.();
    }
    cancel.onclick = cancelSelection;
    submit.onclick = () => {
      const choice = chosen();
      if (!choice) return;
      dismiss();
      confirm({ ...choice, tiles: [...choice.tiles], indices: [...choice.indices] });
    };
    overlay.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancelSelection();
      } else if (event.key === 'Tab') {
        const focusable = [...overlay.querySelectorAll('button:not(:disabled)')];
        const first = focusable[0];
        const last = focusable.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    });
    footer.append(submit, cancel);
    panel.append(heading, hint, buttons, cards, status, footer);
    overlay.append(panel);
    background.forEach(element => { element.inert = true; });
    document.body.append(overlay);
    refresh();
    buttons.firstElementChild?.focus();
    return true;
  }

  globalThis.EggPicker = { candidates, optionKey, open, close };
})();
