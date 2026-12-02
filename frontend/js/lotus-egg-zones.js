(function(){
  const positions={my:'bottom',top:'top',left:'left',right:'right'};
  function zone(container){
    const key=container.id?.replace('-melds','');
    if(!positions[key])return null;
    let root=document.getElementById(`${key}-eggs`);
    if(!root){
      root=document.createElement('div');root.id=`${key}-eggs`;root.className='lotus-egg-zone';
      root.dataset.seat=positions[key];root.setAttribute('aria-label',`${key==='my'?'我的':'该玩家的'}下蛋区`);
      document.querySelector('.board-wrapper').append(root);
    }
    return root;
  }
  function update(state,viewer){
    const count=state.players.length;
    const used=new Set(state.players.map((_,i)=>(count===3?['bottom','right','left']:['bottom','right','top','left'])[(i-viewer+count)%count]));
    document.querySelectorAll('.lotus-egg-zone').forEach(root=>{root.hidden=!used.has(root.dataset.seat);if(root.hidden)root.replaceChildren();});
  }
  globalThis.LotusEggZones={zone,update};
})();
