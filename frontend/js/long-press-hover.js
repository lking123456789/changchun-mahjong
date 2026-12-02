/* Touch previews share the mouse handlers, never their click/confirm handlers. */
(function () {
  const selector = '#my-hand > .tile, #listening-tiles > .tile, .hand-condition, #btn-ready, #btn-kong, .claim-action, .claim-combination, [title]';
  let gesture = null, suppressUntil = 0, suppressed = null, tip = null;
  function mouse(target, type, bubbles) {
    target.dispatchEvent(new PointerEvent(type, {bubbles, pointerType:'mouse', buttons:0, relatedTarget:null}));
  }
  function close() {
    if (!gesture) return;
    clearTimeout(gesture.timer);
    if (gesture.active) {
      mouse(gesture.target,'pointerout',true);
      mouse(gesture.target,'pointerleave',false);
      gesture.target.classList.remove('touch-hovering');
      tip?.remove(); tip = null;
    }
    gesture = null;
  }
  document.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'touch') return;
    if (gesture) { close(); return; } // Multi-touch is never a preview.
    const target = event.target.closest?.(selector);
    if (!target || target.disabled) return;
    const current = {target, id:event.pointerId, x:event.clientX, y:event.clientY, active:false};
    gesture = current;
    current.timer = setTimeout(() => {
      if (gesture !== current || !target.isConnected) return close();
      current.active = true;
      suppressed = target; suppressUntil = Date.now() + 1500;
      // Cancel the tile's double-tap bookkeeping before opening a preview.
      target.dispatchEvent(new Event('touchcancel', {bubbles:true}));
      target.classList.add('touch-hovering');
      mouse(target,'pointerover',true);
      mouse(target,'pointerenter',false);
      // Tile/wait previews already include the tile and remaining count. A second
      // native-title bubble would cover that information on a small screen.
      if (target.title && !target.matches('.tile,.hand-condition,#btn-ready,.claim-action,.claim-combination')) {
        tip=document.createElement('aside');tip.className='touch-hover-tip';tip.textContent=target.title;
        tip.setAttribute('role','tooltip');document.body.append(tip);
        const box=target.getBoundingClientRect(), size=tip.getBoundingClientRect();
        tip.style.left=`${Math.max(8,Math.min(innerWidth-size.width-8,box.left))}px`;
        tip.style.top=`${Math.max(8,box.top-size.height-10)}px`;
      }
    },450);
  },true);
  document.addEventListener('pointermove', event => {
    if(gesture && event.pointerId===gesture.id && Math.hypot(event.clientX-gesture.x,event.clientY-gesture.y)>12) close();
  },true);
  const finish = event => {
    if(!gesture || event.pointerId!==gesture.id)return;
    if(gesture.active){suppressUntil=Date.now()+850;event.preventDefault();}
    close();
  };
  document.addEventListener('pointerup',finish,{capture:true,passive:false});
  document.addEventListener('pointercancel',finish,true);
  for(const name of ['touchend','click','dblclick','contextmenu']) {
    document.addEventListener(name,event=>{
      if((gesture?.active || Date.now()<suppressUntil) && suppressed && (suppressed.contains(event.target) || event.target.contains?.(suppressed))){
        event.preventDefault();event.stopImmediatePropagation();
      }
    },{capture:true,passive:false});
  }
  window.addEventListener('blur',close);
  window.addEventListener('resize',close);
  document.addEventListener('scroll',close,true);
  document.addEventListener('visibilitychange',close);
  new MutationObserver(()=>{if(gesture && (!gesture.target.isConnected || gesture.target.disabled))close();})
    .observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['disabled']});
})();
