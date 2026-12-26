import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { decodeWorld, paintTile } from '../js/game-view.js';
import { createChunkLabelLayoutCache } from '../js/chunk-label-layout-cache.js';
import { monsterViewportBuffer, monsterViewportNeedsRefresh } from '../js/monster-viewport-state.js';
import { elitePreviewBounds, formatTravelTime, measureTileDistance, nearestCrimSpawn } from '../js/map-tool-utils.js';

test('Game View aligns both floors and toggles archived objects without changing terrain', () => {
  const bytes = gunzipSync(readFileSync(new URL('../data/game-view.bin', import.meta.url)));
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
  const world = decodeWorld(buffer);
  assert.throws(() => decodeWorld(buffer.slice(0, -1)), /Invalid/);
  const render = (x, y, z, objects) => {
    const out = new Uint32Array(256 * 256);
    const size = 256 >> z;
    paintTile(world, { x: Math.floor(x / size), y: Math.floor((y - 4096) / size), z }, objects, out);
    return out;
  };
  for (const [x, y] of [[2888, 987], [5309, 1904]]) {
    const terrain = render(x, y, 4, false);
    const furnished = render(x, y, 4, true);
    assert.ok(furnished.some((value, i) => value !== terrain[i]));
    assert.deepEqual(render(x, y, 4, false), terrain);
  }
  for (let z = 1; z <= 4; z++) {
    for (const [x, y] of [[0, 0], [4095, 4095], [4096, 0], [8191, 4095]]) {
      assert.ok(render(x, y, z, true).every(pixel => (pixel >>> 24) === 255));
    }
  }
});

test('manual measurement counts diagonal tile steps along each waypoint', () => {
  assert.equal(measureTileDistance([]), 0);
  assert.equal(measureTileDistance([{ x: 5, y: 5 }]), 0);
  assert.equal(measureTileDistance([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 15 }]), 15);
  assert.equal(formatTravelTime(2), '2.0s');
  assert.equal(formatTravelTime(60), '1m');
  assert.equal(formatTravelTime(3661), '1h 1m 1s');
});

test('elite previews include the selected chunk and ten neighbors, clipped to their floor', () => {
  assert.deepEqual(elitePreviewBounds({ x: 1500, y: 2000, minX: 0, maxX: 4096, height: 4096 }),
    { left: 1328, right: 1664, top: 1840, bottom: 2176 });
  assert.deepEqual(elitePreviewBounds({ x: 4096, y: 0, minX: 4096, maxX: 8192, height: 4096 }),
    { left: 4096, right: 4272, top: 0, bottom: 176 });
  assert.deepEqual(elitePreviewBounds({ x: 4095, y: 4095, minX: 0, maxX: 4096, height: 4096 }),
    { left: 3920, right: 4096, top: 3920, bottom: 4096 });
});

test('respawn selection preserves horizontal-plus-vertical distance and stable ties', () => {
  const diagonal = { x: 6, y: 6 }, horizontal = { x: 10, y: 0 };
  assert.equal(nearestCrimSpawn([diagonal, horizontal], 0, 0), horizontal);
  assert.equal(nearestCrimSpawn([horizontal, { x: 0, y: 10 }], 0, 0), horizontal);
  assert.equal(nearestCrimSpawn([], 0, 0), null);
});

import {
  clampFloorX,
  floorBounds,
  floorConfig,
  floorForX,
  floorLabelForX,
  floorLocalX,
  floorViewportBounds,
  gameXYFromLatLng,
  parseCoordinateSearch,
  localeAtTile,
  globalFloorX,
  mapLat
} from '../js/coordinates.js';
import {
  ZONE_BOSS_LEVEL,
  enforceMonsterLevelRangeValues,
  formatZoneLevels,
  monsterDifficultyColor,
  monsterLevelFilterActive,
  optionValueFromLevel,
  parseMonsterLevelValue,
  passesMonsterLevelFilter,
  sortedMonsterLevelValues,
  zoneDifficultyStyle,
  zoneMaxLevel
} from '../js/monster-utils.js';
import {
  chunkMonsterNames,
  isBossMonster,
  selectTopMonster
} from '../js/chunk-label-state.js';
import {
  buildMonsterOverviewGroups,
  monsterOverviewGroupSpan,
  monsterOverviewLevelLabel
} from '../js/monster-overview-state.js';
import {
  createSearchRegex,
  escapeSearchRegex,
  findSearchEntryByName,
  findSearchSuggestions,
  normalizeName
} from '../js/search-utils.js';
import { buildSearchIndex } from '../js/search-index.js';
import {
  bestSearchClusterCenter,
  searchEntryFocusTarget,
  searchLabelZoom,
  searchMatchCount,
  searchTypeForRun
} from '../js/search-focus-state.js';
import {
  labelLayerKeyForSearchType,
  searchLabelMarkerState
} from '../js/layer-state.js';
import {
  monsterFilterStatusText,
  normalizeMonsterFilterExclusive,
  reconcileMonsterFilterState
} from '../js/monster-filter-state.js';
import {
  coordinateTargetFromUrlSearch,
  parseCoordinateLabel,
  parseCoordinateValue,
  readQueryParam,
  searchTermFromUrlSearch,
  urlWithSearchTerm,
  urlWithPin,
  normalizeCoordinateTarget as normalizeUrlCoordinateTarget
} from '../js/url-state.js';
import {
  normalizeCaveList,
  normalizeCrimList,
  normalizeEncounterIndex,
  normalizeLocaleData,
  normalizeMonsterLevels,
  normalizePoiList,
  normalizePortalList,
  normalizeWarfrontData,
  normalizeZoneList
} from '../js/data-normalization.js';
import {
  isPortalLabelItem,
  portalEndpoints,
  splitPortalItems
} from '../js/portal-state.js';

const FLOORS = {
  overworld: { key: 'overworld', label: 'Overworld', minX: 0, maxX: 4096, offset: 0 },
  underground: { key: 'underground', label: 'Underground', minX: 4096, maxX: 8192, offset: 4096 }
};

const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));

test('data normalization helpers preserve known array payloads and wrappers', () => {
  const pois = [{ name: 'Ancient Ruins', x: 4500, y: 310 }];
  const portals = [{ x1: 1, y1: 2, x2: 3, y2: 4 }];
  const caves = [{ entry: { x: 1, y: 2 }, exit: { x: 3, y: 4 } }];
  const zones = [{ levels: { min: 1, max: 2 } }];
  const crim = [{ name: 'Crim', x: 5, y: 6 }];
  const warfronts = [{ id: 1, name: 'Talazarian Warfront' }];
  const warfrontLabels = [{ id: 1, name: 'Talazarian', x: 10, y: 20, primary: true }];
  const locales = [{ id: 4, name: 'Jeel', category_label: 'Lawful Town' }];
  const localeLabels = [{ id: 4, name: 'Jeel', x: 40, y: 50, primary: true }];

  assert.equal(normalizePoiList(pois), pois);
  assert.equal(normalizePortalList(portals), portals);
  assert.equal(normalizeCrimList(crim), crim);
  assert.deepEqual(normalizePoiList({ items: pois }), []);
  assert.deepEqual(normalizeCaveList({ items: caves }), caves);
  assert.deepEqual(normalizeCaveList(caves), caves);
  assert.deepEqual(normalizeCaveList({ items: null }), []);
  assert.deepEqual(normalizeZoneList({ zones }), zones);
  assert.deepEqual(normalizeZoneList(zones), zones);
  assert.deepEqual(normalizeZoneList({ zones: null }), []);
  assert.deepEqual(normalizeWarfrontData({ warfronts, labels: warfrontLabels }), {
    warfronts,
    labels: warfrontLabels
  });
  assert.deepEqual(normalizeWarfrontData(null), { warfronts: [], labels: [] });
  assert.deepEqual(normalizeWarfrontData({ warfronts: {}, labels: null }), { warfronts: [], labels: [] });
  assert.deepEqual(normalizeLocaleData({ locales, labels: localeLabels }), { locales, labels: localeLabels });
  assert.deepEqual(normalizeLocaleData(null), { locales: [], labels: [] });
});

test('data normalization helpers build encounter and monster level maps', () => {
  const encounters = normalizeEncounterIndex({
    '1,2': ['Death Tyrant', 'Wisp'],
    '3,4': 'not-an-array'
  });
  assert.ok(encounters instanceof Map);
  assert.deepEqual(Array.from(encounters.entries()), [
    ['1,2', ['Death Tyrant', 'Wisp']],
    ['3,4', 'not-an-array']
  ]);
  assert.equal(normalizeEncounterIndex(null), null);
  assert.equal(normalizeEncounterIndex(['bad']), null);

  const levels = normalizeMonsterLevels({
    ' Death Tyrant ': '105',
    Wisp: 30,
    Goblin: 'bad',
    '': 1,
    Infinite: Infinity
  });
  assert.ok(levels instanceof Map);
  assert.deepEqual(Array.from(levels.entries()), [
    ['death tyrant', 105],
    ['wisp', 30]
  ]);
  assert.equal(normalizeMonsterLevels(null), null);
  assert.equal(normalizeMonsterLevels(['bad']), null);
});

test('portal helpers detect supported endpoint shapes', () => {
  assert.deepEqual(portalEndpoints({ entry: { x: 1, y: 2 }, exit: { x: 3, y: 4 } }), [1, 2, 3, 4]);
  assert.deepEqual(portalEndpoints({ from: { x: 5, y: 6 }, to: { x: 7, y: 8 } }), [5, 6, 7, 8]);
  assert.deepEqual(portalEndpoints({ a: { x: 9, y: 10 }, b: { x: 11, y: 12 } }), [9, 10, 11, 12]);
  assert.deepEqual(portalEndpoints({ x1: 13, y1: 14, x2: 15, y2: 16 }), [13, 14, 15, 16]);
  assert.equal(portalEndpoints({ x1: 13, y1: 14, x2: 15, y2: Number.NaN }), null);
  assert.equal(portalEndpoints(null), null);
});

test('portal helpers split endpoint pairs from label-only records', () => {
  const pair = { x1: 1, y1: 2, x2: 3, y2: 4 };
  const label = { name: 'Portal Label', x: 20, y: 30 };
  const invalidLabel = { name: 'Bad Label', x: 20, y: Infinity };
  const bothShapes = { name: 'Endpoint Wins', x: 50, y: 60, from: { x: 5, y: 6 }, to: { x: 7, y: 8 } };
  const split = splitPortalItems([label, pair, invalidLabel, bothShapes, null]);

  assert.equal(isPortalLabelItem(label), true);
  assert.equal(isPortalLabelItem(invalidLabel), false);
  assert.deepEqual(split.portalPairs, [pair, bothShapes]);
  assert.deepEqual(split.portalLabels, [label]);
  assert.deepEqual(splitPortalItems(null), { portalPairs: [], portalLabels: [] });
});

test('transport helpers detect finite cave endpoint pairs', async () => {
  const { caveEndpoints } = await import('../js/transport-state.js').catch(() => ({}));

  assert.equal(typeof caveEndpoints, 'function');
  assert.deepEqual(caveEndpoints({ entry: { x: 1, y: 2 }, exit: { x: 3, y: 4 } }), [1, 2, 3, 4]);
  assert.equal(caveEndpoints({ entry: { x: 1, y: 2 }, exit: { x: 3, y: Number.NaN } }), null);
  assert.equal(caveEndpoints({ entry: { x: 1, y: 2 } }), null);
  assert.equal(caveEndpoints(null), null);
});

test('transport helpers preserve cave and portal focus zoom behavior', async () => {
  const { transportFocusZoom } = await import('../js/transport-state.js').catch(() => ({}));

  assert.equal(typeof transportFocusZoom, 'function');
  assert.equal(transportFocusZoom({ currentZoom: 4, minZoom: 0, maxZoom: 8, extraZoom: 0 }), 4);
  assert.equal(transportFocusZoom({ currentZoom: 1, minZoom: 0, maxZoom: 8, extraZoom: 0 }), 2);
  assert.equal(transportFocusZoom({ currentZoom: 1, minZoom: 0, maxZoom: 8, extraZoom: 1 }), 3);
  assert.equal(transportFocusZoom({ currentZoom: 1, minZoom: 0, maxZoom: 2, extraZoom: 1 }), 2);
  assert.equal(transportFocusZoom({ currentZoom: 5, minZoom: Number.NaN, maxZoom: Number.NaN, extraZoom: 1 }), 6);
});

test('search helpers normalize, escape, and match names safely', () => {
  assert.equal(normalizeName('  Death Tyrant  '), 'death tyrant');
  assert.equal(normalizeName(null), '');
  assert.equal(escapeSearchRegex('a+b? [test]'), 'a\\+b\\? \\[test\\]');

  const exact = createSearchRegex('Death Tyrant', true);
  assert.ok(exact.test('Death Tyrant'));
  assert.equal(exact.test('Death Tyrant Lv 45'), false);

  const fuzzy = createSearchRegex('a+b?', false);
  assert.ok(fuzzy.test('spawn a+b? here'));
  assert.equal(fuzzy.test('spawn aaabz here'), false);
  assert.equal(createSearchRegex('   ', false), null);

  const entries = [
    { name: 'Farmtown', normalized: 'farmtown' },
    { name: 'Death Tyrant', normalized: 'death tyrant' }
  ];
  assert.deepEqual(findSearchEntryByName(entries, ' death tyrant '), entries[1]);
  assert.equal(findSearchEntryByName(entries, 'unknown'), null);
});

test('search helpers match locale aliases', () => {
  const locale = {
    name: 'Zolkranion Village',
    normalized: 'zolkranion village',
    normalizedAliases: ['zolkarion village'],
    type: 'locale'
  };
  assert.equal(findSearchEntryByName([locale], 'Zolkarion Village'), locale);

  const suggestions = findSearchSuggestions({
    term: 'zolkarion',
    searchItems: [locale],
    currentFloor: 'overworld',
    floorForX: () => 'overworld',
    searchTypeOrder: { locale: 1 },
    limit: 4
  });
  assert.deepEqual(suggestions, [locale]);
});

test('search suggestions preserve ranking by match, type, floor, and name', () => {
  const searchItems = [
    { name: 'Beta Mine', normalized: 'beta mine', type: 'poi', x: 120, y: 10 },
    { name: 'Alpha Locale', normalized: 'alpha locale', type: 'locale', x: 4500, y: 20 },
    { name: 'Alpha Mine', normalized: 'alpha mine', type: 'poi', x: 120, y: 30 },
    { name: 'Alpha Shrine', normalized: 'alpha shrine', type: 'poi', x: 4500, y: 35 },
    { name: 'Alpha Monster', normalized: 'alpha monster', type: 'monster' },
    { name: 'Deep Alpha Shrine', normalized: 'deep alpha shrine', type: 'poi', x: 4500, y: 40 }
  ];

  const suggestions = findSearchSuggestions({
    term: 'alpha',
    searchItems,
    currentFloor: 'overworld',
    floorForX: x => floorForX(x, 4096),
    searchTypeOrder: { monster: 0, locale: 1, poi: 2 },
    limit: 4
  });

  assert.deepEqual(
    suggestions.map(entry => entry.name),
    ['Alpha Monster', 'Alpha Locale', 'Alpha Mine', 'Alpha Shrine']
  );
});

test('search focus helpers resolve exact search types and entry focus targets', () => {
  const monster = { name: 'Death Tyrant', type: 'monster' };
  const locale = { name: 'Farmtown', type: 'locale', x: 80, y: 120 };
  const poi = { name: 'Ancient Ruins', type: 'poi', x: 4500, y: 310 };

  assert.equal(searchTypeForRun({ term: '', exact: true, currentSearchType: 'monster', entry: monster }), null);
  assert.equal(searchTypeForRun({ term: 'death', exact: false, currentSearchType: null, entry: monster }), null);
  assert.equal(searchTypeForRun({ term: 'Death Tyrant', exact: true, currentSearchType: null, entry: monster }), 'monster');
  assert.equal(searchTypeForRun({ term: 'Farmtown', exact: true, currentSearchType: 'poi', entry: locale }), 'poi');

  assert.deepEqual(searchEntryFocusTarget({ entry: null, currentZoom: 2, minZoom: 0, maxZoom: 6 }), { kind: 'matches' });
  assert.deepEqual(searchEntryFocusTarget({ entry: monster, currentZoom: 2, minZoom: 0, maxZoom: 6 }), { kind: 'matches' });
  assert.deepEqual(searchEntryFocusTarget({ entry: { ...poi, x: Number.NaN }, currentZoom: 2, minZoom: 0, maxZoom: 6 }), { kind: 'matches' });
  assert.deepEqual(searchEntryFocusTarget({ entry: locale, currentZoom: 2, minZoom: 0, maxZoom: 6 }), {
    kind: 'point',
    x: 80,
    y: 120,
    zoom: 2,
    duration: 0.8
  });
  assert.deepEqual(searchEntryFocusTarget({ entry: poi, currentZoom: 5, minZoom: 0, maxZoom: 6 }), {
    kind: 'point',
    x: 4500,
    y: 310,
    zoom: 5,
    duration: 0.8
  });
});

test('search focus helpers find clustered monster matches and label zoom', () => {
  const encountersIndex = new Map([
    ['1,1', ['Death Tyrant', 'Wisp']],
    ['2,1', ['Death Tyrant', 'Death Tyrant']],
    ['10,10', ['Death Tyrant']],
    ['bad,key', ['Death Tyrant']],
    ['3,1', ['Goblin']]
  ]);
  const regex = createSearchRegex('Death Tyrant', true);

  assert.equal(searchMatchCount(['Death Tyrant', 'Goblin', null, 'Death Tyrant'], regex), 2);
  assert.deepEqual(
    bestSearchClusterCenter({ encountersIndex, searchRegex: regex, radius: 1 }),
    { cx: 5 / 3, cy: 1 }
  );
  assert.equal(bestSearchClusterCenter({ encountersIndex, searchRegex: null, radius: 1 }), null);

  assert.equal(
    searchLabelZoom({
      minZoom: 0,
      maxZoom: 4,
      currentZoom: 2,
      neededPx: 20,
      chunkScreenSizeAtZoom: z => [8 * 2 ** z, 10 * 2 ** z]
    }),
    2
  );
  assert.equal(
    searchLabelZoom({
      minZoom: Number.NaN,
      maxZoom: Number.NaN,
      currentZoom: 3,
      neededPx: 200,
      chunkScreenSizeAtZoom: () => [10, 10]
    }),
    3
  );
});

test('search index helper builds sorted monster, locale, and poi entries', () => {
  const encountersIndex = new Map([
    ['1,1', ['Death Tyrant', 'Goblin', 'death tyrant', '', null]],
    ['2,1', ['Wisp', 'Goblin']]
  ]);
  const locales = [
    { name: 'Farmtown', x: 80, y: 120, categoryLabel: 'Lawful Town' },
    { name: 'Broken Locale', x: Number.NaN, y: 30 },
    { name: '', x: 10, y: 30 }
  ];
  const pois = [
    { name: 'Ancient Ruins', x: 4500, y: 310 },
    { name: 'Bad POI', x: 10, y: Infinity }
  ];
  const levels = new Map([
    ['death tyrant', 45],
    ['goblin', 5],
    ['wisp', 30]
  ]);

  const items = buildSearchIndex({
    encountersIndex,
    locales,
    pois,
    monsterLevelForName: name => levels.get(normalizeName(name)) ?? null
  });

  assert.deepEqual(
    items.map(item => [item.name, item.type, item.normalized, item.level ?? null, item.x ?? null, item.y ?? null]),
    [
      ['Ancient Ruins', 'poi', 'ancient ruins', null, 4500, 310],
      ['Death Tyrant', 'monster', 'death tyrant', 45, null, null],
      ['Farmtown', 'locale', 'farmtown', null, 80, 120],
      ['Goblin', 'monster', 'goblin', 5, null, null],
      ['Wisp', 'monster', 'wisp', 30, null, null]
    ]
  );
});

test('search index suppresses duplicate POI names and locale aliases', () => {
  const items = buildSearchIndex({
    encountersIndex: null,
    locales: [{
      name: 'Farmtown',
      x: 96,
      y: 128,
      bounds: [80, 112, 112, 144],
      categoryLabel: 'Lawful Town',
      aliases: ['Farm Town']
    }],
    pois: [{ name: 'Farm Town', x: 85, y: 125 }]
  });

  assert.deepEqual(items, [{
    name: 'Farmtown',
    x: 96,
    y: 128,
    bounds: [80, 112, 112, 144],
    categoryLabel: 'Lawful Town',
    aliases: ['Farm Town'],
    type: 'locale',
    normalized: 'farmtown',
    normalizedAliases: ['farm town']
  }]);
});

test('url helpers read and persist search query state without dropping unrelated params', () => {
  assert.equal(searchTermFromUrlSearch('?q=Fallback&search=Death%20Tyrant'), 'Death Tyrant');
  assert.equal(searchTermFromUrlSearch('?q=Fallback'), 'Fallback');
  assert.equal(searchTermFromUrlSearch('?search=%20%20'), '');
  assert.equal(readQueryParam(new URLSearchParams('x=&y=12'), ['x', 'y']), '12');

  assert.equal(
    urlWithSearchTerm({
      pathname: '/Project-Rogue-Map/',
      search: '?foo=1&q=Old&search=Old',
      hash: '#map'
    }, ' Death Tyrant '),
    '/Project-Rogue-Map/?foo=1&search=Death+Tyrant#map'
  );
  assert.equal(
    urlWithSearchTerm({
      pathname: '/Project-Rogue-Map/',
      search: '?foo=1&q=Old&search=Old',
      hash: '#map'
    }, ''),
    '/Project-Rogue-Map/?foo=1#map'
  );
});

test('coordinate search recognizes pairs without interfering with names or clamping typos', () => {
  const parse = text => parseCoordinateSearch(text, 8192, 4096);
  for (const term of ['1355,3539', '1355 3539', 'X: 1355 Y: 3539', 'x1355, y3539']) {
    assert.deepEqual(parse(term), { x: 1355, y: 3539 });
  }
  assert.deepEqual(parse('0,0'), { x: 0, y: 0 });
  assert.deepEqual(parse('8191,4095'), { x: 8191, y: 4095 });
  for (const term of ['-1,0', '0,-1', '8192,100', '1,4096', '1.5,2', '120,', '1 2 3']) {
    assert.ok(parse(term).error, term);
  }
  for (const term of ['Grell', 'Xan', 'Isle Of Dread', 'Level 10']) assert.equal(parse(term), null);
});

test('locale lookup honors gaps, adjacent chunks and non-primary locations', () => {
  const grid = { chunk_size: 16, chunk_rows: ['0:1:2 2:4:2 4:5:1'], locales: [{ id: 1, name: 'A' }, { id: 2, name: 'B' }] };
  const lookup = x => localeAtTile(grid, { x, y: 15 });
  assert.deepEqual([15, 16, 32, 63, 64, 80].map(lookup), ['B', '', 'B', 'B', 'A', '']);
  assert.equal(localeAtTile(null, { x: 0, y: 0 }), '');
});

test('pin URLs preserve page paths, hashes and unrelated filters and discard stale labels', () => {
  const location = { pathname: '/Project-Rogue-Map/', search: '?search=Grell&x=100&y=200&label=Old', hash: '#map' };
  assert.equal(urlWithPin(location, { x: 0, y: 1 }), '/Project-Rogue-Map/?search=Grell&x=0&y=1#map');
  assert.equal(urlWithPin(location, null), '/Project-Rogue-Map/?search=Grell#map');
});

test('url helpers parse and normalize coordinate deep links', () => {
  assert.equal(parseCoordinateValue('12.6'), 13);
  assert.equal(parseCoordinateValue('abc'), null);
  assert.equal(parseCoordinateValue(''), null);
  assert.deepEqual(coordinateTargetFromUrlSearch('?x=4096.2&y=25.7'), { x: 4096, y: 26 });
  assert.deepEqual(
    coordinateTargetFromUrlSearch('?x=3415&y=3722&label=%20Town%20Guide%20'),
    { x: 3415, y: 3722, label: 'Town Guide' }
  );
  assert.equal(coordinateTargetFromUrlSearch('?x=10'), null);
  assert.equal(parseCoordinateLabel('  Cave Entrance  '), 'Cave Entrance');
  assert.equal(parseCoordinateLabel('abcdef', 4), 'abcd');

  assert.deepEqual(
    normalizeUrlCoordinateTarget({
      target: { x: 9000, y: -5, label: 'Quest Destination' },
      imageWidth: 8192,
      imageHeight: 4096,
      clamp,
      floorForX: x => floorForX(x, 4096),
      clampFloorX: (x, floor) => clampFloorX(x, floor, FLOORS, clamp)
    }),
    { x: 8191, y: 0, label: 'Quest Destination' }
  );
  assert.equal(
    normalizeUrlCoordinateTarget({
      target: null,
      imageWidth: 8192,
      imageHeight: 4096,
      clamp,
      floorForX: x => floorForX(x, 4096),
      clampFloorX: (x, floor) => clampFloorX(x, floor, FLOORS, clamp)
    }),
    null
  );
});

test('search layer helpers keep monster searches from hiding enabled labels', () => {
  assert.equal(labelLayerKeyForSearchType('town'), null);
  assert.equal(labelLayerKeyForSearchType('poi'), 'pois');
  assert.equal(labelLayerKeyForSearchType('locale'), 'locales');
  assert.equal(labelLayerKeyForSearchType('monster'), null);
  assert.equal(labelLayerKeyForSearchType(null), null);

  const localeSearch = createSearchRegex('Farmtown', true);
  assert.deepEqual(
    searchLabelMarkerState({
      labelText: 'Farmtown',
      searchRegex: localeSearch,
      activeSearchType: 'locale'
    }),
    { matches: true, hidden: false }
  );
  assert.deepEqual(
    searchLabelMarkerState({
      labelText: 'Ancient Ruins',
      searchRegex: localeSearch,
      activeSearchType: 'locale'
    }),
    { matches: false, hidden: true }
  );

  assert.deepEqual(
    searchLabelMarkerState({
      labelText: 'Farmtown',
      searchRegex: createSearchRegex('Death Tyrant', true),
      activeSearchType: 'monster'
    }),
    { matches: false, hidden: false }
  );
  assert.deepEqual(
    searchLabelMarkerState({
      labelText: 'Farmtown',
      searchRegex: null,
      activeSearchType: null
    }),
    { matches: false, hidden: false }
  );
});

test('monster helpers parse, sort, filter, and enforce ranges', () => {
  assert.equal(optionValueFromLevel(45), '45');
  assert.equal(optionValueFromLevel(null), '');
  assert.equal(parseMonsterLevelValue('45'), 45);
  assert.equal(parseMonsterLevelValue(''), null);
  assert.equal(parseMonsterLevelValue('abc'), null);

  assert.equal(monsterLevelFilterActive(null, null), false);
  assert.equal(monsterLevelFilterActive(20, null), true);
  assert.equal(passesMonsterLevelFilter(30, 20, 40), true);
  assert.equal(passesMonsterLevelFilter(10, 20, 40), false);
  assert.equal(passesMonsterLevelFilter(null, 20, 40), false);

  const levels = new Map([
    ['a', 20],
    ['b', 5],
    ['c', 20],
    ['d', Number.NaN],
    ['e', Infinity]
  ]);
  assert.deepEqual(sortedMonsterLevelValues(levels), [5, 20]);

  assert.deepEqual(enforceMonsterLevelRangeValues(40, 20, 'min'), { min: 40, max: 40 });
  assert.deepEqual(enforceMonsterLevelRangeValues(40, 20, 'max'), { min: 20, max: 20 });
  assert.deepEqual(enforceMonsterLevelRangeValues(10, 20, 'min'), { min: 10, max: 20 });
});

test('monster filter state helpers normalize exclusive mode and stale level values', () => {
  assert.equal(normalizeMonsterFilterExclusive(true, [10, 20]), true);
  assert.equal(normalizeMonsterFilterExclusive(true, []), false);
  assert.equal(normalizeMonsterFilterExclusive(false, [10, 20]), false);

  assert.deepEqual(
    reconcileMonsterFilterState({
      levelValues: [10, 20, 30],
      min: 20,
      max: 40,
      exclusive: true
    }),
    { min: 20, max: null, exclusive: true }
  );
  assert.deepEqual(
    reconcileMonsterFilterState({
      levelValues: [],
      min: 20,
      max: 30,
      exclusive: true
    }),
    { min: null, max: null, exclusive: false }
  );
});

test('monster filter status text covers unavailable, default, ranges, and exclusive mode', () => {
  const hints = {
    default: 'Showing all levels. Set min/max to filter.',
    unavailable: 'Monster level data unavailable.',
    needRange: 'Set min/max to use Exclusive mode.'
  };

  assert.equal(monsterFilterStatusText({ levelValues: [], min: null, max: null, exclusive: false, hints }), hints.unavailable);
  assert.equal(monsterFilterStatusText({ levelValues: [10], min: null, max: null, exclusive: false, hints }), hints.default);
  assert.equal(monsterFilterStatusText({ levelValues: [10], min: null, max: null, exclusive: true, hints }), hints.needRange);
  assert.equal(monsterFilterStatusText({ levelValues: [10, 20], min: 10, max: 20, exclusive: false, hints }), 'Filtering levels 10 to 20');
  assert.equal(monsterFilterStatusText({ levelValues: [10, 20], min: 10, max: 10, exclusive: false, hints }), 'Filtering level 10');
  assert.equal(monsterFilterStatusText({ levelValues: [10, 20], min: 10, max: null, exclusive: false, hints }), 'Filtering levels 10+');
  assert.equal(monsterFilterStatusText({ levelValues: [10, 20], min: null, max: 20, exclusive: true, hints }), 'Filtering levels up to 20 · Exclusive');
});

test('chunk label helper de-duplicates, sorts, and filters monster names', () => {
  const encountersIndex = new Map([
    ['1,2', ['Wisp', 'Death Tyrant', 'Goblin', 'Dragon', 'Wisp', 'Unknown', '', null]]
  ]);
  const levels = new Map([
    ['death tyrant', 105],
    ['dragon', 50],
    ['wisp', 30],
    ['goblin', 5]
  ]);
  const monsterLevelForName = name => levels.get(normalizeName(name)) ?? null;

  assert.deepEqual(
    chunkMonsterNames({
      encountersIndex,
      cx: 1,
      cy: 2,
      monsterLevelForName
    }),
    ['Death Tyrant', 'Dragon', 'Wisp', 'Goblin', 'Unknown']
  );
  assert.deepEqual(
    chunkMonsterNames({
      encountersIndex,
      cx: 1,
      cy: 2,
      monsterLevelForName,
      min: 20,
      max: 60
    }),
    ['Dragon', 'Wisp']
  );
  assert.deepEqual(
    chunkMonsterNames({
      encountersIndex,
      cx: 1,
      cy: 2,
      monsterLevelForName,
      searchRegex: createSearchRegex('wisp', true)
    }),
    ['Wisp']
  );
});

test('chunk label helper hides mixed-level chunks in exclusive mode', () => {
  const encountersIndex = new Map([
    ['1,2', ['Dragon', 'Wisp']],
    ['2,2', ['Dragon', 'Wisp', 'Goblin']]
  ]);
  const levels = new Map([
    ['dragon', 50],
    ['wisp', 30],
    ['goblin', 5]
  ]);
  const monsterLevelForName = name => levels.get(normalizeName(name)) ?? null;

  assert.deepEqual(
    chunkMonsterNames({
      encountersIndex,
      cx: 1,
      cy: 2,
      monsterLevelForName,
      min: 20,
      max: 60,
      exclusive: true
    }),
    ['Dragon', 'Wisp']
  );
  assert.deepEqual(
    chunkMonsterNames({
      encountersIndex,
      cx: 2,
      cy: 2,
      monsterLevelForName,
      min: 20,
      max: 60,
      exclusive: true
    }),
    []
  );
});

test('chunk label helper selects top monsters and identifies bosses', () => {
  const levels = new Map([
    ['death tyrant', 105],
    ['dragon', 50],
    ['wisp', 30]
  ]);
  const monsterLevelForName = name => levels.get(normalizeName(name)) ?? null;

  assert.deepEqual(
    selectTopMonster(['Wisp', 'Dragon', 'Death Tyrant'], monsterLevelForName),
    { name: 'Death Tyrant', level: 105 }
  );
  assert.deepEqual(
    selectTopMonster(['Unknown'], monsterLevelForName),
    { name: 'Unknown', level: null }
  );
  assert.equal(isBossMonster('Death Tyrant', monsterLevelForName), true);
  assert.equal(isBossMonster('Dragon', monsterLevelForName), false);
});

test('monster overview chooses stable power-of-two group spans by zoom', () => {
  assert.equal(monsterOverviewGroupSpan({ chunkScreenPx: 32 }), 1);
  assert.equal(monsterOverviewGroupSpan({ chunkScreenPx: 16 }), 8);
  assert.equal(monsterOverviewGroupSpan({ chunkScreenPx: 8 }), 16);
  assert.equal(monsterOverviewGroupSpan({ chunkScreenPx: 4 }), 32);
  assert.equal(monsterOverviewGroupSpan({ chunkScreenPx: 1 }), 32);
  assert.equal(monsterOverviewGroupSpan({ chunkScreenPx: 0 }), 32);
  assert.equal(monsterOverviewLevelLabel(45, 45), 'Lv 45');
  assert.equal(monsterOverviewLevelLabel(45, 105), 'Lv 45-105');
  assert.equal(monsterOverviewLevelLabel(null, null), 'Lv ?');
});

test('monster overview aggregates world-aligned groups and ranks common encounters', () => {
  const chunks = new Map([
    ['0,0', ['Wisp', 'Dragon']],
    ['1,0', ['Wisp', 'Goblin', 'Wisp']],
    ['3,3', ['Death Tyrant']],
    ['4,0', ['Goblin']]
  ]);
  const levels = new Map([
    ['Wisp', 30],
    ['Dragon', 50],
    ['Goblin', 5],
    ['Death Tyrant', 105]
  ]);
  const groups = buildMonsterOverviewGroups({
    cx0: 0,
    cx1: 7,
    cy0: 0,
    cy1: 3,
    span: 4,
    namesForChunk: (cx, cy) => chunks.get(`${cx},${cy}`) || [],
    monsterLevelForName: name => levels.get(name) ?? null
  });

  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0], {
    key: '4:0,0',
    chunkX: 0,
    chunkY: 0,
    span: 4,
    occupiedChunks: 3,
    centerChunkX: 1.8333333333333333,
    centerChunkY: 1.5,
    minLevel: 5,
    maxLevel: 105,
    levelLabel: 'Lv 5-105',
    distinctMonsters: 4,
    topMonsters: [
      { name: 'Wisp', level: 30, chunkCount: 2 },
      { name: 'Death Tyrant', level: 105, chunkCount: 1 },
      { name: 'Dragon', level: 50, chunkCount: 1 },
      { name: 'Goblin', level: 5, chunkCount: 1 }
    ]
  });
  assert.equal(groups[1].key, '4:4,0');
  assert.equal(groups[1].centerChunkX, 4.5);
  assert.equal(groups[1].centerChunkY, 0.5);
});

test('zone helpers preserve current level formatting and difficulty thresholds', () => {
  assert.equal(ZONE_BOSS_LEVEL, 105);
  assert.equal(formatZoneLevels(null), '');
  assert.equal(formatZoneLevels({ min: 20, max: 20 }), '20');
  assert.equal(formatZoneLevels({ min: 20, max: 40 }), '20-40');
  assert.equal(formatZoneLevels({ min: 20 }), '20+');
  assert.equal(formatZoneLevels({ max: 40 }), '≤40');
  assert.equal(formatZoneLevels({ min: '20', max: '40' }), '');

  assert.equal(zoneMaxLevel(null), null);
  assert.equal(zoneMaxLevel({ min: 20, max: 40 }), 40);
  assert.equal(zoneMaxLevel({ min: 60 }), 60);
  assert.equal(zoneMaxLevel({ min: '20', max: '40' }), null);

  assert.equal(zoneDifficultyStyle(Number.NaN).bg, '#4ade80');
  assert.equal(zoneDifficultyStyle(20).bg, '#4ade80');
  assert.equal(zoneDifficultyStyle(21).bg, '#a3e635');
  assert.equal(zoneDifficultyStyle(104).bg, '#ef4444');
  assert.equal(zoneDifficultyStyle(105).skull, true);
  assert.equal(monsterDifficultyColor(45), '#facc15');
  assert.equal(monsterDifficultyColor(null), null);
});

test('coordinate helpers convert between image, game, and floor spaces', () => {
  assert.equal(mapLat(25, 100, true), 75);
  assert.equal(mapLat(25, 100, false), 25);
  assert.deepEqual(
    gameXYFromLatLng({ lng: 8199.6, lat: -2.2 }, { imageWidth: 8192, imageHeight: 4096, invertY: true, clamp }),
    [8192, 4096]
  );
  assert.deepEqual(
    gameXYFromLatLng({ lng: 12.4, lat: 99.6 }, { imageWidth: 8192, imageHeight: 4096, invertY: false, clamp }),
    [12, 100]
  );

  assert.equal(floorConfig(FLOORS, 'unknown'), FLOORS.overworld);
  assert.equal(floorForX(4095, 4096), 'overworld');
  assert.equal(floorForX(4096, 4096), 'underground');
  assert.equal(floorLabelForX(4096, 4096), 'UG');
  assert.equal(floorLocalX(4200, 'underground', FLOORS), 104);
  assert.equal(globalFloorX(104, 'underground', FLOORS), 4200);
  assert.equal(clampFloorX(9000, 'underground', FLOORS, clamp), 8191);

  const toFloorLL = (floor, x, y) => ({ floor, x, y });
  const latLngBounds = (a, b) => ({ a, b });
  assert.deepEqual(
    floorBounds('underground', FLOORS, 4096, toFloorLL, latLngBounds),
    { a: { floor: 'underground', x: 4096, y: 0 }, b: { floor: 'underground', x: 8192, y: 4096 } }
  );
  assert.deepEqual(
    floorViewportBounds('overworld', FLOORS, 4096, toFloorLL, latLngBounds, 10, 20),
    { a: { floor: 'overworld', x: -10, y: -20 }, b: { floor: 'overworld', x: 4106, y: 4116 } }
  );
});

test('chunk label layouts distinguish dimensions and ordered names without delimiter collisions', () => {
  const cache = createChunkLabelLayoutCache();
  const layout = { html: '<span>50</span>', fontSize: '8px', compact: true };
  cache.set(32, 32, ['A|B', 'C'], layout);
  assert.deepEqual(cache.get(32, 32, ['A|B', 'C']), layout);
  assert.equal(cache.get(32, 32, ['A', 'B|C']), undefined);
  assert.equal(cache.get(32, 32, ['C', 'A|B']), undefined);
  assert.equal(cache.get(64, 32, ['A|B', 'C']), undefined);
  assert.equal(cache.get(32, 64, ['A|B', 'C']), undefined);
  layout.fontSize = '16px';
  assert.equal(cache.get(32, 32, ['A|B', 'C']).fontSize, '8px');
});

test('chunk label cache stays bounded while retaining recently used layouts', () => {
  const cache = createChunkLabelLayoutCache(2);
  cache.set(32, 32, ['A'], { html: 'A' });
  cache.set(32, 32, ['B'], { html: 'B' });
  cache.get(32, 32, ['A']);
  cache.set(32, 32, ['C'], { html: 'C' });
  assert.equal(cache.size, 2);
  assert.equal(cache.get(32, 32, ['B']), undefined);
  assert.equal(cache.get(32, 32, ['A']).html, 'A');
  cache.set(32, 32, ['A'], { html: 'updated' });
  assert.equal(cache.size, 2);
  assert.equal(cache.get(32, 32, ['A']).html, 'updated');
});

test('font or level invalidation clears layouts and advances the marker revision', () => {
  const cache = createChunkLabelLayoutCache();
  const revision = cache.revision;
  cache.set(32, 32, ['A'], { html: 'A' });
  cache.clear();
  assert.equal(cache.size, 0);
  assert.equal(cache.get(32, 32, ['A']), undefined);
  assert.equal(cache.revision, revision + 1);
  assert.throws(() => createChunkLabelLayoutCache(0), RangeError);
});

test('monster panning refreshes before exhausting its screen-space buffer', () => {
  const view = { x: 1000, y: 2000, zoom: 1, floor: 'overworld', width: 1280, height: 720 };
  assert.equal(monsterViewportBuffer(view), 192);
  assert.equal(monsterViewportNeedsRefresh(null, view), true);
  assert.equal(monsterViewportNeedsRefresh(view, { ...view }), false);
  assert.equal(monsterViewportNeedsRefresh(view, { ...view, x: 1095, y: 2095 }), false);
  for (const offset of [-96, 96]) {
    assert.equal(monsterViewportNeedsRefresh(view, { ...view, x: view.x + offset }), true);
    assert.equal(monsterViewportNeedsRefresh(view, { ...view, y: view.y + offset }), true);
  }
});

test('monster viewport reuse is invalidated by zoom, floor and viewport size changes', () => {
  const view = { x: 0, y: 0, zoom: 1, floor: 'overworld', width: 1280, height: 720 };
  for (const change of [{ zoom: 2 }, { floor: 'underground' }, { width: 1024 }, { height: 800 }]) {
    assert.equal(monsterViewportNeedsRefresh(view, { ...view, ...change }), true);
  }
  const mobile = { ...view, width: 390, height: 844 };
  assert.equal(monsterViewportBuffer(mobile), 130);
  assert.equal(monsterViewportNeedsRefresh(mobile, { ...mobile, x: 64 }), false);
  assert.equal(monsterViewportNeedsRefresh(mobile, { ...mobile, x: 65 }), true);
});
