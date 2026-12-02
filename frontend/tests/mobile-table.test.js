import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('../js/mobile-table.js', import.meta.url), 'utf8');

function setup({ mobile = true, portrait = true, supported = true, orientationSupported = true } = {}) {
  vi.useFakeTimers();
  const nodes = new Map();
  const documentListeners = new Map();
  const windowListeners = new Map();
  function node() {
    return { textContent: '', disabled: false, hidden: false, attributes: {}, listeners: {},
      setAttribute(name, value) { this.attributes[name] = value; },
      addEventListener(name, listener) { this.listeners[name] = listener; },
    };
  }
  for (const id of ['btn-fullscreen','btn-landscape-fullscreen','btn-dismiss-landscape',
    'landscape-hint','landscape-hint-text','mobile-view-status']) nodes.set(id, node());
  const media = { matches: mobile, addEventListener: vi.fn() };
  const portraitMedia = { matches: portrait, addEventListener: vi.fn() };
  const orientation = { unlock: vi.fn(), addEventListener: vi.fn() };
  if (orientationSupported) orientation.lock = vi.fn(async () => { portraitMedia.matches = false; });
  const document = {
    readyState: 'complete', fullscreenElement: null, fullscreenEnabled: supported,
    documentElement: {},
    getElementById: id => nodes.get(id) || null,
    addEventListener: (event, listener) => documentListeners.set(event, listener),
  };
  if (supported) document.documentElement.requestFullscreen = vi.fn(async () => {
    document.fullscreenElement = document.documentElement;
    documentListeners.get('fullscreenchange')?.();
  });
  document.exitFullscreen = vi.fn(async () => {
    document.fullscreenElement = null;
    documentListeners.get('fullscreenchange')?.();
  });
  const window = {
    screen: { orientation },
    matchMedia: query => query.includes('pointer:coarse') ? media : portraitMedia,
    addEventListener: (event, listener) => windowListeners.set(event, listener),
  };
  vm.runInNewContext(code, { document, window, setTimeout, clearTimeout });
  return { nodes, media, portraitMedia, orientation, document, windowListeners, documentListeners,
    click: id => nodes.get(id).listeners.click() };
}

afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('Mobile table fullscreen controls', () => {
  it('shows a portrait hint only on mobile and never requests fullscreen automatically', () => {
    const env = setup();
    expect(env.nodes.get('landscape-hint').hidden).toBe(false);
    expect(env.document.documentElement.requestFullscreen).not.toHaveBeenCalled();
    expect(env.orientation.lock).not.toHaveBeenCalled();
    env.media.matches = false;
    env.windowListeners.get('resize')();
    expect(env.nodes.get('landscape-hint').hidden).toBe(true);
  });

  it('requests fullscreen before locking landscape and updates its exit label', async () => {
    const env = setup();
    await env.click('btn-fullscreen');
    expect(env.document.documentElement.requestFullscreen).toHaveBeenCalledOnce();
    expect(env.orientation.lock).toHaveBeenCalledWith('landscape');
    expect(env.document.documentElement.requestFullscreen.mock.invocationCallOrder[0])
      .toBeLessThan(env.orientation.lock.mock.invocationCallOrder[0]);
    expect(env.nodes.get('btn-fullscreen').textContent).toBe('退出全屏');
    expect(env.nodes.get('landscape-hint').hidden).toBe(true);
    expect(env.nodes.get('btn-fullscreen').disabled).toBe(false);
  });

  it('gives manual rotation advice when fullscreen is unavailable', async () => {
    const env = setup({ supported: false });
    await env.click('btn-fullscreen');
    expect(env.orientation.lock).not.toHaveBeenCalled();
    expect(env.nodes.get('mobile-view-status').textContent).toContain('不支持网页全屏');
    expect(env.nodes.get('mobile-view-status').textContent).toContain('竖屏锁定');
    expect(env.nodes.get('btn-fullscreen').disabled).toBe(false);
  });

  it('keeps working in fullscreen when landscape locking is rejected', async () => {
    const env = setup();
    env.orientation.lock.mockRejectedValue(new Error('not supported'));
    await env.click('btn-fullscreen');
    expect(env.nodes.get('btn-fullscreen').textContent).toBe('退出全屏');
    expect(env.nodes.get('mobile-view-status').textContent).toContain('请将手机横过来');
    expect(env.nodes.get('mobile-view-status').textContent).not.toContain('横屏模式');
    expect(env.nodes.get('btn-fullscreen').disabled).toBe(false);
  });

  it('supports browsers without an orientation API', async () => {
    const env = setup({ orientationSupported: false });
    await env.click('btn-fullscreen');
    expect(env.document.fullscreenElement).toBe(env.document.documentElement);
    expect(env.nodes.get('mobile-view-status').textContent).toContain('请将手机横过来');
  });

  it('exits fullscreen and releases only the lock owned by this page', async () => {
    const env = setup();
    await env.click('btn-fullscreen');
    await env.click('btn-fullscreen');
    expect(env.document.exitFullscreen).toHaveBeenCalledOnce();
    expect(env.orientation.unlock).toHaveBeenCalledOnce();
    expect(env.nodes.get('btn-fullscreen').textContent).toBe('全屏');
  });

  it('the portrait hint button retries landscape without exiting an existing fullscreen', async () => {
    const env = setup();
    env.document.fullscreenElement = env.document.documentElement;
    await env.click('btn-landscape-fullscreen');
    expect(env.document.exitFullscreen).not.toHaveBeenCalled();
    expect(env.document.documentElement.requestFullscreen).not.toHaveBeenCalled();
    expect(env.orientation.lock).toHaveBeenCalledWith('landscape');
  });

  it('prevents rapid double submissions and clears the guard after a rejected request', async () => {
    const env = setup();
    let rejectRequest;
    env.document.documentElement.requestFullscreen.mockImplementation(() => new Promise((_, reject) => { rejectRequest = reject; }));
    const first = env.click('btn-fullscreen');
    await env.click('btn-fullscreen');
    expect(env.document.documentElement.requestFullscreen).toHaveBeenCalledOnce();
    expect(env.nodes.get('btn-fullscreen').disabled).toBe(true);
    rejectRequest(new Error('denied'));
    await first;
    expect(env.nodes.get('btn-fullscreen').disabled).toBe(false);
    expect(env.nodes.get('mobile-view-status').textContent).toContain('未能进入全屏');
  });

  it('reports an exit failure accurately and restores the button', async () => {
    const env = setup();
    env.document.fullscreenElement = env.document.documentElement;
    env.document.exitFullscreen.mockRejectedValue(new Error('denied'));
    await env.click('btn-fullscreen');
    expect(env.nodes.get('mobile-view-status').textContent).toContain('无法退出全屏');
    expect(env.nodes.get('btn-fullscreen').disabled).toBe(false);
    expect(env.nodes.get('btn-fullscreen').textContent).toBe('退出全屏');
  });

  it('keeps a dismissed hint dismissed across rotations during this visit', () => {
    const env = setup();
    env.click('btn-dismiss-landscape');
    env.portraitMedia.matches = false;
    env.windowListeners.get('orientationchange')();
    env.portraitMedia.matches = true;
    env.windowListeners.get('orientationchange')();
    expect(env.nodes.get('landscape-hint').hidden).toBe(true);
  });

  it('clears a transient status after six seconds', async () => {
    const env = setup({ supported: false });
    await env.click('btn-fullscreen');
    expect(env.nodes.get('mobile-view-status').textContent).not.toBe('');
    vi.advanceTimersByTime(6000);
    expect(env.nodes.get('mobile-view-status').textContent).toBe('');
  });
});
