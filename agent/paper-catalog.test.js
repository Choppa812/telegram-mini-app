import test from 'node:test';
import assert from 'node:assert/strict';
import { paperCollection, paperCollections } from './paper-catalog.js';

const now = Date.parse('2026-10-12T12:00:00Z'), week = 7 * 86400000;
const name = 'B-Day Candle';
const sale = (id, age = 0, extra = {}) => ({
  _id: String(id), market: 'portals', collectionName: 'BDayCandle',
  modelName: 'Star', backdropName: 'Black', normalizedPrice: 12, slug: 'BDayCandle-' + id,
  soldAt: new Date(now - age).toISOString(), ...extra,
});
const pageOfSales = page => Array.from({ length: 20 }, (_, i) => sale(page * 20 + i, page * 20 + i));

function fixture({ collections = [{ name }], models = [{ name: 'Star', rarity: 200 }], detail = {},
  history = () => ({ content: [] }) } = {}) {
  const calls = [], delays = [];
  const fetcher = async (url, options) => {
    const body = options.body && JSON.parse(options.body);
    calls.push({ url, options, body });
    const data = url.pathname === '/api/gift/collections' ? collections :
      url.pathname.startsWith('/api/gift/models/') ? models :
      url.pathname.startsWith('/api/gift/collection/') ? detail :
      url.pathname.startsWith('/api/history/') ? history(body.page) : 404;
    if (typeof data === 'number') return { status: data, ok: false };
    if (data instanceof Error) throw data;
    return { status: 200, ok: true, json: async () => data };
  };
  const options = { now, fetcher, pause: async ms => { delays.push(ms); } };
  return { calls, delays, options, scan: extra => paperCollection(name, 'fixture', { ...options, ...extra }) };
}

test('all collection names are read once, deduplicated and validated', async () => {
  const collections = Array.from({ length: 157 }, (_, i) => ({ name: 'Gift ' + i }));
  const { calls, delays, options } = fixture({ collections: [...collections, collections[0]] });
  assert.deepEqual(await paperCollections('fixture', options), collections.map(c => c.name));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.pathname, '/api/gift/collections');
  assert.equal(calls[0].options.method, 'GET');
  assert.deepEqual(delays, [260]);
  for (const invalid of [[], {}, [null], [{ name }, { name: ' ' }], [{ name: '..' }]]) {
    await assert.rejects(paperCollections('fixture', fixture({ collections: invalid }).options), /INVALID_CATALOG/);
  }
  await assert.rejects(paperCollections('', options), /API_KEY_MISSING/);
  await assert.rejects(paperCollection('../user', 'fixture', options), /INVALID_PAPER_REQUEST/);
  assert.equal(calls.length, 1);
});

test('exact Black includes unsold and history-only models and raw unique events inside the seven-day window', async () => {
  const models = [{ name: 'Star', rarity: 200 }, { name: 'Unsold', rarity: 0 }, { name: 'Star' }];
  const sold = sale(1), other = sale(7, week, { modelName: 'New' });
  const content = [sale(0, -1), sold, sold, sale(2, 1, { backdropName: 'Onyx Black' }),
    sale(3, 1, { backdropName: 'black' }), sale(4, 1, { market: 'Tonnel' }),
    other, sale(8, week + 1)];
  const { scan, calls, delays } = fixture({ models, history: () => ({ content }) });
  const row = { collection: name, backdrop: 'Black' };
  assert.deepEqual(await scan(), { complete: true, modelsComplete: true, pages: 1, models: [
    { ...row, model: 'Star', modelSupply: 200, sales: [sold] },
    { ...row, model: 'Unsold', modelSupply: null, sales: [] },
    { ...row, model: 'New', modelSupply: null, sales: [other] },
  ] });
  assert.deepEqual(calls.map(c => [c.options.method, c.url.pathname]), [
    ['GET', '/api/gift/models/B-Day%20Candle'], ['POST', '/api/history/B-Day%20Candle'],
  ]);
  assert.deepEqual(calls[1].body, { page: 0, pageSize: 20, sortBy: 'date', backdrops: ['Black'] });
  assert.deepEqual(delays, [260, 520]);
  for (const { url, options } of calls) {
    assert.equal(url.origin, 'https://gift-satellite.dev');
    assert.equal(options.headers.Authorization, 'Token fixture');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
  }
});

test('fallback attributes recover missing model names without using permille as a supply', async () => {
  for (const models of [404, [], null, [{ name: 'Star', rarity: 17 }, {}]]) {
    const detail = { name, models: [{ name: 'Star', rarityPermille: 42 }, { name: 'Unsold', rarity: 30 }] };
    const { scan, calls } = fixture({ models, detail });
    const result = await scan();
    assert.ok(result.modelsComplete && result.complete);
    assert.deepEqual(result.models.map(m => [m.model, m.modelSupply, m.sales.length]),
      [['Star', models?.length ? 17 : null, 0], ['Unsold', null, 0]]);
    assert.equal(calls.at(-1).url.pathname, '/api/gift/collection/B-Day%20Candle');
  }
});

test('history remains available with a separate incomplete inventory flag when both dictionaries fail', async () => {
  for (const models of [404, [], { unexpected: true }]) {
    const { scan } = fixture({ models, detail: 404, history: page => ({ content: page ? [] : pageOfSales(0) }) });
    const first = await scan({ maxPages: 1 });
    assert.equal(first.complete, false);
    assert.equal(first.modelsComplete, false);
    assert.equal(first.models[0].modelSupply, null);
    assert.equal(first.models[0].sales.length, 20);
    const last = await scan({ cursor: first.cursor });
    assert.equal(last.complete, true);
    assert.equal(last.modelsComplete, false);
  }
  const bothEmpty = await fixture({ models: [], detail: { models: [] } }).scan();
  assert.deepEqual(bothEmpty, { models: [], complete: true, modelsComplete: false, pages: 1 });
});

test('large histories continue beyond sixty pages with a bounded serializable cursor and one inventory read', async () => {
  const { scan, calls } = fixture({ history: page => ({
    content: page < 60 ? pageOfSales(page) : [sale(1199, 1199), sale(1200, week)],
  }) });
  const a = await scan({ maxPages: 9999 });
  const b = await scan({ cursor: JSON.parse(JSON.stringify(a.cursor)) });
  const c = await scan({ cursor: JSON.parse(JSON.stringify(b.cursor)), now: now + 86400000 });
  assert.deepEqual([a, b, c].map(s => [s.complete, s.pages, s.models[0].sales.length]),
    [[false, 30, 600], [false, 30, 600], [true, 1, 1]]);
  assert.equal(c.models[0].sales[0]._id, '1200');
  assert.equal(c.cursor, undefined);
  assert.equal(calls.length, 62);
  assert.deepEqual(calls.slice(1).map(call => call.body.page), Array.from({ length: 61 }, (_, i) => i));
  assert.equal(a.cursor.tail.length, 20);
  assert.equal(b.cursor.tail.length, 20);
  await assert.rejects(scan({ cursor: { ...a.cursor, collection: 'Other' } }), /INVALID_PAPER_CURSOR/);
});

test('a time-limited step yields a cursor early, and a full page crossing the cutoff ends the scan', async () => {
  let time = 0;
  const { scan } = fixture({ history: page => ({ content: page
    ? Array.from({ length: 20 }, (_, i) => sale(i + 20, week + i))
    : pageOfSales(0) }) });
  const first = await scan({ clock: () => (time += 200000) });
  assert.equal(first.complete, false);
  assert.equal(first.pages, 1);
  const last = await scan({ cursor: first.cursor });
  assert.equal(last.complete, true);
  assert.equal(last.pages, 1);
  assert.deepEqual(last.models[0].sales, [sale(20, week)]);
});

test('pagination metadata can prove a full final page or reveal a truncated or wrong page', async () => {
  const history = page => ({ content: pageOfSales(page), page: { number: page, size: 20, totalElements: 40, totalPages: 2 } });
  const result = await fixture({ history }).scan();
  assert.equal(result.pages, 2);
  assert.equal(result.models[0].sales.length, 40);
  for (const page of [{ totalElements: 1 }, { totalPages: 2 }, { number: 1 }]) {
    await assert.rejects(fixture({ history: () => ({ content: [], page }) }).scan(), /HISTORY_PAGE/);
  }
});

test('when page counters are unreliable, verify actual end using dates or the next empty page',async()=>{
 const f=fixture({history:page=>({content:page===0?pageOfSales(0):page===1?[sale(25,27)]:[],page:{number:page,size:20,totalElements:-1,totalPages:-1}})});
 const result=await f.scan({verifyContent:true});
 assert.equal(result.pages,3);
 assert.equal(result.models[0].sales.length,21);
 assert.equal(result.complete,true);
 await assert.rejects(fixture({history:()=>({content:[],page:{totalElements:5}})}).scan({verifyContent:true}),/HISTORY_PAGE/);
});

test('missing, corrupt, unsorted and stalled sales are never mistaken for a complete empty history', async () => {
  for (const bad of [null, {}, { content: null }, { content: [], error: 'failed' }, { content: [sale(1, 4), sale(2, 2)] },
    ...[{ _id: '' }, { soldAt: 'bad' }, { modelName: null }, { normalizedPrice: 0 }, { normalizedPrice: true }, { backdropName: null },
      { collectionName: 'Different' }].map(values => ({ content: [sale(1, 0, values)] }))]) {
    await assert.rejects(fixture({ history: () => bad }).scan(), /HISTORY|MISSING_SALE_ID/);
  }
  await assert.rejects(fixture({ history: () => ({ content: pageOfSales(0) }) }).scan(), /STALLED_HISTORY/);
  const { scan } = fixture({ history: page => ({ content: page ? [sale(99)] : pageOfSales(0) }) });
  const { cursor } = await scan({ maxPages: 1 });
  await assert.rejects(scan({ cursor }), /UNSORTED_HISTORY/);
});

test('rate-limited history retries are paced and persistent read errors fail safely', async () => {
  const responses = [429, 503, { content: [] }];
  const { scan, delays } = fixture({ history: () => responses.shift() });
  const result = await scan();
  assert.equal(result.complete, true);
  assert.deepEqual(delays, [260, 520, 520, 800]);
  await assert.rejects(fixture({ history: () => 401 }).scan(), /READ_HTTP_401/);
  await assert.rejects(fixture({ history: () => 503 }).scan(), /READ_HTTP_503/);
  await assert.rejects(fixture({ history: () => new Error('private data') }).scan(), /^Error: READ_FAILED$/);
});
