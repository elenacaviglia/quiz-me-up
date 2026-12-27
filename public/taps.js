// Makes taps forgiving. A phone's browser drops a tap that lasts too long or slides a little; here a
// finger that goes down and up on the same button always counts, unless the page was being scrolled.
const now = () => performance.now();
let press = null, scrolled = -1000, swallow = -1000;

const target = e => {
  const el = e.target.closest?.('button, label');
  if (!el || el.disabled || el.matches('[data-native], .pickfile')) return null;
  if (el.tagName === 'LABEL' && !/^(radio|checkbox)$/.test(el.control?.type)) return null;
  return el;
};
const release = () => { press?.el.removeAttribute('data-pressed'); press = null; };

addEventListener('scroll', () => { scrolled = now(); }, { passive: true, capture: true });
addEventListener('pointerdown', e => {
  release();
  swallow = -1000;                                                  // a new touch: its click is its own
  if (e.pointerType === 'mouse' || !e.isPrimary || now() - scrolled < 120) return;   // a tap that stops a moving page is not a choice
  const el = target(e);
  if (!el) return;
  press = { el, id: e.pointerId, x: e.clientX, y: e.clientY };
  el.setAttribute('data-pressed', '');
}, { passive: true });
addEventListener('pointercancel', release, { passive: true });       // the browser started scrolling
addEventListener('pointerup', e => {
  const p = press;
  release();
  if (!p || p.id !== e.pointerId || !p.el.isConnected || p.el.disabled) return;
  if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 40) return;
  swallow = now() + 400;                                            // the browser's own click, if it comes too, is a duplicate
  (p.el.tagName === 'LABEL' ? p.el.control : p.el).click();
}, { passive: true });
addEventListener('click', e => {
  if (e.isTrusted && e.detail !== 0 && now() < swallow) { e.preventDefault(); e.stopImmediatePropagation(); }
}, true);
addEventListener('contextmenu', e => { if (press) e.preventDefault(); });
