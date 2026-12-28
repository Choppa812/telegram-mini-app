const BASE = 'https://gift-satellite.dev/api';
function listingSerial(item){
  for(const field of ['giftNumber','number','serial','num','serialNumber']){
    const raw=item[field];
    if((typeof raw==='number'||typeof raw==='string')&&/^\d+$/.test(raw)&&
      Number.isSafeInteger(Number(raw))&&Number(raw)>0)return {number:Number(raw)};
  }
  return {};
}
export const LISTING_MARKETS = Object.freeze(['tg', 'portals', 'mrkt', 'onchain']);
export const isRetiredMarket = market => typeof market==='string' && market.toLowerCase()==='tonnel';
import { fetchReadWithRetry } from './read-retry.js';

const temporary=new Set(['NETWORK_OR_TIMEOUT','HTTP_429','HTTP_500','HTTP_502','HTTP_503','HTTP_504']);
export const isTransientBookError=error=>temporary.has(error);
export const deniedBook=market=>market?.rows?.some?.(row=>['HTTP_401','HTTP_403'].includes(row?.error))===true;

export async function readCrossMarket(collection, key, fetcher = fetch, pause = ms => new Promise(resolve => setTimeout(resolve, ms)), backdrop = 'Black', model = '', {captureListings=false,parallelBooks=false,oneBook,retryMissing=false} = {}) {
  if (typeof collection !== 'string' || !/^[^\p{C}\\/]{1,80}$/u.test(collection) || !key) throw new Error('INVALID_CROSS_REQUEST');
  if (typeof backdrop !== 'string' || !/^[^\p{C}\\/]{1,80}$/u.test(backdrop)) throw new Error('INVALID_BACKDROP');
  if (model && (typeof model !== 'string' || !/^[^\p{C}\\/]{1,80}$/u.test(model))) throw new Error('INVALID_MODEL');
  if(retryMissing&&!oneBook){
    const result=await readCrossMarket(collection,key,fetcher,pause,backdrop,model,{captureListings,parallelBooks});
    const failed=result.rows.filter(row=>row.error);
    if(failed.length!==1||!isTransientBookError(failed[0].error))return result;
    // Retry just the incomplete read. A successful empty book has different
    // semantics and must not be refilled using stale offers.
    await pause(failed[0].error==='HTTP_429'?3000:1000);
    const retry=await readCrossMarket(collection,key,fetcher,pause,backdrop,model,{captureListings,oneBook:failed[0].market});
    return {...result,ok:retry.ok,rows:result.rows.map(row=>row===failed[0]?retry.rows[0]:row)};
  }
  if(parallelBooks){
    // Independent rate limits per marketplace. Each worker includes its
    // cooldown before another query for the same venue is possible.
    const all=await Promise.all(LISTING_MARKETS.map(name=>readCrossMarket(collection,key,fetcher,pause,backdrop,model,{captureListings,oneBook:name})));
    return {ok:all.every(result=>result.ok),collection,backdrop,model,rows:all.flatMap(result=>result.rows),writesPerformed:0};
  }
  const rows = [];
  for (const market of LISTING_MARKETS.filter(m=>!oneBook||m===oneBook)) {
    const url = new URL(`${BASE}/search/${market}/${encodeURIComponent(collection)}`);
    url.searchParams.set('backdrops', backdrop);
    if (model) url.searchParams.set('models', model);
    let response;
    try {
      response = await fetchReadWithRetry(url, { method: 'GET', headers: { Authorization: `Token ${key}`, Accept: 'application/json' }, redirect: 'error' }, fetcher, pause);
    } catch {
      rows.push({market,error:'NETWORK_OR_TIMEOUT'}); continue;
    }
    if (!response.ok) { rows.push({market,error:'HTTP_'+response.status}); continue; }
    let data;
    try { data = await response.json(); } catch {
      rows.push({market,error:'INVALID_JSON'}); continue;
    }
    if (!Array.isArray(data)) { rows.push({market,error:'INVALID_RESPONSE_SHAPE'}); continue; }
    const matched = data.filter(item => item?.backdropName === backdrop && (!model || item?.modelName === model) && (!item.currency || /^(ton|gram)$/i.test(item.currency)) && Number.isFinite(Number(item.normalizedPrice)) && Number(item.normalizedPrice) > 0)
      .sort((a,b)=>Number(a.normalizedPrice)-Number(b.normalizedPrice));
    const listings = matched.map(item => ({ model: item.modelName, price: Number(item.normalizedPrice),
      ...(captureListings && typeof item.slug==='string' && item.slug.length<=100 ? {slug:item.slug} : {}),
      ...(captureListings?listingSerial(item):{}) }));
    const floor=listings[0]?.price ?? null;
    const nearFloor = new Set(matched.filter(item=>item.normalizedPrice<=floor*1.08).map(item=>item.slug||item.giftId).filter(Boolean));
    rows.push({ market, count: listings.length, floor, fifth: listings[4]?.price ?? null, distinctNearFloor:nearFloor.size, listings,
      ...(captureListings ? {observedAt:Date.now()} : {}) });
    await pause(market === 'tg' ? 1500 : 550);
  }
  return { ok: rows.every(row=>!row.error), collection, backdrop, model, rows, writesPerformed: 0 };
}

export function crossMarketText(result, models = []) {
  if (!result?.ok && result?.rows?.length===LISTING_MARKETS.length) return ["Проверка цен неполная — автопокупка не менялась.",...result.rows.map(row=>row.error ? `${row.market}: ${row.error}` : `${row.market}: ${row.floor ?? "нет предложений"} TON, листингов ${row.count}`)].join("\n");
  if (!result?.ok) return `Цены по площадкам: ${result?.market ?? '?'} ${result?.reason || `HTTP ${result?.status ?? '?'}`}. Проверено площадок: ${result?.rows?.length || 0}/${LISTING_MARKETS.length}. Слоты не менялись.`;
  const price = value => Number.isFinite(value) ? value.toFixed(2) : '—';
  const lines = result.rows.map(row => `${row.market}: ${price(row.floor)} / ${price(row.fifth)} TON (1-е / 5-е), листингов ${row.count}${row.count === 50 ? '+' : ''}`);
  for (const model of models.slice(0, 8)) {
    const byMarket = result.rows.map(row => ({ market: row.market, price: row.listings.find(item => item.model === model)?.price ?? null })).filter(row => row.price !== null);
    lines.push(`${model}: ${byMarket.length ? byMarket.map(row => `${row.market} ${price(row.price)}`).join(', ') : 'нет среди первых 50 листингов площадок'}`);
  }
  return [`Gift Satellite — ${result.collection} ${result.model ? `${result.model} / ` : ''}${result.backdrop || 'Black'} по площадкам`, ...lines, result.model ? 'Поиск отфильтрован по конкретной модели и фону. Слоты не менялись.' : 'Отсутствие модели среди первых 50 листингов не означает отсутствия предложения. Слоты не менялись.'].join('\n');
}
