/* Local-network invitations. Discovery is optional and never gates joining a room. */
(() => {
  const STORAGE_KEY = 'mahjong_lan_origin';

  function isLoopback(hostname) {
    return ['localhost', '[::1]', '::1', '0.0.0.0'].includes(hostname.toLowerCase()) || /^127\./.test(hostname);
  }

  function privateIPv4(hostname) {
    const parts = hostname.split('.');
    if (parts.length !== 4 || parts.some(part => !/^(0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255)) return false;
    const [a, b] = parts.map(Number);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }

  function lanOrigin(value, location = window.location) {
    if (typeof value !== 'string') return null;
    const text = value.trim();
    // Accept a literal private IPv4 address, optionally with a port and protocol.
    // Do not turn a mistyped public URL, credentials, path, or query into an invitation.
    const match = /^(?:(https?):\/\/)?(\d+\.\d+\.\d+\.\d+)(?::(\d+))?\/?$/.exec(text);
    if (!match || !privateIPv4(match[2])) return null;
    const port = match[3] || location.port || '';
    if (port && (Number(port) < 1 || Number(port) > 65535)) return null;
    const protocol = match[1] ? `${match[1]}:` : location.protocol;
    if (!['http:', 'https:'].includes(protocol)) return null;
    return new URL(`${protocol}//${match[2]}${port ? `:${port}` : ''}`).origin;
  }

  function resolveOrigins(info, location = window.location, saved = '') {
    if (!isLoopback(location.hostname)) return {origin: location.origin, choices: []};
    const choices = [...new Set((Array.isArray(info?.lan_urls) ? info.lan_urls : [])
      .map(value => lanOrigin(value, location)).filter(Boolean))];
    const preferred = lanOrigin(info?.preferred_url, location);
    const origin = choices.includes(saved) ? saved : choices.includes(preferred) ? preferred : choices[0] || null;
    return {origin, choices};
  }

  async function copyValue(input, feedback) {
    if (!input.value) return false;
    try {
      await navigator.clipboard.writeText(input.value);
      feedback.textContent = '链接已复制，发给同一 Wi-Fi 的好友';
      return true;
    } catch {
      input.focus();
      input.select();
      input.setSelectionRange?.(0, input.value.length);
      let copied = false;
      try { copied = document.execCommand('copy'); } catch { /* Manual selection remains usable over HTTP. */ }
      feedback.textContent = copied ? '链接已复制，发给同一 Wi-Fi 的好友' : '链接已选中，请长按或右键复制';
      return copied;
    }
  }

  function mount(root, makeUrl) {
    if (!root) return;
    const input = root.querySelector('[data-lan-link]');
    const copy = root.querySelector('[data-lan-copy]');
    const feedback = root.querySelector('[data-lan-feedback]');
    const select = root.querySelector('[data-lan-select]');
    const manual = root.querySelector('[data-lan-manual]');
    const address = root.querySelector('[data-lan-address]');
    const edit = root.querySelector('[data-lan-edit]');
    const apply = root.querySelector('[data-lan-apply]');
    const local = isLoopback(window.location.hostname);
    let origin = null;
    let choices = [];
    let manuallyChanged = false;
    function useOrigin(value, hint = '手机与电脑连接同一 Wi-Fi 后打开此链接') {
      origin = value;
      input.value = value ? makeUrl(value) : '';
      input.placeholder = value ? '' : '请填写电脑的局域网 IP';
      copy.disabled = !value;
      feedback.textContent = hint;
    }
    function showManual() {
      manual.hidden = false;
      select.hidden = true;
      address.value = origin || '';
      address.focus();
    }
    edit.hidden = !local;
    select.hidden = true;
    manual.hidden = true;
    input.addEventListener('click', () => input.select());
    copy.addEventListener('click', () => copyValue(input, feedback));
    edit.addEventListener('click', () => {
      if (manual.hidden) showManual();
      else { manual.hidden = true; select.hidden = choices.length < 2; }
    });
    select.addEventListener('change', () => {
      if (!choices.includes(select.value)) return;
      manuallyChanged = true;
      useOrigin(select.value);
      try { sessionStorage.setItem(STORAGE_KEY, select.value); } catch { /* Storage is optional. */ }
    });
    const applyAddress = () => {
      const value = lanOrigin(address.value);
      if (!value) {
        address.setAttribute('aria-invalid', 'true');
        feedback.textContent = '请输入电脑的局域网 IP，例如 192.168.1.20';
        return;
      }
      address.removeAttribute('aria-invalid');
      manuallyChanged = true;
      useOrigin(value, '已使用手填地址，请确认手机与电脑在同一 Wi-Fi');
      manual.hidden = true;
      select.hidden = true;
    };
    apply.addEventListener('click', applyAddress);
    address.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); applyAddress(); } });
    if (!local) {
      useOrigin(window.location.origin);
      return;
    }
    useOrigin(null, '正在查找手机访问地址…');
    // Discovery has its own timeout; room polling and local play continue independently.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const ready = fetch('/api/network-info', {signal: controller.signal, cache: 'no-store'})
      .then(response => { if (!response.ok) throw new Error('Network discovery unavailable'); return response.json(); })
      .then(info => {
        if (manuallyChanged) return;
        let saved = '';
        try { saved = sessionStorage.getItem(STORAGE_KEY) || ''; } catch { /* Storage is optional. */ }
        const found = resolveOrigins(info, window.location, saved);
        choices = found.choices;
        if (!found.origin) throw new Error('No LAN address');
        select.replaceChildren(...choices.map(value => {
          const option = document.createElement('option');
          option.value = value;
          option.textContent = value;
          return option;
        }));
        select.value = found.origin;
        select.hidden = choices.length < 2 || !manual.hidden;
        useOrigin(found.origin, choices.length > 1 ? '多张网卡：选择与手机同一 Wi-Fi 的地址' : undefined);
      })
      .catch(() => {
        if (manuallyChanged) return;
        useOrigin(null, '未找到局域网地址，请填写电脑 IP；仍可本机玩');
        // Do not steal focus from nickname or room settings when discovery fails.
        manual.hidden = false;
      })
      .finally(() => clearTimeout(timeout));
    return ready;
  }

  window.MahjongLan = {isLoopback, privateIPv4, lanOrigin, resolveOrigins, copyValue, mount};
})();
