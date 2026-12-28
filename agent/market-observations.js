import { BUY_FEE, marketName } from './opportunities.js';
import {ALL_BUY_MARKETS as BUY_MARKETS,venueCosts} from './value-policy.js';
import { readSatellite } from './satellite.js';

export async function captureMarketObservation({store,runId,slotId,market,key,reader=readSatellite}) {
  const [profile, slots] = await Promise.all([
    reader('/user/me',{},key,'token'), reader('/user/subscriptions',{},key,'token'),
  ]);
  const balance = Number(profile.data?.tonBalance);
  if (!profile.ok || profile.data?.tonBalance==null || !Number.isFinite(balance) || balance<0 || !slots.ok || !Array.isArray(slots.data)) return null;
  const slot = slots.data.find(row => row._id === slotId);
  if (!slot || slot.collectionName!==market.collection || slot.modelNames?.length!==1 || slot.modelNames[0]!==market.model ||
      slot.backdropNames?.length!==1 || slot.backdropNames[0]!==market.backdrop ||
      slot.symbolNames?.length || String(slot.numberPattern??'').trim()) return null;
  const limit = Number(slot.portalsAutobuyMaxPrice);
  if (!Number.isFinite(limit) || limit<=0) return null;
  const enabled = profile.data.isAutobuyEnabled===true && slot.portalsAutobuy===true && Number(slot.portalsAutobuyQuantity)>0;
  const markets = market.rows.filter(row => slot[BUY_MARKETS[marketName(row.market)]]===true);
  if (!markets.length) return null;
  const fees=store.allMarkets?venueCosts():{};
  const reason=(row,item)=>{
    const fee=fees[marketName(row.market)];
    const delivered=item.price*(1+Math.max(BUY_FEE,fee?.buyFee??0))+(fee?.transfer??0);
    if(!enabled||fee?.blocked)return 'inactive';
    if((store.allMarkets?delivered:item.price)>limit+1e-8)return 'limit';
    return delivered>balance+1e-8?'balance':'eligible';
  };
  const observations = markets.flatMap(row => (row.listings||[]).slice(0,3).map(item => ({
    market:marketName(row.market), observedAt:row.observedAt, slug:item.slug??null, price:item.price,
    reason:reason(row,item),
  })));
  const snapshot = {slotId,collection:market.collection,model:market.model,backdrop:market.backdrop,accountAt:Date.now(),
    balance,limit,enabled,markets:markets.map(row=>marketName(row.market)),
    marketsChecked:markets.filter(row=>!row.error).length,observations};
  await store.saveMarketObservation(runId,snapshot);
  return snapshot;
}

export function observationText(snapshots) {
  const entries = new Map();
  for (const saved of [...snapshots].sort((a,b)=>a.accountAt-b.accountAt)) {
    for (const item of saved.observations) {
      const id = JSON.stringify([item.market,item.slug,item.price,...(item.slug?[]:[item.observedAt,saved.slotId])]);
      entries.set(id,{...item,model:saved.model,collection:saved.collection,limit:saved.limit,balance:saved.balance});
    }
  }
  const rows = [...entries.values()];
  const count = reason => rows.filter(item=>item.reason===reason).length;
  return [`Журнал за 7 дней: снимков ${snapshots.length}, из них неполных ${snapshots.filter(row=>row.marketsChecked<row.markets.length).length}. Объявлений в выборке ${rows.length}. Для повторных показов взято последнее наблюдение при той же цене.`,
    `Выше ставки ${count('limit')}, не хватало баланса ${count('balance')}, автобай выключен ${count('inactive')}, проходили по цене и балансу ${count('eligible')}.`,
    ...rows.filter(item=>item.reason==='eligible').sort((a,b)=>b.observedAt-a.observedAt).slice(0,5).map(item=>
      `${item.slug||`${item.collection} / ${item.model}`} · ${item.market}: ${item.price.toFixed(2)} TON при ставке ${item.limit.toFixed(2)}, баланс ${item.balance.toFixed(2)} TON.`),
    'До трёх самых дешёвых объявлений с каждой включённой площадки за снимок. Время показа и состояние счёта взяты из соседних запросов. Данных о перебитых ставках здесь нет.'];
}
