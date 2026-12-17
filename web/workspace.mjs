import { t } from './i18n.mjs';
export function setupWorkspace(focusDevice) {
  const sidebar = document.getElementById('sidebar');
  const drawer = document.getElementById('drawer');
  const controls = document.getElementById('controls');
  let layer = 2;
  function raise(panel) {
    panel.style.zIndex = ++layer;
  }
  function updateLabel() {
    drawer.setAttribute('aria-label', t(controls.hidden ? 'expand' : 'collapse'));
  }
  document.addEventListener('localechange', updateLabel);
  function expand(open) {
    controls.hidden = !open;
    drawer.setAttribute('aria-expanded', String(open));
    updateLabel();
    if (open) raise(sidebar);
  }
  sidebar.addEventListener('pointerdown', () => raise(sidebar));
  sidebar.querySelector('header').onclick = event => {
    if (!event.target.closest('button, a') && !window.getSelection().toString()) drawer.click();
  };
  drawer.onclick = () => {
    expand(controls.hidden);
    if (controls.hidden) focusDevice();
  };

  const clamp = (value, max) => Math.max(8, Math.min(value, max - 8));
  for (const [index, button] of sidebar.querySelectorAll('nav button').entries()) {
    const panel = document.getElementById(button.getAttribute('aria-controls'));
    const handle = panel.querySelector('header');
    let drag;
    function place(x, y) {
      panel.style.left = clamp(x, innerWidth - panel.offsetWidth) + 'px';
      const top = innerWidth < 760 && innerHeight >= 420 ? 88 : 8;
      panel.style.top = Math.max(top, clamp(y, innerHeight - panel.offsetHeight)) + 'px';
    }
    function close() {
      panel.open = false;
      button.setAttribute('aria-expanded', 'false');
      focusDevice();
    }
    button.onclick = () => {
      if (panel.open) return close();
      panel.open = true;
      button.setAttribute('aria-expanded', 'true');
      raise(panel);
      if (!panel.style.left) {
        place(innerWidth - panel.offsetWidth - 24 - index * 32, 24 + index * 54);
      }
      if (innerWidth < 760) expand(false);
      if (panel.id === 'serial') {
        const log = document.getElementById('console');
        log.scrollTop = log.scrollHeight;
      }
      focusDevice();
    };
    panel.querySelector('.close').onclick = close;
    panel.addEventListener('pointerdown', () => raise(panel));
    handle.onpointerdown = event => {
      if (event.button !== 0 || event.target.closest('button') || drag) return;
      drag = { id: event.pointerId, x: event.clientX - panel.offsetLeft, y: event.clientY - panel.offsetTop };
      handle.setPointerCapture(event.pointerId);
    };
    handle.onpointermove = event => {
      if (event.pointerId === drag?.id) place(event.clientX - drag.x, event.clientY - drag.y);
    };
    handle.onlostpointercapture = () => { drag = null; };
    function keepVisible() {
      if (panel.open) place(panel.offsetLeft, panel.offsetTop);
    }
    new ResizeObserver(keepVisible).observe(panel);
    window.addEventListener('resize', keepVisible);
  }
  return () => expand(false);
}
