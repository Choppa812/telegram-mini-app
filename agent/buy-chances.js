import { randomUUID } from 'node:crypto';
import { readSatellite } from './satellite.js';
import { readVariant } from './variants.js';
import { splitTelegramText } from './portfolio-research.js';
import { LISTING_MARKETS, readCrossMarket } from './cross.js';
import { competitivePrice } from './competitive.js';
import { BUY_FEE, marketName, compareBids } from './opportunities.js';
import {ALL_BUY_MARKETS as BUY_MARKETS,venueCosts} from './value-policy.js';
import { captureMarketObservation, observationText } from './market-observations.js';

const DAY = 86400000;

export function countBuyChances(sales,{now,markets,limit,balance,allIn=false,fees={}}) {
 const day = {market:0,underLimit:0,affordable:0}, week = {...day};
 const seen = new Set();
 let min = null;
 for(const sale of sales){
  const date=Date.parse(sale.soldAt), price=Number(sale.normalizedPrice);
  if(!Number.isFinite(date)||date<now-7*DAY||date>now||!Number.isFinite(price)||price<=0||
   !markets.includes(marketName(sale.market)))continue;
  if(sale._id&&seen.has(sale._id))continue;
  if(sale._id)seen.add(sale._id);
  min=min===null?price:Math.min(min,price);
  const cost=fees[marketName(sale.market)];
  const total=price*(1+Math.max(BUY_FEE,cost?.buyFee??0))+(cost?.transfer??0);
  for(const totals of date>=now-DAY?[day,week]:[week]){
   totals.market++;
   if((allIn?total:price)>limit+1e-8||cost?.blocked)continue;
   totals.underLimit++;
   if(total<=balance+1e-8) totals.affordable++;
  }
 }
 return {day,week,min};
}

function snapshotSlot(slot,index) {
 const markets=Object.keys(BUY_MARKETS).filter(market=>slot[BUY_MARKETS[market]]===true);
 const limit=Number(slot.portalsAutobuyMaxPrice);
 const collection=slot.collectionName, model=slot.modelNames?.[0], backdrop=slot.backdropNames?.[0];
 const result={id:slot._id,number:index+1,collection,model,backdrop,markets,limit};
 if(!collection)return {...result,skip:'пустой слот'};
 if(slot.portalsAutobuy!==true||!(Number(slot.portalsAutobuyQuantity)>0))return {...result,skip:'автобай выключен или количество исчерпано'};
 if(slot.modelNames?.length!==1||slot.backdropNames?.length!==1||backdrop!=='Black'||
  slot.symbolNames?.length||String(slot.numberPattern??'').trim()){
  return {...result,skip:'нестандартные фильтры слота'};
 }
 if(!Number.isFinite(limit)||limit<=0||!markets.length)return {...result,skip:'нет рабочего лимита или площадок'};
 return result;
}

const enqueueStep = (enqueue,run,attempt='step') => enqueue('catalog-scan',
 {kind:'buy-chances',run:run.id,index:run.index},
 {idempotencyKey:`${run.id}:buy-chances:${run.index}:${attempt}`,retentionSeconds:DAY/1000});

export async function startBuyChances({store,key,enqueue,reader=readSatellite,now=Date.now()}) {
 const lease=await store.acquireChancesLease();
 if(!lease)return 'Отчёт «Шансы покупки» уже собирается.';
 let run, attempt='step';
 try {
  const existing=await store.getChancesRun();
  if(existing&&now-existing.startedAt<DAY&&(!existing.finishedAt||!existing.notifiedAt)){
   run=existing;
   attempt=`resume:${Math.floor(now/60000)}`;
  }else{
   const [profile,slots]=await Promise.all([
    reader('/user/me',{},key,'token'),reader('/user/subscriptions',{},key,'token'),
   ]);
   const balance=Number(profile.data?.tonBalance);
   if(!profile.ok||profile.data?.tonBalance==null||!Number.isFinite(balance)||balance<0||
    !slots.ok||!Array.isArray(slots.data))throw Error('ACCOUNT_READ_FAILED');
   run={id:randomUUID(),startedAt:now,balance,globalEnabled:profile.data.isAutobuyEnabled,index:0,
    slots:slots.data.map(snapshotSlot),results:[]};
   if(!run.slots.length)return 'У аккаунта нет слотов для проверки.';
   await store.saveChancesRun(run);
  }
 }finally{await store.releaseChancesLease(lease);}
 await enqueueStep(enqueue,run,attempt);
 return `«Шансы покупки»: проверено ${run.index}/${run.slots.length} слотов. Итог придёт в этот чат.`;
}

function reportText(run) {
 const numbers=run.results.filter(result=>result.count);
 const money=value=>Number(value).toFixed(2);
 const day=pair=>`${pair.day.affordable}/${pair.week.affordable}`;
 const date=new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Moscow'}).format(run.startedAt);
 const lines=run.results.map(result=>{
  const {slot,count}=result;
  const title=`№${slot.number} ${[slot.collection,slot.model,slot.backdrop].filter(Boolean).join(' / ')}`;
  if(!count)return `${title} — ${slot.skip||'история недоступна'}.`;
  const perPeriod=field=>`${count.day[field]}/${count.week[field]}`;
  const comparison=result.comparison;
  const bids=comparison?.scenarios.map(s=>`${money(s.price)} → ${s.day}/${s.week}`).join(', ');
  const filters=[comparison?.suspicious?`аномально дешёвых ${comparison.suspicious}`:null,
   comparison?.repeated?`повторных продаж ${comparison.repeated}`:null].filter(Boolean).join(', ');
  const summary=`${title}, лимит ${money(slot.limit)} TON. ${perPeriod('market')} продаж на площадках слота, ${perPeriod('underLimit')} в пределах ставки, ${day(count)} по цене и балансу с комиссией. Мин. сделка: ${count.min===null?'—':money(count.min)+' TON'}${result.complete?'':' (история неполная)'}.`;
  return comparison?`${summary}\nСравнение ставок (TON → разные подарки за 24 ч/7 д): ${bids||'нет расчётного потолка'}.${filters?' Исключено '+filters+'.':''}`:summary;
 });
 const extra=(value,row)=>value.week-row.comparison.current.week;
 const suggestions=numbers.flatMap(row=>{
  const comparison=row.comparison;
  const candidate=comparison?.trial||comparison?.scenarios.at(-1);
  return candidate&&candidate.price>row.slot.limit&&extra(candidate,row)>=2?[{row,candidate}]:[];
 }).sort((a,b)=>extra(b.candidate,b.row)-extra(a.candidate,a.row)||b.candidate.net-a.candidate.net).slice(0,5);
 return [
  `Шансы покупки за 24 ч / 7 дней. Снимок на ${date} МСК, баланс ${money(run.balance)} TON.`,
  `Проверено слотов: ${run.slots.length}. С данными: ${numbers.length}, из них с полной историей за 7 дней: ${numbers.filter(result=>result.complete).length}.`,
  `Слотов с хотя бы одной сделкой в пределах лимита и баланса: ${numbers.filter(result=>result.count.day.affordable>0).length} за сутки и ${numbers.filter(result=>result.count.week.affordable>0).length} за неделю.`,
  ...(run.globalEnabled!==true?['Глобальный автобай выключен или его статус недоступен. Цифры ниже показывают только прохождение фильтров цены.']:[]),
  ...(suggestions.length?['Ставки для отдельного согласования. Запас указан после 3% покупки и резерва 2% на продажу, до переводов.',
   ...suggestions.map(({row,candidate})=>`${row.slot.collection} / ${row.slot.model}: ${money(row.slot.limit)} → ${money(candidate.price)} TON, +${extra(candidate,row)} сделок за неделю, запас ${money(candidate.net)} TON${candidate.spread!==undefined?', узкий разброс цен':''}.`)]:[]),
  ...(run.journal||[]),
  ...lines,
  'Источник — завершённые сделки Gift Satellite. Считаем по текущим лимитам, доступному сейчас балансу и 3% комиссии. История не показывает, увидел ли автобай объявление раньше других покупателей.',
 ].join('\n');
}

export async function processBuyChances(message,{store,key,send,enqueue,readSales=readVariant,marketReader=readCrossMarket,reader=readSatellite}) {
 const lease=await store.acquireChancesLease();
 if(!lease)throw Error('BUY_CHANCES_BUSY');
 let run;
 try {
  run=await store.getChancesRun();
  if(!run||run.id!==message.run||run.notifiedAt)return;
  if(run.index===message.index&&run.index<run.slots.length){
   const slot=run.slots[run.index];
   const row={slot};
   if(!slot.skip){
    let result;
    try {result=await readSales(slot.collection,slot.model,slot.backdrop,key,{now:run.startedAt,maxPages:12,includeSales:true,excludeRetiredMarkets:true});}
    catch { result=null; }
    if(result?.ok){
     row.complete=result.complete;
     row.count=countBuyChances(result.sales,{now:run.startedAt,markets:slot.markets,limit:slot.limit,balance:run.balance,
      allIn:store.allMarkets===true,fees:store.allMarkets?venueCosts():{}});
    }
    if(slot.id&&store.saveMarketObservation){
     try {
      const market=await marketReader(slot.collection,key,undefined,undefined,slot.backdrop,slot.model,{captureListings:true});
      const observed=await captureMarketObservation({store,runId:run.id,slotId:slot.id,market,key,reader});
      const floors=market.rows.filter(m=>Number.isFinite(m.floor)&&m.floor>0).map(m=>m.floor);
      const stableHistory=result?.ok&&result.complete&&result.day?.count>=2&&result.week?.count>=8&&
        result.day.q1>=result.week.q1*.5&&result.week.q1>=result.week.median*.5;
      if(observed?.enabled&&observed.marketsChecked===observed.markets.length&&market.ok&&market.rows.length===LISTING_MARKETS.length&&floors.length&&stableHistory){
       const cap=competitivePrice({ceiling:observed.balance/(1+BUY_FEE),day:result.day.q1,week:result.week.q1,floor:Math.min(...floors)});
       if(!store.allMarkets&&observed.markets.length===slot.markets.length&&observed.markets.every(market=>slot.markets.includes(market))&&observed.limit===slot.limit){
        row.comparison=compareBids(result.sales,{now:run.startedAt,markets:observed.markets,balance:observed.balance,current:slot.limit,cap,history:result,market});
       }
      }
     } catch { console.warn('Market observation unavailable'); }
    }
   }
   run.results.push(row);
   run.index++;
   if(run.index===run.slots.length)run.finishedAt=Date.now();
   await store.saveChancesRun(run);
  }
  if(run.finishedAt){
   if(!run.journal&&store.getMarketObservations){
    try {run.journal=observationText(await store.getMarketObservations(Date.now()));}
    catch {run.journal=['Журнал объявлений временно недоступен.'];}
    await store.saveChancesRun(run);
   }
   const parts=splitTelegramText(reportText(run));
   for(let index=run.partsSent||0;index<parts.length;index++){
    await send(parts[index]);
    run.partsSent=index+1;
    await store.saveChancesRun(run);
   }
   run.notifiedAt=Date.now();
   await store.saveChancesRun(run);
   return;
  }
 }finally{await store.releaseChancesLease(lease);}
 await enqueueStep(enqueue,run);
}
