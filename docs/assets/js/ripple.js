// Use a detached visual layer so table layout and button contents stay untouched.
document.addEventListener('pointerdown', event => {
  if (event.button !== 0 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const target = event.target.closest('button, #rows tr[tabindex="0"]');
  if (!target || target.matches(':disabled, [aria-disabled="true"]')) return;
  if (target.matches('tr') && event.target.closest('input, select, button, a')) return;

  const rect = target.getBoundingClientRect();
  if (!rect.width || !rect.height) return;

  const layer = document.createElement('span');
  const wave = document.createElement('span');
  const size = Math.hypot(rect.width, rect.height) * 2;
  layer.className = 'press-ripple-layer';
  if (target.matches('.primary, .stock-filter[aria-pressed="true"], #saveItem, #signOut, .account-delete-confirm, [data-remove-share], .purchase-actions [data-action="received"]')) {
    layer.classList.add('press-ripple-light');
  }
  layer.setAttribute('aria-hidden', 'true');
  Object.assign(layer.style, {
    left: `${rect.left}px`, top: `${rect.top}px`,
    width: `${rect.width}px`, height: `${rect.height}px`,
    borderRadius: getComputedStyle(target).borderRadius,
  });
  wave.className = 'press-ripple-wave';
  Object.assign(wave.style, {
    width: `${size}px`, height: `${size}px`,
    left: `${event.clientX - rect.left - size / 2}px`,
    top: `${event.clientY - rect.top - size / 2}px`,
  });
  layer.append(wave);
  (target.closest('dialog[open]') || document.body).append(layer);
  wave.addEventListener('animationend', () => layer.remove(), { once: true });
});
