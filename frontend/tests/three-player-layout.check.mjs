// Offline browser checks: every response and game state is a fictitious fixture.
import {chromium} from 'playwright';
import {readFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';

const root=new URL('../',import.meta.url);
const output=join(tmpdir(),'mahjong-three-player-ui-qa');
await mkdir(output,{recursive:true});
const origin='http://localhost:18868';
const browser=await chromium.launch({executablePath:'C:/Users/Administrator/AppData/Local/Google/Chrome/Bin/chrome.exe',headless:true});
let checked=0;
async function assets(route) {
  const url=new URL(route.request().url());
  if(url.origin!==origin) return route.abort();
  if(url.pathname==='/favicon.ico') return route.fulfill({status:204});
  const file=url.pathname.slice(1);
  const contentType=file.endsWith('.css')?'text/css':file.endsWith('.js')?'text/javascript':file.endsWith('.svg')?'image/svg+xml':'text/html';
  return route.fulfill({body:await readFile(new URL(file,root)),contentType});
}
function prepared(ids=['guest',null,'host','friend']) {
  return {id:'fixture',name:'三人好友局',host_id:'host',status:'waiting',seat_count:ids.length,max_players:ids.length,
    settings:{circles:4,starting_score:0},preparation_required_ids:ids.filter(id=>id&&id!=='host'),preparation_ready_ids:[],
    seats:ids.map((id,index)=>({index,player_id:id,occupied:!!id,is_ai:false,display_name:{guest:'手机牌友',host:'房主',friend:'另一位牌友'}[id]}))};
}
const hand=['BAMBOO_1','BAMBOO_2','BAMBOO_3','BAMBOO_7','BAMBOO_8','BAMBOO_9','CIRCLES_1','CIRCLES_2','CIRCLES_3','CHARACTERS_6','CHARACTERS_7','RED','RED'];
function board(viewer) {
  return {room_id:'fixture',phase:'claiming',round_number:1,current_turn:2,dealer_idx:1,wall_remaining:91,
    players:Array.from({length:3},(_,index)=>({id:index===viewer?'me':`other${index}`,index,display_name:index===viewer?'我':`牌友${index+1}`,
      hand:index===viewer?{tiles:hand,count:13}:{hidden:true,count:10,tiles:[]},
      melds:index===viewer?[]:[Array(3).fill(['CIRCLES_5','GREEN','WHITE'][index])],meld_sources:index===viewer?[]:[{kind:'pung',from_player:(index+2)%3,called_tile:['CIRCLES_5','GREEN','WHITE'][index]}],eggs:[],declared_ready:false})),
    cumulative_scores:{me:0,other0:0,other1:0,other2:0},side_payments:{},discards:[['EAST','CIRCLES_8'],['SOUTH','BAMBOO_5'],['WEST','CHARACTERS_9']],
    last_discard:'CHARACTERS_9',last_discard_player:2,available_actions:[],self_controls:{skip_chow:false,skip_pung:false,skip_kong:false,auto_play:false},
    treasure:{expired_tiles:[],indicator_count:0,active_tile:null}};
}
try {
  for(const [width,height] of [[1440,805],[932,430],[844,390],[740,360],[667,320]]) {
    const page=await browser.newPage({viewport:{width,height}});const errors=[];page.on('pageerror',error=>errors.push(error.message));
    let room=prepared();
    await page.addInitScript(()=>localStorage.setItem('mahjong_player_id','host'));
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.pathname==='/api/network-info') return route.fulfill({json:{preferred_url:'http://192.168.1.20:8768',lan_urls:['http://192.168.1.20:8768'],status:'available'}});
      if(url.pathname.startsWith('/api/rooms/fixture')) {
        const request=route.request();
        if(request.method()==='PATCH') {
          const body=request.postDataJSON();
          if(body.seat_count===3) room=prepared(['guest','friend','host']);
          if(body.seat_count===4) room=prepared(['guest','friend','host',null]);
        }
        if(request.method()==='DELETE') {room=prepared(['guest',null,'host']);}
        return route.fulfill({json:room});
      }
      return assets(route);
    });
    await page.goto(`${origin}/room.html?room=fixture`);
    await page.locator('.seat-close').click();
    await page.waitForFunction(()=>document.querySelector('#seat-count').textContent==='3 / 3');
    assert.equal(await page.locator('.seat-card').count(),4);
    assert.equal(await page.locator('.seat-card[data-seat="1"] .seat-name').textContent(),'另一位牌友');
    assert.equal(await page.locator('#room-starting-score').inputValue(),'0');
    assert.equal(await page.locator('.seat-card[data-seat="3"] .seat-name').textContent(),'北位已关闭');
    const geometry=await page.evaluate(()=>({width:document.documentElement.scrollWidth,height:document.documentElement.scrollHeight,
      outside:[...document.querySelectorAll('button,input,select')].filter(el=>el.getClientRects().length).filter(el=>{const r=el.getBoundingClientRect();return r.x<0||r.y<0||r.right>innerWidth||r.bottom>innerHeight;}).map(el=>el.textContent)}));
    assert.ok(geometry.width<=width&&geometry.height<=height,JSON.stringify({width,height,geometry}));assert.deepEqual(geometry.outside,[]);
    await page.screenshot({path:join(output,`room-${width}x${height}.png`)});
    await page.locator('.restore-seat').click();await page.waitForFunction(()=>document.querySelector('#seat-count').textContent==='3 / 4');
    await page.locator('.seat-close').click();await page.waitForFunction(()=>document.querySelector('#seat-count').textContent==='3 / 3');
    await page.locator('.seat-card[data-seat="1"] .remove').click();await page.waitForFunction(()=>document.querySelector('#seat-count').textContent==='2 / 3');
    assert.deepEqual(errors,[]);await page.close();checked++;
    for(const viewer of [0,1,2]) {
      const game=await browser.newPage({viewport:{width,height}});const errors=[];game.on('pageerror',error=>{if(!errors.length)console.error(error.stack);errors.push(error.message);});
      await game.route('**/*',assets);
      await game.addInitScript(()=>{class FakeSocket {static OPEN=1;readyState=1;constructor(){setTimeout(()=>this.onopen?.(),0);}send(){}close(){}}window.WebSocket=FakeSocket;});
      await game.goto(`${origin}/game.html?room=fixture&player=me`);
      assert.equal(await game.locator('#lotus-loading').isVisible(),true,'show neutral loading screen before state/3D readiness');
      assert.equal(await game.locator('.board-wrapper').evaluate(el=>getComputedStyle(el).visibility),'hidden','never flash old blue table');
      const four=board(viewer);four.players.push({id:'fourth',index:3,hand:{hidden:true,count:13,tiles:[]},melds:[],eggs:[]});four.discards.push(['NORTH']);
      await game.evaluate(state=>handleGameState(state),four);
      await game.waitForFunction(()=>document.body.classList.contains('lotus-native-ready'));
      await game.waitForFunction(()=>!document.body.classList.contains('lotus-loading'));
      assert.equal(await game.locator('#lotus-loading').isVisible(),false);
      assert.equal(await game.locator('#top-strip').isVisible(),true);
      four.discards=Array.from({length:4},()=>Array.from({length:18},(_,i)=>['EAST','SOUTH','WEST','NORTH'][i%4]));
      await game.evaluate(state=>handleGameState(state),four);
      const rivers=await game.locator('.discard-pile').evaluateAll(nodes=>nodes.filter(n=>n.getClientRects().length).map(n=>{const r=n.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom};}));
      for(let a=0;a<rivers.length;a++)for(let b=a+1;b<rivers.length;b++){
        const x=Math.min(rivers[a].right,rivers[b].right)-Math.max(rivers[a].left,rivers[b].left);
        const y=Math.min(rivers[a].bottom,rivers[b].bottom)-Math.max(rivers[a].top,rivers[b].top);
        assert.ok(x<=0||y<=0,'full rivers must not overlap at corners');
      }
      if(viewer===0) await game.screenshot({path:join(output,`four-player-${width}x${height}.png`)});
      await game.evaluate(state=>handleGameState(state),board(viewer));
      assert.equal(await game.locator('#top-strip').isVisible(),false);assert.equal(await game.locator('#area-top').isVisible(),false);
      assert.equal(await game.locator('#score-top').isVisible(),false);assert.equal(await game.locator('#wind-top').isVisible(),false);
      assert.equal(await game.locator('#top-hand .tile').count(),0);assert.equal(await game.locator('#top-melds .tile').count(),0);
      assert.equal(await game.locator('#discard-pile-3').isVisible(),false);
      for(let index=0;index<3;index++) {
        const position=['bottom','right','left'][(index-viewer+3)%3];
        assert.equal(await game.locator(`#discard-pile-${index}`).evaluate(el=>el.parentElement.dataset.seat),position);
      }
      const expectedUpper=(viewer+2)%3;
      assert.match(await game.locator('#left-label').textContent(),new RegExp(`牌友${expectedUpper+1}`));
      assert.equal(await game.locator('#left-hand .tile-back').count(),10);
      assert.equal(await game.locator('#left-melds .meld-group').getAttribute('data-source-direction'),'upper');
      if(viewer===0 && width===844) {
        await game.locator('#my-hand > .tile').first().dispatchEvent('pointerdown',{pointerType:'touch',pointerId:77,clientX:80,clientY:330,bubbles:true});
        await game.waitForFunction(()=>document.querySelector('#river-inspect-tip')?.hidden===false);
        assert.equal(await game.locator('.touch-hover-tip').count(),0,'tile long press must not cover remaining counts with a title bubble');
        await game.locator('#my-hand > .tile').first().dispatchEvent('pointerup',{pointerType:'touch',pointerId:77,bubbles:true});
        assert.equal(await game.locator('#river-inspect-tip').isVisible(),false,'release closes touch preview');
        await game.evaluate(()=>{
          const button=document.createElement('button');button.id='longpress-fixture';button.title='测试说明';button.textContent='测试';
          window.fixtureClicks=0;button.onclick=()=>window.fixtureClicks++;document.body.append(button);
        });
        const preview=game.locator('#longpress-fixture');
        await preview.dispatchEvent('pointerdown',{pointerType:'touch',pointerId:78,clientX:10,clientY:10,bubbles:true});
        await game.waitForSelector('.touch-hover-tip');
        await preview.dispatchEvent('pointerup',{pointerType:'touch',pointerId:78,bubbles:true});
        await preview.dispatchEvent('click',{bubbles:true,cancelable:true});
        assert.equal(await game.evaluate(()=>window.fixtureClicks),0,'long press cannot confirm');
        assert.equal(await game.locator('.touch-hover-tip').count(),0);
        await preview.evaluate(el=>el.remove());
      }
      // Public discards fly from each seat, then leave exactly one river tile.
      const animated=board(viewer);
      for(let index=0;index<3;index++) {
        animated.last_discard='RED';animated.last_discard_player=index;
        animated.discards[index].push('RED');
        await game.evaluate(state=>handleGameState(state),animated);
        assert.equal(await game.locator('.discard-flight').count(),0,'native scene owns the single discard animation');
        await game.waitForFunction(()=>!document.querySelector('.discard-flight'));
        assert.equal(await game.locator(`#discard-pile-${index} > .tile:last-child`).evaluate(el=>el.style.opacity),'');
        await game.evaluate(state=>handleGameState(state),animated);
        assert.equal(await game.locator('.discard-flight').count(),0,'same snapshot must not replay');
      }
      const viewport=await game.evaluate(()=>({width:document.documentElement.scrollWidth,height:document.documentElement.scrollHeight}));
      assert.ok(viewport.width<=width&&viewport.height<=height,JSON.stringify({width,height,viewport}));
      const handBounds=await game.locator('#my-hand > .tile').evaluateAll(tiles=>tiles.map(tile=>{const r=tile.getBoundingClientRect();return {left:r.left,right:r.right,bottom:r.bottom};}));
      assert.ok(handBounds.every(r=>r.left>=0&&r.right<=width&&r.bottom<=height),'hand remains reachable');
      if(viewer===0) await game.screenshot({path:join(output,`board-${width}x${height}.png`)});
      if(viewer===0){
        const eggs=board(viewer);
        eggs.players.forEach(player=>{
          player.eggs=[{kind:'wind',tiles:['EAST','SOUTH','WEST','NORTH','EAST','NORTH']},{kind:'dragon',tiles:['RED','GREEN','WHITE']}];
          player.melds=[['CIRCLES_9','CIRCLES_9','CIRCLES_9']];
          player.hand=player.id==='me'?{tiles:['EAST','BAMBOO_2','CIRCLES_3','CHARACTERS_4'],count:4}:{hidden:true,tiles:[],count:4};
        });
        await game.evaluate(state=>handleGameState(state),eggs);
        await game.waitForFunction(()=>document.body.classList.contains('lotus-native-ready'));
        assert.equal(await game.locator('#my-eggs .egg-meld').count(),2);
        assert.equal(await game.locator('#my-melds .egg-meld').count(),0);
        await game.locator('#my-hand > .tile[data-tile="EAST"]').dispatchEvent('pointerover',{pointerType:'mouse',bubbles:true});
        assert.ok(await game.locator('.lotus-egg-zone .river-inspect-match').count()>=3,'egg zones participate in hover highlights');
        assert.equal(await game.locator('#river-inspect-tip').isVisible(),true);
        await game.screenshot({path:join(output,`lotus-eggs-${width}x${height}.png`)});
        eggs.players[0].declared_ready=true;eggs.listening_waits=['BAMBOO_3','CIRCLES_3'];
        await game.evaluate(state=>handleGameState(state),eggs);
        await game.waitForFunction(()=>window.LotusBridge?.eggAnchor && !document.querySelector('#listening-tiles').hidden);
        await game.waitForFunction(()=>document.querySelector('#listening-tiles').getBoundingClientRect().width>0);
        const below=await game.locator('#listening-tiles').boundingBox();
        const anchor=await game.evaluate(()=>window.LotusBridge.eggAnchor);
        assert.ok(below.y>=0&&below.y+below.height<=height,'waits remain on screen when the egg row is at the bottom edge');
        await game.screenshot({path:join(output,`lotus-waits-${width}x${height}.png`)});
        if(width<=932){
          await game.evaluate(state=>{
            state.phase='ended';state.winner='me';state.winning_tile='EAST';state.win_type='自摸';state.win_ron=false;
            RoundResult.show(state,{winner_id:'me',winning_tile:'EAST',win_type:'自摸',han_total:2,chip_changes:{me:6,other1:-3,other2:-3}},{playerId:'me',makeTileEl});
          },eggs);
          await game.waitForFunction(()=>[...document.querySelectorAll('.round-result-dialog .tile-img')].every(img=>img.complete&&img.naturalWidth>0));
          const tiles=await game.locator('.round-fixed[data-group-type="eggs"] .tile').evaluateAll(nodes=>nodes.map(el=>{const r=el.getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width};}));
          assert.equal(tiles.length,9);
          assert.ok(tiles.every(r=>r.width>0&&r.x>=0&&r.right<=width));
          for(let i=0;i<tiles.length;i++)for(let j=i+1;j<tiles.length;j++)assert.ok(Math.min(tiles[i].right,tiles[j].right)-Math.max(tiles[i].x,tiles[j].x)<1,'all egg faces visible without stacking');
          await game.screenshot({path:join(output,`mobile-settlement-${width}x${height}.png`)});
        }
      }
      assert.deepEqual(errors,[]);await game.close();checked++;
    }
  }
} finally {await browser.close();}
console.log(JSON.stringify({checked,output}));
