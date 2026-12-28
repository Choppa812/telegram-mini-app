import { evaluateValue } from './value-strategy.js';
import { BUY_MARKETS, marketName } from './opportunities.js';
import { LISTING_MARKETS } from './cross.js';
import { fetchReadWithRetry } from './read-retry.js';

export const VALUE_VERSION=5;
export const giftKey=row=>JSON.stringify([row.collection,row.model,row.backdrop]);
// The old "all" approval covered three markets. Only "all4" includes Marketapp.
// Neither scope is an exchange or a source of trades.
export const ALL_BUY_MARKETS=Object.freeze({...BUY_MARKETS,onchain:'autobuyOnchain'});
export const supportsVenue=venue=>typeof venue==='string'&&Object.hasOwn(BUY_MARKETS,venue);
export const supportsBidVenue=venue=>venue==='all4'||venue==='all'||supportsVenue(venue);
export const venueLabel=market=>market==='all4'?'Telegram, Portals, MRKT и Marketapp (Onchain)':
 market==='all'?'Telegram, Portals и MRKT':market==='onchain'?'Marketapp (Onchain)':
 supportsVenue(market)?{telegram:'Telegram',portals:'Portals',mrkt:'MRKT'}[market]:'—';
export const venueFlags=venue=>({
 ...Object.fromEntries(Object.entries(BUY_MARKETS).map(([name,key])=>[key,venue==='all4'||venue==='all'||venue===name])),
 ...(venue==='all4'?{autobuyOnchain:true}:{}),
 autobuyTonnel:false,
});
// Only the original three fields are mandatory on legacy snapshots. An
// absent Onchain flag can never verify an enabled Marketapp subscription.
// A boolean Tonnel echo is immaterial, but unrecognised switches block writes.
export const buySwitches=Object.freeze(Object.values(BUY_MARKETS));
export const allBuySwitches=Object.freeze(Object.values(ALL_BUY_MARKETS));
export function knownBuySwitches(slot){
 return !!slot&&Object.keys(slot).every(k=>!/^autobuy/i.test(k)||buySwitches.includes(k)||
   k==='autobuyTonnel'&&typeof slot[k]==='boolean'||
   k==='autobuyOnchain'&&(slot[k]===undefined||typeof slot[k]==='boolean'));
}
export const sameBuySwitches=(slot,flags)=>knownBuySwitches(slot)&&knownBuySwitches(flags)&&
 (slot.autobuyOnchain===true)===(flags.autobuyOnchain===true)&&
 buySwitches.every(k=>typeof flags[k]==='boolean'&&slot[k]===flags[k]);
export const matchesVenue=(s,venue)=>supportsBidVenue(venue)&&sameBuySwitches(s,venueFlags(venue));
// Display the explicit booleans independently of any extra fields.
// This is not a write guard. Never use it to adopt or update a subscription.
export const threeSwitchesOn=slot=>buySwitches.every(k=>slot?.[k]===true);
export const fourSwitchesOn=slot=>allBuySwitches.every(k=>slot?.[k]===true);
const extraSwitches=slot=>Object.keys(slot).filter(k=>/^autobuy[a-z]{1,24}$/i.test(k)&&
 !allBuySwitches.includes(k)&&(k!=='autobuyTonnel'||typeof slot[k]!=='boolean'))
 .slice(0,3).map(k=>k+(slot[k]===true?' включён':slot[k]===false?' выключен':slot[k]==null?' без значения':' нестандартный тип'));

export function buyVenueStatus(slot){
 const markets=[],missing=[];
 for(const [name,key] of Object.entries(ALL_BUY_MARKETS)){
  if(slot[key]===true)markets.push(venueLabel(name));
  else if(slot[key]!==false)missing.push(venueLabel(name));
 }
 const summary=[markets.join(', ')||(missing.length?'нет подтверждённых':'нет'),
  ...(missing.length?['нет данных по '+missing.join(', ')]:[]),
  ...(!knownBuySwitches(slot)?[extraSwitches(slot).join(', ')||'нестандартные настройки']:[])].join(' · ');
 return {markets,summary};
}

export function venueCosts(raw=process.env.VALUE_MARKET_FEES) {
 const override=raw?JSON.parse(raw):{};
 const result={};
 for(const market of Object.keys(ALL_BUY_MARKETS)){
  const row=override[market];
  if(!row)continue;
  for(const field of ['buyFee','sellFee','transfer','delayHours']){
   const n=row[field];
   if(n!==undefined&&(!Number.isFinite(n)||n<0||field.endsWith('Fee')&&n>=1))throw Error('INVALID_MARKET_COST');
  }
  if(row.blocked!==undefined&&typeof row.blocked!=='boolean')throw Error('INVALID_MARKET_COST');
  result[market]=row;
 }
 return result;
}

// Supply is supplementary. Missing metadata must not turn a model into a rare one.
export async function readModelSupply(collection,key,fetcher=fetch){
 if(!key||!collection||/[\\/\p{C}]/u.test(collection))return {};
 try{
  const url=new URL('https://gift-satellite.dev/api/gift/models/'+encodeURIComponent(collection));
  const result=await fetchReadWithRetry(url,{method:'GET',redirect:'error',headers:{Authorization:'Token '+key,Accept:'application/json'}},fetcher);
  if(!result.ok)return {};
  const data=await result.json();
  if(!Array.isArray(data))return {};
  return Object.fromEntries(data.filter(r=>typeof r?.name==='string'&&Number.isSafeInteger(r.rarity)&&r.rarity>0).map(r=>[r.name,r.rarity]));
 }catch{return {};}
}

export function priceContext(run,collection,model){
 const group=run?.peers?.[collection]||[];
 return {modelSupply:run?.supply?.[collection]?.[model]??null,
  peerMedians:Array.isArray(group)?group.filter(([name])=>name!==model).map(([,price])=>price):[]};
}

export function valuePick(target,history,market,{now,balance,cap,context={},venue,allowWatch=true,fees=venueCosts(),paperStudy=false}){
 if(!history?.ok||!history.complete||!Array.isArray(history.valueSales)||history.historyDays<7)return {reason:'EXACT_SALES_UNAVAILABLE'};
 if(!market?.ok||!Array.isArray(market.rows)||!LISTING_MARKETS.every(name=>
   market.rows.some(row=>!row.error&&marketName(row.market)===marketName(name))))return {reason:'EXACT_MARKET_UNAVAILABLE'};
 const {collection,model,backdrop}=target;
 if(backdrop!=='Black'||!(balance>0)||!(cap>0))return {reason:'INVALID_PRICE'};
 const score=evaluateValue({collection,model,backdrop,now,sales:history.valueSales,market,historyDays:history.historyDays,
   peerMedians:context.peerMedians??[],modelSupply:context.modelSupply??undefined,balance,cap,fees,paperStudy});
 const eligible=o=>supportsVenue(o.market)&&(!venue||o.market===venue)&&Number.isFinite(o.price)&&o.price>0&&
   o.price<=cap&&o.price*(1+Math.max(.03,o.buyFee))+o.transfer<=balance+1e-8;
 const offer=score.offers.find(eligible);
 const chosen=offer||(allowWatch&&score.watch.find(eligible));
 if(!chosen)return {reason:score.reason||'NO_VERIFIED_VENUE'};
 const value={...chosen,watch:!offer,historyDays:history.historyDays,modelSupply:context.modelSupply??null};
 return {value,ceiling:value.price};
}

export function valueOrder(a,b){
 return Number(!!a.value.paperOnly)-Number(!!b.value.paperOnly)||Number(a.value.watch)-Number(b.value.watch)||b.value.score-a.value.score||
  b.value.hits72-a.value.hits72||b.value.week-a.value.week||giftKey(a).localeCompare(giftKey(b));
}
export function selectValue(rows,count){
 const seen=new Set(),out=[];
 let chill=0;
 for(const row of rows.filter(r=>r.value&&r.backdrop==='Black').sort(valueOrder)){
  if(out.length>=count)break;
  if(seen.has(giftKey(row)))continue;
  if(row.collection==='Chill Flame'&&++chill>3)continue;
  out.push(row);seen.add(giftKey(row));
 }
 return out;
}
export function valueLabel(v){
 if(v.market==='all'||v.market==='all4')return venueLabel(v.market)+' · единый лимит';
 return `${venueLabel(v.market)} · ${v.mode==='limit'?'реже · ':''}${v.watch?'резерв':'есть последующий спрос'}`;
}
export function valueDetail(v){
 if(v.market==='all'||v.market==='all4')return [
  `${valueLabel(v)} ${v.price.toFixed(2)} TON × 1.`,
  ...(v.allIn===true?['Комиссия покупки и доставка уже включены в лимит.'+
   (Number.isFinite(v.itemPrice)?` Расчётная цена самого подарка — до ${v.itemPrice.toFixed(2)} TON.`:'')]:[]),
  `Всего продано разных экземпляров за сутки — ${v.day}, за неделю — ${v.week}.`,
  ...(Number.isFinite(v.median7)&&Number.isSafeInteger(v.askCount)&&Number.isFinite(v.askMedian)?
   [`Медиана продаж за неделю ${v.median7.toFixed(2)} TON. В продаже разных экземпляров — ${v.askCount}, медиана предложений ${v.askMedian.toFixed(2)} TON.`]:[]),
  `Ориентир продажи ${v.exit.toFixed(2)} TON. Расчётный запас после расходов ${v.net.toFixed(2)} TON.`
 ].join('\n');
 if(v.mode==='limit')return [
  valueLabel(v),`Разных номеров за 24 ч / 7 дн. — ${v.day} / ${v.week}. На площадке за неделю — ${v.routeWeek}. По цене выхода или выше — ${v.demand}.`,
  ...(v.coverage===3?[`Предложения 3/4, нет ответа от ${v.missingMarket}. Увеличен запас после комиссий.`]:[]),
  ...(v.fallbackMode?.includes('lower')?[`Ориентир продажи снижен с ${v.baseExit.toFixed(2)} до ${v.exit.toFixed(2)} TON по подтверждённым сделкам.`]:[]),
  `По ставке или дешевле за неделю — ${v.entries}. Последующий спрос за 24 / 72 ч — ${v.hits24} / ${v.hits72}.`,
  ...(Number.isSafeInteger(v.entries30)?[`За 30 дней сопоставимых цен в лимите — ${v.entries30}. Из них с последующим спросом за 72 ч — ${v.hits30}.`]:[]),
  `Ориентир продажи ${v.exit.toFixed(2)} TON. Покупка ${+(v.buyFee*100).toFixed(2)}%, продажа ${+(v.sellFee*100).toFixed(2)}%, прочие ${v.transfer} TON. Расчётный запас ${v.net.toFixed(2)} TON.`
 ].join('\n');
 const premium=Number.isFinite(v.premium)?`${(v.premium*100).toFixed(1)}%`:'недостаточно аналогов';
 return [valueLabel(v),`Разных экземпляров за сутки и неделю ${v.day} / ${v.week}. История до ${v.historyDays} дн.`,
  `Премия к другим Black в коллекции ${premium}. Тираж модели ${v.modelSupply??'неизвестен'}.`,
  `После дешёвых сделок спрос за 24 / 72 ч подтверждался ${v.hits24} / ${v.hits72} раз.`,
  `Ориентир продажи ${v.exit.toFixed(2)} TON. Расчётные комиссии покупки ${+(v.buyFee*100).toFixed(2)}%, продажи ${+(v.sellFee*100).toFixed(2)}%, прочие расходы ${v.transfer} TON.`
 ].join('\n');
}
