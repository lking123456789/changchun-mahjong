import {describe, it, expect, vi} from 'vitest';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('../js/lan-access.js', import.meta.url), 'utf8');
function environment(origin = 'http://127.0.0.1:8768') {
  function node() {
    return {value:'',textContent:'',hidden:false,disabled:false,children:[],events:{},attributes:{},
      addEventListener(name, fn) { this.events[name] = fn; },
      setAttribute(name, value) { this.attributes[name] = value; },
      removeAttribute(name) { delete this.attributes[name]; },
      replaceChildren(...children) { this.children = children; },
      focus:vi.fn(),select:vi.fn(),setSelectionRange:vi.fn()};
  }
  const nodes = new Map();
  const root = {querySelector(selector) { if (!nodes.has(selector)) nodes.set(selector, node()); return nodes.get(selector); }};
  const document = {createElement:node,execCommand:vi.fn(() => true)};
  const window = {location:new URL(origin)};
  const fetch = vi.fn();
  const navigator = {};
  const sessionStorage = {getItem:vi.fn(),setItem:vi.fn()};
  const sandbox = vm.createContext({document,window,URL,fetch,navigator,sessionStorage,AbortController,setTimeout:vi.fn(),clearTimeout:vi.fn()});
  vm.runInContext(code, sandbox);
  return {api:window.MahjongLan,root,nodes,document,fetch,navigator,sessionStorage};
}
const response = info => ({ok:true,json:async () => info});
const data = {preferred_url:'http://192.168.1.20:8768',lan_urls:['http://192.168.1.20:8768'],status:'available'};
const roomLink = origin => `${origin}/room.html?room=room-123`;

describe('LAN invitations', () => {
  it('uses the recommended LAN origin from localhost and never embeds a player identity', async () => {
    const env=environment(); env.fetch.mockResolvedValue(response(data));
    await env.api.mount(env.root,roomLink);
    expect(env.nodes.get('[data-lan-link]').value).toBe('http://192.168.1.20:8768/room.html?room=room-123');
    expect(env.nodes.get('[data-lan-copy]').disabled).toBe(false);
    expect(env.nodes.get('[data-lan-select]').hidden).toBe(true);
    expect(env.fetch.mock.calls[0][0]).toBe('/api/network-info');
  });

  it('preserves the current LAN origin without discovery even if another NIC is preferred', async () => {
    const env=environment('https://192.168.8.10:9443');
    await env.api.mount(env.root,roomLink);
    expect(env.nodes.get('[data-lan-link]').value).toBe('https://192.168.8.10:9443/room.html?room=room-123');
    expect(env.fetch).not.toHaveBeenCalled();
    expect(env.nodes.get('[data-lan-edit]').hidden).toBe(true);
  });

  it('offers deduplicated candidates, remembers a valid choice, and discards stale choices', async () => {
    const env=environment(); const second='http://10.0.0.5:8768';
    env.sessionStorage.getItem.mockReturnValue(second);
    env.fetch.mockResolvedValue(response({...data,lan_urls:[...data.lan_urls,second,second,'http://127.0.0.1:8768','https://example.com']}));
    await env.api.mount(env.root,roomLink);
    const select=env.nodes.get('[data-lan-select]');
    expect(select.hidden).toBe(false); expect(select.children).toHaveLength(2);
    expect(env.nodes.get('[data-lan-link]').value).toContain(second);
    select.value=data.preferred_url; select.events.change();
    expect(env.nodes.get('[data-lan-link]').value).toContain(data.preferred_url);
    expect(env.sessionStorage.setItem).toHaveBeenCalledWith('mahjong_lan_origin',data.preferred_url);
    expect(env.api.resolveOrigins(data,new URL('http://localhost:8768'),'http://192.168.99.99:8768').origin).toBe(data.preferred_url);
  });

  it.each([new Error('offline'),{ok:false,json:async()=>({})},{ok:true,json:async()=>({status:'unavailable',lan_urls:[]})}])('offers manual IP without copying localhost when discovery fails (%s)', async result => {
    const env=environment();
    if(result instanceof Error) env.fetch.mockRejectedValue(result); else env.fetch.mockResolvedValue(result);
    await env.api.mount(env.root,roomLink);
    expect(env.nodes.get('[data-lan-link]').value).toBe('');
    expect(env.nodes.get('[data-lan-copy]').disabled).toBe(true);
    expect(env.nodes.get('[data-lan-manual]').hidden).toBe(false);
    expect(env.nodes.get('[data-lan-feedback]').textContent).toContain('仍可本机玩');
    expect(env.nodes.get('[data-lan-address]').focus).not.toHaveBeenCalled();
    env.nodes.get('[data-lan-address]').value='192.168.1.8';
    env.nodes.get('[data-lan-apply]').events.click();
    expect(env.nodes.get('[data-lan-link]').value).toBe('http://192.168.1.8:8768/room.html?room=room-123');
  });

  it.each(['127.0.0.1','0.0.0.0','169.254.1.2','8.8.8.8','192.168.1.999','192.168.01.2','172.32.1.1','http://u:p@192.168.1.1','http://192.168.1.1/x','http://192.168.1.1?player=host','192.168.1.1:65536','192.168.1.1:0','javascript:alert(1)'])('rejects invalid or non-LAN manual address %s', value => {
    expect(environment().api.lanOrigin(value)).toBe(null);
  });

  it('does not overwrite a manual choice when a delayed discovery response arrives', async () => {
    const env=environment(); let finish;
    env.fetch.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
    const pending=env.api.mount(env.root,roomLink);
    env.nodes.get('[data-lan-edit]').events.click();
    env.nodes.get('[data-lan-address]').value='10.0.0.5:8769';
    env.nodes.get('[data-lan-apply]').events.click();
    finish(response(data)); await pending;
    expect(env.nodes.get('[data-lan-link]').value).toBe('http://10.0.0.5:8769/room.html?room=room-123');
  });

  it('copies on insecure HTTP without the Clipboard API and leaves manual selection if denied', async () => {
    const env=environment('http://192.168.1.20:8768');
    await env.api.mount(env.root,roomLink);
    const input=env.nodes.get('[data-lan-link]'),feedback=env.nodes.get('[data-lan-feedback]');
    expect(await env.api.copyValue(input,feedback)).toBe(true);
    expect(env.document.execCommand).toHaveBeenCalledWith('copy');
    env.document.execCommand.mockReturnValue(false);
    expect(await env.api.copyValue(input,feedback)).toBe(false);
    expect(input.select).toHaveBeenCalled(); expect(feedback.textContent).toContain('长按或右键复制');
  });
});
