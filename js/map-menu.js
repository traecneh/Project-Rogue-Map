import { urlWithPin } from './url-state.js';

const icons = {
  copy: 'M9 9h11v12H9z M5 15H3V3h11v2',
  link: 'M9 15l6-6 M10 6l2-2a5.66 5.66 0 0 1 8 8l-2 2 M14 18l-2 2a5.66 5.66 0 0 1-8-8l2-2',
  pin: 'M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0 M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  remove: 'M6 6l12 12M18 6L6 18',
  measure: 'M3 15L15 3l6 6-12 12z M7 11l3 3m0-6 2 2m1-5 3 3',
  finish: 'M4 12l5 5L20 6',
  undo: 'M9 5l-6 6 6 6M3 11h11q7 0 7 8',
  elite: 'M4 4h16v16H4z M12 8v8m-4-4h8',
  respawn: 'M3 11a9 9 0 1 1 2 7 M3 5v6h6 M12 9v6m-3-3h6'
};

export function createMapMenu({ map, tools, getPin, setPin, describe, onOpen }) {
  const container = map.getContainer();
  const menu = document.querySelector('#mapMenu');
  const toast = document.querySelector('#mapToast');
  let toastTimer, hold, suppressClick = false;

  function notify(message) {
    clearTimeout(toastTimer);
    toast.textContent = message;
    toastTimer = setTimeout(() => { toast.textContent = ''; }, 2500);
  }

  async function copy(text, message) {
    try {
      await navigator.clipboard.writeText(text);
      notify(message);
    } catch {
      window.prompt('Copy this text', text);
    }
  }

  function cancelHold() {
    if (hold) clearTimeout(hold.timer);
    hold = null;
  }

  function close() {
    cancelHold();
    menu.hidden = true;
  }

  function action(icon, text, run, disabled = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.disabled = disabled;
    button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="' + icons[icon] + '"/></svg>';
    button.append(text);
    button.addEventListener('click', () => {
      close();
      container.focus({ preventScroll: true });
      run();
    });
    menu.append(button);
  }

  function open(point, x, y) {
    const pin = getPin();
    const pinned = pin?.x === point.x && pin.y === point.y;
    const elite = tools.eliteAt(point);
    onOpen(point);
    menu.innerHTML = '<header><strong id="mapMenuTitle"></strong><span></span></header>';
    menu.querySelector('strong').textContent = 'X ' + point.x + '   Y ' + point.y;
    menu.querySelector('span').textContent = describe(point);
    action('copy', 'Copy Coordinates', () => copy(point.x + ', ' + point.y, 'Coordinates copied'));
    action('link', 'Copy Map Link', () => {
      const path = urlWithPin({ pathname: location.pathname }, pinned ? pin : point);
      copy(new URL(path, location.origin).href, 'Map link copied');
    });
    if (pinned) action('remove', 'Remove Pin', () => setPin(null));
    else action('pin', pin ? 'Move Pin Here' : 'Drop Pin', () => setPin(point));
    menu.append(document.createElement('hr'));
    action('measure', tools.measuring ? 'Add Waypoint' : 'Measure From Here', () => tools.addWaypoint(point), tools.busy);
    if (tools.measuring) {
      action('undo', 'Undo Last Waypoint', tools.undoMeasure, !tools.canUndo);
      action('finish', 'Finish Measurement', tools.finishMeasure);
    }
    if (elite) action('remove', 'Remove Position ' + elite.id, () => tools.removeElite(elite));
    else action('elite', 'Add Elite Position', () => tools.addElite(point));
    action('respawn', 'Find Crim Respawn', () => tools.findRespawn(point));
    menu.hidden = false;
    menu.scrollTop = 0;
    const fit = (at, size, limit) => Math.max(8, Math.min(limit - size - 8,
      at + size + 16 <= limit ? at + 8 : at - size - 8));
    menu.style.left = fit(x, menu.offsetWidth, window.innerWidth) + 'px';
    menu.style.top = fit(y, menu.offsetHeight, window.innerHeight) + 'px';
    menu.querySelector('button').focus({ preventScroll: true });
  }

  function openAt(event) {
    const { clientX, clientY, target } = event;
    const elite = tools.eliteById(Number(target.closest('.elite-position-pin')?.dataset.eliteId));
    const marker = target.closest('.coord-link-marker') ? getPin() : elite;
    const tile = marker || tools.pointOnFloor(map.mouseEventToLatLng(event));
    if (tile) open({ x: tile.x, y: tile.y }, clientX, clientY);
  }

  container.addEventListener('contextmenu', event => {
    if (event.target.closest('.leaflet-control')) return;
    event.preventDefault();
    event.stopPropagation();
    // The hold timer owns touch gestures, including browsers that also synthesize a contextmenu.
    if (!hold && !suppressClick && event.pointerType !== 'touch') openAt(event);
  }, true);

  document.addEventListener('pointerdown', event => {
    if (menu.contains(event.target)) return;
    suppressClick = !menu.hidden && event.button === 0 && container.contains(event.target);
    close();
    if (event.pointerType !== 'touch' || !event.isPrimary || !container.contains(event.target)
      || event.target.closest('.leaflet-control')) return;
    hold = { x: event.clientX, y: event.clientY, timer: setTimeout(() => {
      hold = null;
      suppressClick = true;
      openAt(event);
    }, 500) };
  }, true);
  document.addEventListener('pointermove', event => {
    if (hold && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > 8) cancelHold();
  }, true);
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, cancelHold, true);
  // A long press can synthesize mousedown before click. Keep focus on the
  // menu until the user actually taps an action or starts another gesture.
  container.addEventListener('mousedown', event => {
    if (suppressClick && !menu.hidden) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  container.addEventListener('click', event => {
    if (!suppressClick || !event.detail) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    suppressClick = false;
  }, true);
  document.addEventListener('keydown', event => {
    if (menu.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      container.focus({ preventScroll: true });
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const buttons = [...menu.querySelectorAll('button:enabled')];
      const index = buttons.indexOf(document.activeElement);
      buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length].focus();
    }
  }, true);
  menu.addEventListener('focusout', event => {
    if (event.relatedTarget && !menu.contains(event.relatedTarget)) close();
  });
  map.on('movestart zoomstart', close);
  window.addEventListener('resize', close);
  window.addEventListener('blur', close);
  return { open, notify };
}
