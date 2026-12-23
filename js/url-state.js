export const SEARCH_PARAM_KEYS = ['search', 'q'];
export const COORDINATE_X_PARAM_KEYS = ['x'];
export const COORDINATE_Y_PARAM_KEYS = ['y'];
export const COORDINATE_LABEL_PARAM_KEYS = ['label'];
export const COORDINATE_LABEL_MAX_LENGTH = 80;

export function readQueryParam(paramsOrSearch, keys) {
  const params = normalizeParams(paramsOrSearch);
  for (const key of keys || []) {
    const val = params.get(key);
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return '';
}

export function searchTermFromUrlSearch(search, keys = SEARCH_PARAM_KEYS) {
  return readQueryParam(search, keys);
}

export function urlWithSearchTerm(location, term, { floor, keys = SEARCH_PARAM_KEYS } = {}) {
  const params = normalizeParams(location?.search || '');
  keys.forEach(key => params.delete(key));
  params.delete('floor');
  const clean = (term || '').trim();
  if (clean) {
    // A new search supersedes any coordinate pin from a previous shared link.
    for (const key of [...COORDINATE_X_PARAM_KEYS, ...COORDINATE_Y_PARAM_KEYS, ...COORDINATE_LABEL_PARAM_KEYS]) params.delete(key);
    params.set(keys[0], clean);
    if (floor === 'overworld' || floor === 'underground') params.set('floor', floor);
  }
  const qs = params.toString();
  return `${location?.pathname || ''}${qs ? '?' + qs : ''}${location?.hash || ''}`;
}

export function urlWithPin(location, point) {
  const params = normalizeParams(location.search);
  for (const key of ['x', 'y', 'label']) params.delete(key);
  if (point) {
    params.set('x', point.x);
    params.set('y', point.y);
    if (point.label) params.set('label', point.label);
  }
  const qs = params.toString();
  return location.pathname + (qs ? '?' + qs : '') + (location.hash || '');
}

export function parseCoordinateValue(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const num = Number(raw.trim());
  return Number.isFinite(num) ? Math.round(num) : null;
}

export function parseCoordinateLabel(raw, maxLength = COORDINATE_LABEL_MAX_LENGTH) {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, maxLength);
}

export function coordinateTargetFromUrlSearch(
  search,
  xKeys = COORDINATE_X_PARAM_KEYS,
  yKeys = COORDINATE_Y_PARAM_KEYS,
  labelKeys = COORDINATE_LABEL_PARAM_KEYS
) {
  const params = normalizeParams(search);
  const x = parseCoordinateValue(readQueryParam(params, xKeys));
  const y = parseCoordinateValue(readQueryParam(params, yKeys));
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const label = parseCoordinateLabel(readQueryParam(params, labelKeys));
  return label ? { x, y, label } : { x, y };
}

export function normalizeCoordinateTarget({
  target,
  imageWidth,
  imageHeight,
  clamp,
  floorForX,
  clampFloorX
}) {
  if (!target || !imageWidth || !imageHeight) return null;
  const rawX = clamp(Math.round(target.x), 0, imageWidth);
  const floor = floorForX(rawX);
  const x = clampFloorX(rawX, floor);
  const y = clamp(Math.round(target.y), 0, imageHeight - 1);
  const label = parseCoordinateLabel(target.label);
  return label ? { x, y, label } : { x, y };
}

function normalizeParams(paramsOrSearch) {
  if (paramsOrSearch && typeof paramsOrSearch.get === 'function') return paramsOrSearch;
  return new URLSearchParams(paramsOrSearch || '');
}
