/* User-initiated fullscreen with a manual-rotation fallback for mobile browsers. */
(function () {
  const ROTATE_HELP = '请将手机横过来；若画面没有旋转，请关闭系统的竖屏锁定。';

  function init() {
    const fullscreenButton = document.getElementById('btn-fullscreen');
    const landscapeButton = document.getElementById('btn-landscape-fullscreen');
    const dismissButton = document.getElementById('btn-dismiss-landscape');
    const hint = document.getElementById('landscape-hint');
    const hintText = document.getElementById('landscape-hint-text');
    const status = document.getElementById('mobile-view-status');
    const mobile = window.matchMedia?.('(max-width:1100px) and (pointer:coarse)');
    const portrait = window.matchMedia?.('(orientation: portrait)');
    const orientation = window.screen?.orientation;
    let pending = false;
    let dismissed = false;
    let lockedByThisPage = false;
    let statusTimer = null;

    if (hintText) hintText.textContent = ROTATE_HELP;

    function report(message) {
      clearTimeout(statusTimer);
      if (status) {
        status.textContent = message;
        statusTimer = setTimeout(() => { status.textContent = ''; }, 6000);
      } else if (hintText) {
        hintText.textContent = message;
      }
    }

    function unlockOwnOrientation() {
      if (!lockedByThisPage) return;
      lockedByThisPage = false;
      try { orientation?.unlock?.(); } catch (_) { /* The browser may already have released the lock. */ }
    }

    function update() {
      const fullscreen = Boolean(document.fullscreenElement);
      if (fullscreenButton) {
        fullscreenButton.textContent = fullscreen ? '退出全屏' : '全屏';
        fullscreenButton.setAttribute('aria-pressed', String(fullscreen));
        fullscreenButton.disabled = pending;
      }
      if (landscapeButton) {
        landscapeButton.textContent = fullscreen ? '切换横屏' : '全屏横屏';
        landscapeButton.disabled = pending;
      }
      if (hint) hint.hidden = dismissed || !mobile?.matches || !portrait?.matches;
      if (!fullscreen) unlockOwnOrientation();
    }

    async function requestLandscape() {
      if (typeof orientation?.lock !== 'function') {
        report(portrait?.matches ? `已进入全屏。${ROTATE_HELP}` : '已进入全屏。');
        return;
      }
      try {
        await orientation.lock('landscape');
        lockedByThisPage = true;
        if (!document.fullscreenElement) {
          unlockOwnOrientation();
          return;
        }
        report('已进入全屏横屏模式。');
      } catch (_) {
        report(portrait?.matches ? `已进入全屏。${ROTATE_HELP}` : '已进入全屏。');
      }
    }

    async function enterFullscreenAndLandscape() {
      if (!document.fullscreenElement) {
        if (typeof document.documentElement.requestFullscreen !== 'function'
            || document.fullscreenEnabled === false) {
          report(`当前浏览器不支持网页全屏。${ROTATE_HELP}`);
          return;
        }
        await document.documentElement.requestFullscreen();
      }
      await requestLandscape();
    }

    async function toggleFullscreen(enterOnly = false) {
      if (pending) return;
      const exiting = Boolean(document.fullscreenElement) && !enterOnly;
      pending = true;
      update();
      try {
        if (exiting) {
          if (typeof document.exitFullscreen !== 'function') {
            report('请使用浏览器的退出全屏操作。');
            return;
          }
          await document.exitFullscreen();
          unlockOwnOrientation();
          report('已退出全屏。');
        } else {
          await enterFullscreenAndLandscape();
        }
      } catch (_) {
        report(exiting ? '暂时无法退出全屏，请使用浏览器的退出全屏操作。' : `未能进入全屏。${ROTATE_HELP}`);
      } finally {
        pending = false;
        update();
      }
    }

    fullscreenButton?.addEventListener('click', () => toggleFullscreen());
    landscapeButton?.addEventListener('click', () => toggleFullscreen(true));
    dismissButton?.addEventListener('click', () => { dismissed = true; update(); });
    document.addEventListener('fullscreenchange', update);
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    mobile?.addEventListener?.('change', update);
    portrait?.addEventListener?.('change', update);
    orientation?.addEventListener?.('change', update);
    update();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
