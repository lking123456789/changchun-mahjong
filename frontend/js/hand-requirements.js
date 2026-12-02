/* Read-only, recipient-specific progress toward the Changchun hand conditions. */
(function () {
  const keys = ['listening','three_suits','terminals','pung'];
  const labels = {three_suits:'三门',terminals:'幺九',pung:'刻字'};
  let panel, tip, active = null, pinned = false, latest = null, frame = null;
  const entries = {};
  const isActive = phase => ['drawing','discarding','claiming','winning'].includes(phase);
  const valid = value => value && keys.every(key => value[key] && typeof value[key].met === 'boolean'
    && typeof value[key].label === 'string' && typeof value[key].description === 'string');
  function visible(node) {
    if (!node || node.hidden || node.closest('[hidden],.hidden')) return false;
    const style = getComputedStyle(node);
    return style.visibility !== 'hidden' && style.display !== 'none';
  }
  function overlap(a,b) {
    return Math.max(0,Math.min(a.left+a.width,b.right)-Math.max(a.left,b.left))
      * Math.max(0,Math.min(a.top+a.height,b.bottom)-Math.max(a.top,b.top));
  }
  function positionTip() {
    if (!active || tip.hidden) return;
    const box=entries[active].getBoundingClientRect(), size=tip.getBoundingClientRect();
    tip.style.left=`${Math.max(8,Math.min(innerWidth-size.width-8,box.left))}px`;
    const above=Math.min(box.top,panel.getBoundingClientRect().top)-size.height-7;
    tip.style.top=`${Math.max(8,Math.min(innerHeight-size.height-8,above>=8?above:box.bottom+7))}px`;
  }
  function position() {
    if (!panel || panel.hidden) return;
    const controls=document.getElementById('player-controls');
    if (!visible(controls)) {panel.style.visibility='hidden';return;}
    panel.style.visibility='';
    const anchor=controls.getBoundingClientRect();
    // Fixed companion column: no obstacle search or per-state repositioning.
    const style=getComputedStyle(controls);
    panel.dataset.compact='false';
    panel.style.width=`${anchor.width}px`;
    panel.style.height=`${anchor.height}px`;
    panel.style.left=`${anchor.right+6}px`;
    panel.style.top=`${anchor.top}px`;
    panel.style.padding=style.padding || '4px';
    panel.style.gap=style.gap || '5px';
    positionTip();
  }
  function schedule() {if(frame!==null)return;frame=requestAnimationFrame(()=>{frame=null;position();});}
  function dismiss() {
    if(active) entries[active].removeAttribute('aria-describedby');
    active=null;pinned=false;if(tip)tip.hidden=true;
  }
  function explain(key,pin=false) {
    if(panel.hidden||!latest)return;
    if(active)entries[active].removeAttribute('aria-describedby');
    active=key;pinned=pin;tip.textContent=latest[key].description;tip.hidden=false;
    entries[key].setAttribute('aria-describedby','hand-requirements-tip');positionTip();
  }
  function update(state,playerId) {
    if(!panel)return;
    const mine=state?.players?.some(player=>player.id===playerId&&!String(player.id).startsWith('ai_player_'));
    latest=mine&&isActive(state.phase)&&valid(state.hand_requirements)?state.hand_requirements:null;
    panel.hidden=!latest;
    if(!latest){dismiss();return;}
    for(const key of keys){
      const item=latest[key],button=entries[key];
      button.textContent=labels[key]||item.label;
      button.classList.toggle('is-met',item.met);
      button.setAttribute('aria-label',`${button.textContent}，${item.met?'已满足':'未满足'}。${item.description}`);
    }
    if(active){tip.textContent=latest[active].description;positionTip();}
    position();schedule();
  }
  function disconnected(){latest=null;if(panel)panel.hidden=true;dismiss();}
  function init() {
    if(panel)return;
    panel=document.createElement('aside');panel.id='hand-requirements';panel.hidden=true;
    panel.setAttribute('aria-label','我的胡牌条件');
    tip=document.createElement('aside');tip.id='hand-requirements-tip';tip.hidden=true;tip.setAttribute('role','tooltip');
    for(const key of keys){
      const button=document.createElement('button');button.type='button';button.className='hand-condition';button.dataset.requirement=key;
      button.addEventListener('pointerenter',event=>{if(['mouse','pen'].includes(event.pointerType)&&!event.buttons)explain(key);});
      button.addEventListener('pointerleave',()=>{if(active===key&&!pinned)dismiss();});
      button.addEventListener('focus',()=>explain(key));
      button.addEventListener('blur',()=>{if(active===key&&!pinned)dismiss();});
      button.addEventListener('click',()=>{if(active===key&&pinned)dismiss();else explain(key,true);});
      entries[key]=button;panel.append(button);
    }
    document.body.append(panel,tip);
    document.addEventListener('click',event=>{if(active&&!panel.contains(event.target))dismiss();});
    document.addEventListener('keydown',event=>{if(event.key==='Escape')dismiss();});
    window.addEventListener('resize',()=>{dismiss();schedule();});
    if(typeof MutationObserver!=='undefined')new MutationObserver(schedule).observe(document.body,
      {attributes:true,subtree:true,attributeFilter:['hidden','class']});
  }
  globalThis.HandRequirements={init,update,disconnected};
})();
