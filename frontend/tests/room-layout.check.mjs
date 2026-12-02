import { chromium } from 'playwright';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';

const root = new URL('../', import.meta.url);
const output = join(tmpdir(), 'mahjong-room-preparation-qa');
await mkdir(output, { recursive:true });
const browser = await chromium.launch({executablePath:'C:/Users/Administrator/AppData/Local/Google/Chrome/Bin/chrome.exe',headless:true});
const checks=[];
try {
  for (const [width,height] of [[1440,805],[1366,768],[844,390],[667,375],[844,320],[667,320]]) {
    const page=await browser.newPage({viewport:{width,height},permissions:['clipboard-read','clipboard-write']});
    let room={id:'room-compact',name:'今晚一起打麻将',host_id:'host',status:'waiting',match_complete:false,settings:{circles:8,starting_score:1000},seats:['host',null,null,null].map((id,index)=>({index,player_id:id,occupied:!!id,is_ai:false,display_name:id?'测试房主':null}))};
    await page.addInitScript(()=>localStorage.setItem('mahjong_player_id','host'));
    await page.route('http://localhost:8768/**',async route=>{
      const path=new URL(route.request().url()).pathname;
      if(path==='/api/network-info') return route.fulfill({json:{preferred_url:'http://192.168.1.20:8768',lan_urls:['http://192.168.1.20:8768'],status:'available'}});
      if(path.startsWith('/api/')) {
        if(route.request().method()==='PATCH') {
          const body=route.request().postDataJSON();
          if(path.endsWith('/settings')) room.settings={...room.settings,...Object.fromEntries(Object.entries(body).filter(([key])=>key!=='player_id'))};
          if(path.endsWith('/players/name')) room.seats[0].display_name=body.display_name;
        }
        return route.fulfill({json:room});
      }
      const file=path==='/'?'room.html':path.slice(1);
      return route.fulfill({body:await readFile(new URL(file,root)),contentType:file.endsWith('.css')?'text/css':file.endsWith('.js')?'text/javascript':'text/html'});
    });
    await page.goto('http://localhost:8768/room.html?room=room-compact');
    await page.locator('#room-content').waitFor({state:'visible'});
    await page.locator('#room-starting-score').fill('54321');
    await page.waitForTimeout(1100);
    assert.equal(await page.locator('#room-starting-score').inputValue(),'54321','poll preserves score draft');
    await page.locator('#room-starting-score').press('Enter');
    await page.waitForFunction(()=>document.querySelector('#room-starting-score').disabled===false);
    assert.equal(room.settings.starting_score,54321);
    assert.equal(room.settings.circles,8);
    await page.locator('#player-name').fill('新的昵称');
    await page.waitForTimeout(1100);
    assert.equal(await page.locator('#player-name').inputValue(),'新的昵称','poll preserves nickname draft');
    await page.locator('#save-player-name').click();
    await page.waitForFunction(()=>document.querySelector('#save-player-name').textContent==='已保存');
    assert.equal(room.seats[0].display_name,'新的昵称');
    await page.locator('#copy-invite').click();
    await page.waitForFunction(()=>document.querySelector('#invite-feedback').textContent.length>0);
    await page.evaluate(()=>{ document.querySelector('#room-error').hidden=false; document.querySelector('#room-error').textContent='起始积分须为 0～1000000 的整数。'; });
    const geometry=await page.evaluate(()=>{
      const selectors=['.room-topbar','.room-heading','#room-content','#room-start-panel','.room-footer','#room-starting-score','#room-circles','#copy-invite','#fill-bots','#start-game','#player-name','#save-player-name','#local-link-note','#invite-feedback','#room-error'];
      const boxes=Object.fromEntries(selectors.map(selector=>{const r=document.querySelector(selector).getBoundingClientRect();return [selector,{x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom}]}));
      const buttons=[...document.querySelectorAll('button,input,select')].filter(el=>el.getClientRects().length).map(el=>{const r=el.getBoundingClientRect();return {id:el.id||el.textContent,x:r.x,y:r.y,right:r.right,bottom:r.bottom}});
      return {viewport:{width:innerWidth,height:innerHeight},scroll:{width:document.documentElement.scrollWidth,height:document.documentElement.scrollHeight},boxes,buttons};
    });
    await page.screenshot({path:join(output,`${width}x${height}.png`),fullPage:true});
    assert.ok(geometry.scroll.height<=height,`${width}x${height} page scroll height ${geometry.scroll.height}`);
    assert.ok(geometry.scroll.width<=width,`${width}x${height} page scroll width ${geometry.scroll.width}`);
    for(const box of [...Object.values(geometry.boxes),...geometry.buttons]) assert.ok(box.x>=0&&box.y>=0&&box.right<=width&&box.bottom<=height,`${width}x${height} offscreen ${JSON.stringify(box)}`);
    checks.push(geometry);
    await page.close();
  }
} finally { await writeFile(join(output,'checks.json'),JSON.stringify(checks,null,2)); await browser.close(); }
console.log(JSON.stringify({passed:checks.length,output}));
