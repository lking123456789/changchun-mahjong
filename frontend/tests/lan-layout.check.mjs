import {chromium} from 'playwright';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';

const frontend=new URL('../',import.meta.url);
const output=join(tmpdir(),'mahjong-lan-access-qa');
await mkdir(output,{recursive:true});
const browser=await chromium.launch({executablePath:'C:/Users/Administrator/AppData/Local/Google/Chrome/Bin/chrome.exe',headless:true});
const checks=[];
const network={preferred_url:'http://192.168.30.155:8768',lan_urls:['http://192.168.30.155:8768'],status:'available'};
const room={id:'lan-test',name:'同 Wi-Fi 好友局',host_id:'host',status:'waiting',match_complete:false,settings:{circles:4,starting_score:1000},preparation_required_ids:['friend'],preparation_ready_ids:[],seats:['host','friend','ai_player_2','ai_player_3'].map((id,index)=>({index,player_id:id,occupied:true,is_ai:index>1,display_name:['房主','朋友','电脑 3','电脑 4'][index]}))};
async function openPage(width,height,scenario,kind='room',origin='http://127.0.0.1:8768') {
  const page=await browser.newPage({viewport:{width,height}});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{
    localStorage.setItem('mahjong_player_id','host');
    // Force the actual mobile HTTP clipboard path without granting secure-context permissions.
    Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true});
  });
  await page.route('**/*',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/api/network-info') {
      if(scenario==='unavailable') return route.fulfill({status:503,json:{detail:'test'}});
      const info=scenario==='multiple'?{...network,lan_urls:[...network.lan_urls,'http://10.8.0.2:8768']}:network;
      return route.fulfill({json:info});
    }
    if(path==='/api/rooms') return route.fulfill({json:[]});
    if(path.startsWith('/api/rooms/')) return route.fulfill({json:room});
    const file=path==='/'?'index.html':path.slice(1);
    return route.fulfill({body:await readFile(new URL(file,frontend)),contentType:file.endsWith('.css')?'text/css':file.endsWith('.js')?'text/javascript':file.endsWith('.svg')?'image/svg+xml':'text/html'});
  });
  await page.goto(`${origin}/${kind==='room'?'room.html?room=lan-test':'index.html'}`);
  await page.waitForFunction(()=>!document.querySelector('[data-lan-feedback]').textContent.includes('正在'));
  if(kind==='room') await page.locator('#room-content').waitFor({state:'visible'});
  return {page,errors};
}
try {
  for(const [width,height] of [[1440,805],[1366,768],[844,390],[667,375],[844,320],[667,320]]) {
    for(const scenario of ['single','multiple','unavailable']) {
      const {page,errors}=await openPage(width,height,scenario);
      const link=page.locator('[data-lan-link]');
      if(scenario==='unavailable') {
        assert.equal(await link.inputValue(),'');
        assert.equal(await page.locator('[data-lan-copy]').isDisabled(),true);
        assert.equal(await page.locator('[data-lan-manual]').isVisible(),true);
      } else {
        assert.equal(await link.inputValue(),`${network.preferred_url}/room.html?room=lan-test`);
        if(scenario==='multiple') {
          await page.locator('[data-lan-select]').selectOption('http://10.8.0.2:8768');
          assert.equal(await link.inputValue(),'http://10.8.0.2:8768/room.html?room=lan-test');
        }
        await page.locator('[data-lan-copy]').click();
        assert.match(await page.locator('[data-lan-feedback]').textContent(),/已复制|已选中/);
      }
      assert.match(page.url(),/^http:\/\/127\.0\.0\.1:8768\//,'current host identity stays on its original origin');
      assert.equal(await page.evaluate(()=>localStorage.getItem('mahjong_player_id')),'host');
      const geometry=await page.evaluate(()=>({scroll:{width:document.documentElement.scrollWidth,height:document.documentElement.scrollHeight},controls:[...document.querySelectorAll('button,input,select')].filter(el=>el.getClientRects().length).map(el=>{const r=el.getBoundingClientRect();return {id:el.id||el.getAttribute('aria-label')||el.textContent,x:r.x,y:r.y,right:r.right,bottom:r.bottom};})}));
      await page.screenshot({path:join(output,`${width}x${height}-${scenario}.png`),fullPage:true});
      assert.ok(geometry.scroll.height<=height,`${width}x${height} ${scenario}: scroll height ${geometry.scroll.height}`);
      assert.ok(geometry.scroll.width<=width,`${width}x${height} ${scenario}: scroll width ${geometry.scroll.width}`);
      for(const box of geometry.controls) assert.ok(box.x>=0&&box.y>=0&&box.right<=width&&box.bottom<=height,`${width}x${height} ${scenario}: ${JSON.stringify(box)}`);
      assert.deepEqual(errors,[]);
      checks.push({width,height,scenario,...geometry});
      await page.close();
    }
  }
  for(const [kind,origin] of [['lobby','http://127.0.0.1:8768'],['room','http://192.168.30.155:8768'],['lobby','http://192.168.30.155:8768']]) {
    const {page,errors}=await openPage(844,390,'single',kind,origin);
    assert.equal(await page.locator('[data-lan-link]').inputValue(),`${network.preferred_url}/${kind==='room'?'room.html?room=lan-test':''}`);
    assert.deepEqual(errors,[]);
    await page.screenshot({path:join(output,`${kind}-${origin.includes('127.')?'local':'lan'}.png`),fullPage:true});
    checks.push({kind,origin});
    await page.close();
  }
} finally {
  await writeFile(join(output,'checks.json'),JSON.stringify(checks,null,2));
  await browser.close();
}
console.log(JSON.stringify({passed:checks.length,output}));
