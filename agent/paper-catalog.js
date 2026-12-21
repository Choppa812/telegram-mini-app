import { isRetiredMarket } from './cross.js';
import { fetchReadWithRetry } from './read-retry.js';

const BASE = 'https://gift-satellite.dev/api';
const WEEK = 7 * 86400000, PAGE_SIZE = 20, STEP_PAGES = 30;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const hasName = name => typeof name === 'string' && !!name.trim();
const validCollection = name => hasName(name) && name !== '.' && name !== '..' && !/[\\/\p{Cc}]/u.test(name);
// History may use the Telegram slug spelling, e.g. BDayCandle for B-Day Candle.
const collectionKey = name => hasName(name) ? name.normalize('NFKC').toLowerCase().replace(/[\s\p{Pd}'’]/gu, '') : '';

// Only these public catalogue and history reads are needed for paper discovery.
// Pace the first request too, as adjacent collections can run in separate jobs.
function reader(key, { fetcher = fetch, pause = wait }) {
  if (!hasName(key)) throw Error('API_KEY_MISSING');
  return async (path, body) => {
    const interval = body ? 520 : 260;
    await pause(interval);
    const options = {
      method: body ? 'POST' : 'GET', redirect: 'error',
      headers: { Authorization: 'Token ' + key, Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    };
    let response;
    try {
      response = await fetchReadWithRetry(new URL(BASE + path), options, fetcher, ms => pause(Math.max(interval, ms)));
    } catch { throw Error('READ_FAILED'); }
    if (!response.ok) throw Error('READ_HTTP_' + response.status);
    try { return await response.json(); } catch { throw Error('INVALID_JSON'); }
  };
}

export async function paperCollections(key, options = {}) {
  const rows = await reader(key, options)('/gift/collections');
  if (!Array.isArray(rows) || !rows.length || rows.some(row => !validCollection(row?.name))) throw Error('INVALID_CATALOG');
  return [...new Set(rows.map(row => row.name))];
}

async function inventory(name, path, read) {
  const supply = new Map();
  function collect(rows, withSupply) {
    if (!Array.isArray(rows) || !rows.length) return false;
    let complete = true;
    for (const row of rows) {
      if (!hasName(row?.name)) { complete = false; continue; }
      // The fallback gives rarityPermille, which is not the model supply.
      const count = withSupply && Number.isSafeInteger(row.rarity) && row.rarity > 0 ? row.rarity : null;
      supply.set(row.name, supply.get(row.name) ?? count);
    }
    return complete;
  }
  const primary = await read('/gift/models/' + path).catch(() => null);
  let modelsComplete = collect(primary, true);
  if (!modelsComplete) {
    const detail = await read('/gift/collection/' + path).catch(() => null);
    if (detail?.name == null || collectionKey(detail.name) === collectionKey(name)) {
      modelsComplete = collect(detail?.models, false);
    }
  }
  return { supply, modelsComplete };
}

function lastPage(data, page) {
  const count = data?.content?.length;
  if (!Array.isArray(data?.content) || count > PAGE_SIZE || data.error || data.ok === false || data.success === false) {
    throw Error('INVALID_HISTORY');
  }
  if (data.page == null) return count < PAGE_SIZE;
  const { number = page, size = PAGE_SIZE, totalPages, totalElements } = data.page;
  if (typeof data.page !== 'object' || Array.isArray(data.page) || number !== page ||
      !Number.isSafeInteger(size) || size <= 0 || size > PAGE_SIZE || count > size ||
      [totalPages, totalElements].some(n => n !== undefined && (!Number.isSafeInteger(n) || n < 0))) {
    throw Error('INVALID_HISTORY_PAGE');
  }
  if (totalElements !== undefined && count !== Math.max(0, Math.min(size, totalElements - page * size))) {
    throw Error('INCOMPLETE_HISTORY_PAGE');
  }
  if (totalPages !== undefined) {
    if ((!count && page < totalPages && (page || totalPages > 1)) || (count && page >= totalPages) ||
        (totalElements > 0 && Math.ceil(totalElements / size) !== totalPages)) throw Error('INVALID_HISTORY_PAGE');
    return page + 1 >= totalPages;
  }
  return totalElements === undefined ? count < size : (page + 1) * size >= totalElements;
}

// Each step is a delta. Merge by model, preserving the initial supply. A
// cursor pins the seven-day window and carries the boundary page for overlap.
export async function paperCollection(name, key, options = {}) {
  const { cursor, maxPages = STEP_PAGES, clock = Date.now } = options;
  const now = cursor?.now ?? options.now ?? Date.now();
  if (!validCollection(name) || !Number.isSafeInteger(now) || !Number.isSafeInteger(maxPages) || maxPages < 1) {
    throw Error('INVALID_PAPER_REQUEST');
  }
  if (cursor != null && (cursor.collection !== name || cursor.now !== now || !Number.isSafeInteger(cursor.page) ||
      cursor.page < 1 || !Number.isSafeInteger(cursor.oldest) || typeof cursor.modelsComplete !== 'boolean' ||
      !Array.isArray(cursor.tail) || !cursor.tail.length || cursor.tail.length > PAGE_SIZE || !cursor.tail.every(hasName))) {
    throw Error('INVALID_PAPER_CURSOR');
  }
  const read = reader(key, options), path = encodeURIComponent(name);
  const history = page => read('/history/' + path, { page, pageSize: PAGE_SIZE, sortBy: 'date', backdrops: ['Black'] });
  const deadline = clock() + 180000; // Leave room for read retries and saving the step within 300 s.
  let page = cursor?.page ?? 0, oldest = cursor?.oldest ?? Infinity, pages = 0;
  // Finish both concurrent reads before returning control to the queue. An
  // early history failure must not leave the inventory retrying in background.
  const [inventoryRead, historyRead] = await Promise.allSettled([
    cursor ? { supply: new Map(), modelsComplete: cursor.modelsComplete } : inventory(name, path, read),
    history(page),
  ]);
  if (historyRead.status === 'rejected') throw historyRead.reason;
  if (inventoryRead.status === 'rejected') throw inventoryRead.reason;
  const { supply, modelsComplete } = inventoryRead.value;
  const groups = new Map(), seen = new Set(cursor?.tail);
  function modelRow(model) {
    if (!groups.has(model)) groups.set(model, {
      collection: name, model, backdrop: 'Black', modelSupply: supply.get(model) ?? null, sales: [],
    });
    return groups.get(model);
  }
  for (const model of supply.keys()) modelRow(model);
  const result = complete => ({ complete, modelsComplete, models: [...groups.values()], pages });
  while (true) {
    const data = pages ? await history(page) : historyRead.value;
    let last;
    try { last = lastPage(data, page); }
    catch(error) {
      // Some filtered responses use estimated or sentinel page totals. In
      // that case require the actual sales to cross our cutoff, or explicitly
      // fetch the next page until an empty response. Never skip a full page.
      if(!options.verifyContent || !['INVALID_HISTORY_PAGE','INCOMPLETE_HISTORY_PAGE'].includes(error.message))throw error;
      if(!data.content.length&&(!page&&Number(data.page?.totalElements)>0||
        Number(data.page?.totalElements)>page*PAGE_SIZE))throw error;
      last=!data.content.length;
    }
    const previousCount = seen.size;
    let previousTime = Infinity;
    for (const sale of data.content) {
      if (!hasName(sale?._id)) throw Error('MISSING_SALE_ID');
      const time = Date.parse(sale.soldAt);
      if (typeof sale.soldAt !== 'string' || !Number.isFinite(time)) throw Error('INVALID_HISTORY');
      if (time > previousTime) throw Error('UNSORTED_HISTORY');
      previousTime = time;
      if (seen.has(sale._id)) continue;
      if (time > oldest) throw Error('UNSORTED_HISTORY');
      seen.add(sale._id);
      oldest = time;
      if (time > now || time < now - WEEK || isRetiredMarket(sale.market)) continue;
      if (!hasName(sale.backdropName)) throw Error('INVALID_HISTORY');
      if (sale.backdropName !== 'Black') continue;
      if (sale.collectionName != null && collectionKey(sale.collectionName) !== collectionKey(name)) throw Error('INVALID_HISTORY');
      const price = typeof sale.normalizedPrice === 'string' ? Number(sale.normalizedPrice) : sale.normalizedPrice;
      if (!hasName(sale.modelName) || !Number.isFinite(price) || price <= 0) throw Error('INVALID_HISTORY');
      modelRow(sale.modelName).sales.push(sale);
    }
    pages++;
    page++;
    if (last || oldest < now - WEEK) return result(true);
    if (seen.size === previousCount) throw Error('STALLED_HISTORY');
    if (pages >= Math.min(maxPages, STEP_PAGES) || clock() >= deadline) {
      return { ...result(false), cursor: { collection: name, now, page, oldest, modelsComplete,
        tail: data.content.map(sale => sale._id) } };
    }
  }
}
