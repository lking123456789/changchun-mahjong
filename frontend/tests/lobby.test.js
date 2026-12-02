import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import vm from 'vm'

const __dirname = dirname(fileURLToPath(import.meta.url))

// Mock browser globals
const mockDocument = {
  addEventListener: vi.fn(),
  getElementById: vi.fn(() => null),
  createElement: vi.fn(() => ({
    classList: { add: vi.fn(), toggle: vi.fn() },
    style: {},
    addEventListener: vi.fn(),
    appendChild: vi.fn(),
    innerHTML: '',
    textContent: '',
    className: '',
  })),
}

const sandbox = {
  globalThis: globalThis,
  window: { location: { href: '' } },
  document: mockDocument,
  localStorage: { getItem: vi.fn(() => null), setItem: vi.fn() },
  fetch: vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve([]) })),
  prompt: vi.fn(() => null),
  alert: vi.fn(),
  setInterval: vi.fn(() => 0),
  clearInterval: vi.fn(),
  encodeURIComponent: globalThis.encodeURIComponent,
  console: globalThis.console,
  JSON: globalThis.JSON,
  Array: globalThis.Array,
  Object: globalThis.Object,
  String: globalThis.String,
  Math: globalThis.Math,
  Date: globalThis.Date,
  Promise: globalThis.Promise,
}

const filePath = join(__dirname, '../js/lobby.js')
const code = readFileSync(filePath, 'utf8')

// Patch the export guard so it fires with window defined
const patchedCode = code.replace(
  /if \(typeof globalThis !== 'undefined' && typeof window === 'undefined'\)/,
  "if (typeof globalThis !== 'undefined')"
)

vm.runInNewContext(patchedCode, sandbox, { filename: filePath })

const { getStatusClass, formatStatus, escapeHtml, escapeAttr } = globalThis._lobbyTestExports

/* ==========================================================
   getStatusClass
   ========================================================== */
describe('getStatusClass', () => {
  it('returns empty string for falsy input', () => {
    expect(getStatusClass(null)).toBe('')
    expect(getStatusClass(undefined)).toBe('')
    expect(getStatusClass('')).toBe('')
  })

  it('maps waiting to status-waiting', () => {
    expect(getStatusClass('waiting')).toBe('status-waiting')
  })

  it('maps playing to status-playing', () => {
    expect(getStatusClass('playing')).toBe('status-playing')
  })

  it('maps finished to status-finished', () => {
    expect(getStatusClass('finished')).toBe('status-finished')
    expect(getStatusClass('ended')).toBe('status-finished')
  })

  it('handles mixed case', () => {
    expect(getStatusClass('WAITING')).toBe('status-waiting')
    expect(getStatusClass('Playing')).toBe('status-playing')
    expect(getStatusClass('FINISHED')).toBe('status-finished')
  })

  it('returns empty string for unknown status', () => {
    expect(getStatusClass('unknown')).toBe('')
    expect(getStatusClass('started')).toBe('')
  })
})

/* ==========================================================
   formatStatus
   ========================================================== */
describe('formatStatus', () => {
  it('returns Unknown for falsy input', () => {
    expect(formatStatus(null)).toBe('未知')
    expect(formatStatus(undefined)).toBe('未知')
    expect(formatStatus('')).toBe('未知')
  })

  it('maps known statuses', () => {
    expect(formatStatus('waiting')).toBe('待开局')
    expect(formatStatus('playing')).toBe('对局中')
    expect(formatStatus('finished')).toBe('已结束')
    expect(formatStatus('ended')).toBe('已结束')
  })

  it('handles mixed case', () => {
    expect(formatStatus('WAITING')).toBe('待开局')
    expect(formatStatus('Playing')).toBe('对局中')
  })

  it('returns raw string for unknown status', () => {
    expect(formatStatus('custom')).toBe('custom')
  })
})

/* ==========================================================
   escapeHtml (lobby.js version)
   ========================================================== */
describe('escapeHtml', () => {
  it('returns empty string for null/undefined', () => {
    expect(escapeHtml(null)).toBe('')
    expect(escapeHtml(undefined)).toBe('')
  })

  it('escapes & < > "', () => {
    expect(escapeHtml('&')).toBe('&amp;')
    expect(escapeHtml('<')).toBe('&lt;')
    expect(escapeHtml('>')).toBe('&gt;')
    expect(escapeHtml('"')).toBe('&quot;')
  })

  it('escapes combined characters', () => {
    expect(escapeHtml('<b>"hi"&</b>')).toBe('&lt;b&gt;&quot;hi&quot;&amp;&lt;/b&gt;')
  })

  it('passes through normal strings', () => {
    expect(escapeHtml('hello')).toBe('hello')
  })

  it('converts numbers to string', () => {
    expect(escapeHtml(42)).toBe('42')
  })
})

/* ==========================================================
   escapeAttr
   ========================================================== */
describe('escapeAttr', () => {
  it('escapes single quotes', () => {
    expect(escapeAttr("it's")).toBe("it\\'s")
  })

  it('handles strings without single quotes', () => {
    expect(escapeAttr('hello')).toBe('hello')
  })

  it('escapes multiple single quotes', () => {
    expect(escapeAttr("a'b'c")).toBe("a\\'b\\'c")
  })

  it('converts non-string to string', () => {
    expect(escapeAttr(123)).toBe('123')
  })
})


function nicknameHarness(savedValues = {}) {
  const storage = new Map(Object.entries(savedValues))
  const elements = new Map()
  const makeElement = () => ({
    value: '', textContent: '', innerHTML: '', disabled: false,
    listeners: {},
    classList: { add: vi.fn(), remove: vi.fn() },
    setAttribute: vi.fn(), removeAttribute: vi.fn(),
    addEventListener(event, handler) { this.listeners[event] = handler },
    showModal: vi.fn(), close: vi.fn(), focus: vi.fn(),
  })
  const getElementById = id => {
    if (!elements.has(id)) elements.set(id, makeElement())
    return elements.get(id)
  }
  const localStorage = {
    getItem: vi.fn(key => storage.get(key) ?? null),
    setItem: vi.fn((key, value) => storage.set(key, value)),
  }
  const fetch = vi.fn(async (url, options) => ({
    ok: true,
    json: async () => options?.method === 'POST'
      ? { id: 'new-room', room_id: 'new-room', room: { status: 'waiting' } }
      : [],
  }))
  const browser = {
    window: { location: { hostname: 'localhost', host: 'localhost:8768', href: '' } },
    document: { addEventListener: vi.fn(), getElementById },
    localStorage, fetch, alert: vi.fn(), console,
    setInterval: vi.fn(() => 1), clearInterval: vi.fn(),
  }
  vm.runInNewContext(code, browser, { filename: filePath })
  browser.init()
  return { browser, storage, localStorage, fetch, element: getElementById }
}

describe('lobby nickname', () => {
  it('loads a saved nickname without changing the existing player identity', () => {
    const h = nicknameHarness({ mahjong_player_name: '  东风  ', mahjong_player_id: 'p_existing' })
    expect(h.element('player-name').value).toBe('东风')
    expect(h.element('player-id-display').textContent).toBe('p_existing')
    expect(h.storage.get('mahjong_player_id')).toBe('p_existing')
    expect(h.localStorage.setItem).not.toHaveBeenCalled()
  })

  it('saves a trimmed nickname through the form, then restores it on reload', () => {
    const h = nicknameHarness({ mahjong_player_id: 'p_existing' })
    h.element('player-name').value = '  好运常在  '
    const event = { preventDefault: vi.fn() }
    h.element('player-name-form').listeners.submit(event)
    expect(event.preventDefault).toHaveBeenCalled()
    expect(h.storage.get('mahjong_player_name')).toBe('好运常在')
    expect(h.element('player-name').value).toBe('好运常在')
    expect(h.element('player-name-status').textContent).toContain('已保存')
    expect(h.storage.get('mahjong_player_id')).toBe('p_existing')
    const reloaded = nicknameHarness(Object.fromEntries(h.storage))
    expect(reloaded.element('player-name').value).toBe('好运常在')
    expect(reloaded.storage.get('mahjong_player_id')).toBe('p_existing')
  })

  it.each(['', '   ', '一'.repeat(17), 'a\nb', 'a\u0000b'])('rejects invalid nickname %j without replacing saved identity or name', value => {
    const h = nicknameHarness({ mahjong_player_name: '旧昵称', mahjong_player_id: 'p_existing' })
    h.element('player-name').value = value
    expect(h.browser.savePlayerName()).toBeUndefined()
    expect(h.element('player-name').setAttribute).toHaveBeenCalledWith('aria-invalid', 'true')
    expect(h.element('player-name-status').textContent).toContain('1–16')
    expect(h.storage.get('mahjong_player_name')).toBe('旧昵称')
    expect(h.storage.get('mahjong_player_id')).toBe('p_existing')
  })

  it('counts Unicode characters and rejects non-string values', () => {
    const h = nicknameHarness()
    expect(h.browser.normalizePlayerName('🀄'.repeat(16))).toBe('🀄'.repeat(16))
    expect(h.browser.normalizePlayerName('🀄'.repeat(17))).toBeUndefined()
    expect(h.browser.normalizePlayerName(123)).toBeUndefined()
    expect(h.browser.normalizePlayerName({})).toBeUndefined()
  })

  it.each(['createRoom', 'joinRoom'])('passes the current nickname to %s and retains the player ID', async action => {
    const h = nicknameHarness({ mahjong_player_name: '旧昵称', mahjong_player_id: 'p_existing' })
    h.element('player-name').value = '  新昵称  '
    await h.browser[action]('table-one')
    const post = h.fetch.mock.calls.find(([, options]) => options?.method === 'POST')
    const body = JSON.parse(post[1].body)
    expect(body.display_name).toBe('新昵称')
    expect(body.player_id).toBe('p_existing')
    expect(h.storage.get('mahjong_player_name')).toBe('新昵称')
    expect(h.storage.get('mahjong_player_id')).toBe('p_existing')
    expect(h.browser.window.location.href).toBe('room.html?room=new-room')
  })

  it.each(['createRoom', 'joinRoom'])('uses a saved name for an invalid draft in %s', async action => {
    const h = nicknameHarness({ mahjong_player_name: '已保存', mahjong_player_id: 'p_existing' })
    h.element('player-name').value = '太'.repeat(17)
    await h.browser[action]('table-one')
    const post = h.fetch.mock.calls.find(([, options]) => options?.method === 'POST')
    expect(JSON.parse(post[1].body).display_name).toBe('已保存')
    expect(h.storage.get('mahjong_player_name')).toBe('已保存')
  })

  it.each(['createRoom', 'joinRoom'])('allows %s without a nickname', async action => {
    const h = nicknameHarness({ mahjong_player_id: 'p_existing' })
    await h.browser[action]('table-one')
    const post = h.fetch.mock.calls.find(([, options]) => options?.method === 'POST')
    expect(JSON.parse(post[1].body)).not.toHaveProperty('display_name')
    expect(JSON.parse(post[1].body).player_id).toBe('p_existing')
    expect(h.browser.window.location.href).toBe('room.html?room=new-room')
  })

  it('ignores invalid persisted names and clears a validation error on editing', () => {
    const h = nicknameHarness({ mahjong_player_name: '太'.repeat(17) })
    expect(h.element('player-name').value).toBe('')
    expect(h.browser.getRequestDisplayName()).toBeUndefined()
    h.browser.savePlayerName()
    h.element('player-name').value = '修改好了'
    h.element('player-name').listeners.input()
    expect(h.element('player-name').removeAttribute).toHaveBeenCalledWith('aria-invalid')
    expect(h.element('player-name-status').classList.remove).toHaveBeenCalledWith('is-error')
  })
})
