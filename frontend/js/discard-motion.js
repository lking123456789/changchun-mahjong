/* Animate public discards only; reconnect snapshots never replay old moves. */
(function () {
  let active = null;
  function clear() { active?.(); active = null; }
  function capture(previous, next, viewer) {
    clear();
    if (document.body.classList.contains('lotus-native-ready')) return null;
    if (!previous || previous.round_number !== next.round_number || next.phase === 'ended'
        || matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
    const index = next.last_discard_player;
    if (!Number.isInteger(index) || !next.last_discard) return null;
    const before = previous.discards?.[index] || [];
    const after = next.discards?.[index] || [];
    if (after.length !== before.length + 1 || !before.every((t,i) => t === after[i])) return null;
    const count = next.players.length;
    const relative = (index - viewer + count) % count;
    const position = (count === 3 ? ['bottom','right','left'] : ['bottom','right','top','left'])[relative];
    const hand = document.getElementById(position === 'bottom' ? 'my-hand' : `${position}-hand`);
    const tiles = [...(hand?.querySelectorAll('.tile') || [])];
    const source = position === 'bottom'
      ? tiles.find(t => t.classList.contains('selected') && t.dataset.tile === next.last_discard)
        || tiles.find(t => t.dataset.tile === next.last_discard)
      : tiles.at(-1);
    return source ? { index, position, source: source.getBoundingClientRect() } : null;
  }
  function play(move) {
    if (!move) return;
    const target = document.querySelector(`#discard-pile-${move.index} > .tile:last-child`);
    if (!target || !target.animate) return;
    const end = target.getBoundingClientRect();
    if (!end.width || !end.height) return;
    const ghost = target.cloneNode(true);
    ghost.removeAttribute('id');
    ghost.className = 'tile discard-flight';
    ghost.setAttribute('aria-hidden','true');
    Object.assign(ghost.style, { position:'fixed', left:`${end.x}px`, top:`${end.y}px`,
      width:`${end.width}px`, height:`${end.height}px`, margin:'0', zIndex:'110', pointerEvents:'none' });
    const angle = {bottom:0,right:-90,top:180,left:90}[move.position];
    const face = ghost.querySelector('.tile-img');
    if (face) face.style.transform = `rotate(${angle}deg)`;
    document.body.append(ghost);
    const opacity = target.style.opacity;
    target.style.opacity = '0';
    const dx = move.source.x + move.source.width/2 - end.x - end.width/2;
    const dy = move.source.y + move.source.height/2 - end.y - end.height/2;
    const animation = ghost.animate([
      {transform:`translate(${dx}px,${dy}px) scale(1.35) rotate(${angle/8}deg)`,opacity:.9},
      {transform:`translate(${dx*.38}px,${dy*.38-16}px) scale(1.16)`,offset:.55},
      {transform:'translate(0,-3px) scale(1.03)',offset:.88},
      {transform:'translate(0,0) scale(1)',opacity:1}
    ], {duration:280,easing:'cubic-bezier(.2,.65,.3,1)'});
    const cleanup = () => { target.style.opacity = opacity; ghost.remove(); animation.cancel(); };
    active = cleanup;
    animation.finished.then(() => { if(active === cleanup) clear(); }).catch(()=>{});
  }
  globalThis.DiscardMotion = { capture, play, clear };
})();
