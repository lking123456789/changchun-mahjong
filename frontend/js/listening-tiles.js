/* The owner's server-confirmed waits, kept beside their avatar. */
(function () {
  let panel, avatar, options = {}, signature = '', frame = null;
  const valid = tile => typeof tile === 'string' && (/^(BAMBOO|CIRCLES|CHARACTERS)_[1-9]$/.test(tile)
    || ['EAST','SOUTH','WEST','NORTH','RED','GREEN','WHITE'].includes(tile));
  function position() {
    if (!panel || panel.hidden || !avatar) return;
    const egg = globalThis.LotusBridge?.eggAnchor;
    if (egg) {
      const count=Math.max(1,panel.children.length), maxWidth=Math.min(innerWidth*.55,innerWidth-egg.left-12);
      const width=Math.max(10,Math.min(innerHeight<=600?20:28,(maxWidth-3*(count-1))/count));
      const hand=document.getElementById('my-hand')?.getBoundingClientRect();
      const fits=egg.top+4+width*1.4<=innerHeight-8;
      panel.style.left=`${Math.max(8,fits?egg.left:(hand?.left??egg.left))}px`;
      panel.style.top=`${fits?egg.top+4:Math.max(8,(hand?.top??innerHeight)-width*1.4-8)}px`;
      panel.style.setProperty('--listening-tile-w',`${width}px`);
      return;
    }
    const anchor = avatar.getBoundingClientRect();
    const left = Math.max(8, anchor.right + 8);
    const height = innerHeight <= 600 ? 32 : 39;
    const top = Math.max(8, anchor.top + (anchor.height - height) / 2);
    let space = Math.min(innerWidth * .42, innerWidth - left - 12);
    for (const node of document.querySelectorAll('#action-bar,#claim-overlay .claim-box,#round-endbar')) {
      if (node.hidden || node.closest('[hidden],.hidden')) continue;
      const box = node.getBoundingClientRect();
      if (box.width && box.height && box.left > left && top < box.bottom && top + height > box.top) {
        space = Math.min(space, box.left - left - 10);
      }
    }
    const count = Math.max(1, panel.children.length);
    const width = Math.max(10, Math.min(innerHeight <= 600 ? 23 : 28, (Math.max(30, space) - 3 * (count - 1)) / count));
    panel.style.left = `${left}px`; panel.style.top = `${top}px`;
    panel.style.setProperty('--listening-tile-w', `${width}px`);
  }
  function schedule() {
    if (frame !== null) return;
    frame = requestAnimationFrame(() => { frame = null; position(); });
  }
  function update(state, playerId) {
    if (!panel) return;
    const mine = state?.players?.find(player => player.id === playerId);
    const waits = mine?.declared_ready && Array.isArray(state.listening_waits)
      ? [...new Set(state.listening_waits.filter(valid))] : [];
    const key = JSON.stringify([state?.room_id,state?.round_number,playerId,waits]);
    panel.hidden = waits.length === 0;
    if (key !== signature) {
      signature = key; panel.replaceChildren();
      for (const tile of waits) {
        const element = options.makeTile(tile);
        element.setAttribute('tabindex', '0');
        element.setAttribute('aria-label', `所听牌 ${options.tileName?.(tile) || tile}`);
        panel.append(element);
      }
    }
    position(); schedule();
  }
  function init(settings = {}) {
    if (panel) return;
    options = settings; avatar = document.querySelector('#area-bottom .self-avatar');
    if (!avatar || !options.makeTile) return;
    panel = document.createElement('aside'); panel.id = 'listening-tiles'; panel.hidden = true;
    panel.setAttribute('aria-label', '我已报听的牌');
    document.body.append(panel);
    globalThis.RiverInspect?.attachListening(panel);
    window.addEventListener('resize', schedule);
    if (typeof MutationObserver !== 'undefined') new MutationObserver(schedule).observe(document.body,
      {attributes:true,subtree:true,attributeFilter:['class','hidden']});
  }
  globalThis.ListeningTiles = {init,update,reposition:schedule};
})();
