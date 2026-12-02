/* Optional personal controls. Only server-confirmed values are displayed. */
(function () {
  const keys = ['skip_chow', 'skip_pung', 'skip_kong', 'auto_play'];
  const labels = {skip_chow:'不吃',skip_pung:'不碰',skip_kong:'不杠',auto_play:'人机\n代理'};
  let panel, status, takeBack, message, options = {}, buttons = {}, online = false;
  let member = false, known = false, synchronized = false, controls = {}, pending = null;

  function render() {
    if (!panel) return;
    panel.hidden = !member || !known;
    for (const key of keys) {
      const active = controls[key] === true;
      const button = buttons[key];
      button.disabled = !online || !synchronized || Boolean(pending);
      button.setAttribute('aria-pressed', String(active));
      button.setAttribute('aria-busy', String(pending?.key === key));
      button.textContent = key === 'auto_play' && active ? '接回' : labels[key];
      button.title = key === 'auto_play' ? active ? '人机代理中，点击接回操作' : '开启人机代理'
        : `${labels[key]}：${active ? '已开启' : '未开启'}`;
      button.setAttribute('aria-label', button.title);
    }
    takeBack.hidden = !member || !known || !controls.auto_play;
    takeBack.disabled = !online || !synchronized || Boolean(pending);
    takeBack.textContent = !online ? '连接中断 · 等待同步' : synchronized ? '正在代理 · 点击接回' : '正在同步代理状态…';
    status.hidden = !member || !known || (takeBack.hidden && message.hidden);
  }

  function note(text = '') {
    if (!message) return;
    message.textContent = text; message.hidden = !text;
  }

  function finishPending() {
    if (pending) clearTimeout(pending.timer);
    pending = null;
  }

  function toggle(key) {
    if (!keys.includes(key) || !member || !known || !online || !synchronized || pending) return;
    const value = !controls[key];
    pending = {key, value};
    note('正在设置…'); render();
    try {
      if (options.send?.({[key]:value}) === false) throw new Error('连接已断开，请等待重连');
      if (pending) pending.timer = setTimeout(() => fail('未收到服务器确认，请重试'), 8000);
    } catch (error) { fail(error.message || '设置未成功，请重试'); }
  }

  function accept(next, acknowledged = false) {
    if (!next || !keys.every(key => typeof next[key] === 'boolean')) return false;
    controls = Object.fromEntries(keys.map(key => [key,next[key]]));
    known = true; synchronized = true;
    if (acknowledged) { finishPending(); note(); }
    render(); return true;
  }

  function update(state, playerId) {
    member = (state?.players || []).some(player => player.id === playerId && !String(player.id).startsWith('ai_player_'));
    if (!member) { finishPending(); known = false; note(); }
    if (member && state.self_controls) accept(state.self_controls);
    render();
  }

  function setConnected(connected) {
    online = Boolean(connected);
    synchronized = false;
    if (!online) { finishPending(); note(); }
    render();
  }

  function fail(text) {
    if (!pending) return;
    finishPending(); note(text || '设置未成功，请重试'); render();
  }

  function init(settings = {}) {
    if (panel) return;
    options = settings;
    panel = document.createElement('aside'); panel.id = 'player-controls'; panel.hidden = true;
    panel.setAttribute('aria-label','个人辅助设置');
    keys.forEach(key => {
      const button = document.createElement('button'); button.type = 'button';
      button.dataset.control = key; button.className = 'player-control';
      button.addEventListener('click',()=>toggle(key));
      panel.append(button); buttons[key] = button;
    });
    status = document.createElement('aside'); status.id = 'player-control-status'; status.hidden = true;
    takeBack = document.createElement('button'); takeBack.type = 'button'; takeBack.className = 'autoplay-takeback';
    takeBack.addEventListener('click',()=>{if(controls.auto_play)toggle('auto_play');});
    message = document.createElement('span'); message.className = 'player-control-message'; message.hidden = true;
    message.setAttribute('role','status'); message.setAttribute('aria-live','polite');
    status.append(takeBack,message); document.body.append(panel,status); render();
  }

  globalThis.PlayerControls = {init,update,setConnected,acknowledge:next=>accept(next,true),fail};
})();
