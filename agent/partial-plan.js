// A partial proposal only adds to inactive subscriptions. It never inherits
// an inactive order or assumes authority over a manually configured order.
import {matchesPlan,sameGift} from './apply-status.js';
import {BUY_MARKETS} from './opportunities.js';
import {validPartialCoverage} from './fallback-pricing.js';
import {validPoolEvidence} from './pool-evidence.js';
import {VALUE_VERSION,giftKey,supportsBidVenue,matchesVenue,venueFlags,sameBuySwitches,knownBuySwitches,buySwitches} from './value-policy.js';

const DAY=86400000;
const validName=value=>typeof value==='string'&&value.trim().length>0;
const positive=value=>Number.isFinite(value)&&value>0;
const bySlot=(a,b)=>a.slot-b.slot;
const byId=(a,b)=>a._id===b._id?0:a._id<b._id?-1:1;
const flags=[...Object.values(BUY_MARKETS),'autobuyOnchain','autobuyTonnel'];
const fields=['_id','collectionName','modelNames','backdropNames','symbolNames','numberPattern',
 'portalsAutobuy','portalsAutobuyQuantity','portalsAutobuyMaxPrice',...flags];

export const partialErrors=Object.freeze({
 PARTIAL_RESEARCH_REQUIRED:'Нужен завершённый анализ Black с подходящими моделями.',
 PARTIAL_RESEARCH_EXPIRED:'Данные частичного плана устарели. Запустите анализ заново.',
 PARTIAL_SLOTS_CHANGED:'Состав или настройки слотов изменились после анализа. Запустите анализ заново.',
 PARTIAL_INVALID_SLOTS:'Не удалось однозначно определить состояние всех слотов. Сверьте слоты.',
 PARTIAL_PREVIOUS_PLAN:'Не удалось сверить прежний план с действующими ставками. Сверьте слоты.',
 PARTIAL_DUPLICATE:'В плане повторяется одна и та же модель. Запустите анализ заново.',
 BLACK_ONLY_PLAN_REQUIRED:'В частичном плане допустим только фон Black.',
 COLLECTION_LIMIT:'Допустимо не более трёх активных моделей одной коллекции.',
 PAPER_ONLY:'Ставки из симуляции нельзя использовать для реальных покупок.',
 INVALID_VALUE_TARGET:'Не подтверждены площадка, продажи или предельная цена. Нужен свежий анализ.',
});

export function isPartialResearch(run){
 return (run?.status==='insufficient'||run?.limitSearch===true&&run?.status==='completed')&&run.fullCatalog===true&&run.scope==='Black'&&
  run.valuationVersion===VALUE_VERSION&&run.collectionCaps?.['Chill Flame']===3&&
  Number.isSafeInteger(run.slotTarget)&&Array.isArray(run.selected)&&
  (run.selected.length>0||run.reserveTarget===10&&run.reserves?.length>0)&&
  (run.status==='insufficient'?run.selected.length<run.slotTarget:run.selected.length===run.slotTarget);
}

// Keep a strict, stable fingerprint of trading fields, not display names,
// notification settings or provider timestamps. Null and absent differ.
export function partialSlotSnapshot(slot){
 return Object.fromEntries(fields.filter(k=>slot[k]!==undefined)
  .map(k=>[k,Array.isArray(slot[k])?[...slot[k]]:slot[k]]));
}
export function samePartialSlot(a,b){
 return validName(a?._id)&&a._id===b?._id&&
  JSON.stringify(partialSlotSnapshot(a))===JSON.stringify(partialSlotSnapshot(b));
}
export function partialSlotKey(slots){
 if(!Array.isArray(slots)||slots.some(s=>!validName(s?._id)||typeof s.portalsAutobuy!=='boolean')||
    new Set(slots.map(s=>s._id)).size!==slots.length)throw Error('PARTIAL_INVALID_SLOTS');
 return JSON.stringify(slots.map(partialSlotSnapshot).sort(byId));
}

export const unfilteredPartial=s=>(s.symbolNames==null||Array.isArray(s.symbolNames)&&!s.symbolNames.length)&&
 (s.numberPattern==null||s.numberPattern==='');
export function isPartialFree(s){
 return s?.portalsAutobuy===false&&knownBuySwitches(s)&&unfilteredPartial(s)&&
  (s.portalsAutobuyQuantity==null||[0,1].includes(s.portalsAutobuyQuantity));
}

function validLimit(r,run){
 const v=r.value;
 if(run.limitSearch!==true||r.pricing!=='value'||!r.history?.complete||!(r.market?.ok===true||r.fallbackAllowed===true&&validPartialCoverage(r))||
    ![7,14,30].includes(v.historyDays)||v.day<0||v.week<3||
    !Number.isSafeInteger(v.routeWeek)||v.routeWeek<2||v.routeWeek>v.week||
    !Number.isSafeInteger(v.demand)||v.demand<2||v.demand>v.routeWeek||
    typeof v.watch!=='boolean'||(!v.watch&&!(v.hits72>=2))||
    !positive(v.exit)||!positive(v.minMargin)||!positive(v.net)||!positive(run.balance)||
    ![v.buyFee,v.sellFee,v.transfer].every(n=>Number.isFinite(n)&&n>=0)||v.buyFee>=1||v.sellFee>=1)return false;
 const cost=v.market==='all4'&&v.allIn===true?r.ceiling:r.ceiling*(1+Math.max(.03,v.buyFee))+v.transfer;
 const liquid=(automaticPool(run)||run.allMarkets===true)&&run.marketBased===true&&r.weekly?.proof?.kind==='liquid';
 if((v.market==='all4')!==!!run.allMarkets||run.allMarkets&&(!liquid||v.allIn!==true||!validPoolEvidence(r)||
    r.market?.ok!==true||!positive(r.weekly.cap)||r.ceiling>r.weekly.cap||v.routeWeek!==v.week))return false;
 // For a verified liquid quote the percentage applies to purchase cost.
 // Do not impose a second percentage on the resale price.
 const threshold=liquid?1.5:Math.max(1.5,v.exit*(v.crossCheck||v.demand<3?.05:.04));
 const required=liquid?Math.max(v.minMargin,cost*r.weekly.proof.requiredReturn):v.minMargin;
 return cost<=run.balance+1e-8&&v.minMargin>=threshold&&
  v.net+1e-8>=required&&v.exit*(1-v.sellFee)-cost+1e-8>=required;
}

export const automaticPool=run=>run?.poolVersion===1&&run.automatic===true;

// Check each candidate before it can consume a rank, then check the saved
// rows again on publication. Only the current scan can supply replacements.
export function eligiblePoolQuote(run,r,now){
 if(!automaticPool(run)||run.weekly!==true||run.maxPerCollection!==3||
    !r?.value||r.paperOnly||r.value.paperOnly||r.backdrop!=='Black'||!validName(r.collection)||!validName(r.model)||
    !positive(r.checkedAt)||r.checkedAt>now||now-r.checkedAt>DAY||
    (run.startedAt!=null&&r.checkedAt<run.startedAt)||
    r.history?.complete!==true||r.market?.ok!==true||r.pricing!=='value'||
    !positive(r.ceiling)||!positive(r.weekly?.cap)||r.ceiling>r.weekly.cap||
    (run.marketBased===true?r.weekly.proof?.kind!=='liquid'||r.value.mode!=='limit':
     r.ceiling>(run.approvedCaps?.[giftKey(r)]??Infinity)))return false;
 const v=r.value;
 if(!supportsBidVenue(v.market)||!positive(v.price)||r.ceiling>v.price||
    !Number.isSafeInteger(v.day)||!Number.isSafeInteger(v.week)||v.day<0||v.day>v.week||
    (v.mode==='limit'?!validLimit(r,run):v.day<2||v.week<8)||
    ![v.buyFee,v.sellFee,v.transfer].every(x=>Number.isFinite(x)&&x>=0)||v.buyFee>=1||v.sellFee>=1||
    !positive(v.exit)||!positive(v.net)||!validPoolEvidence(r))return false;
 const total=v.market==='all4'&&v.allIn===true?r.ceiling:r.ceiling*(1+Math.max(.03,v.buyFee))+v.transfer;
 return total<=Math.min(run.balance,run.reviewBalance??run.balance)+1e-8&&
  Math.min(v.exit*(1-v.sellFee)-total,v.net)+1e-8>=Math.max(1.5,v.minMargin??0);
}

function validateResearch(run,now){
 if(!isPartialResearch(run))throw Error('PARTIAL_RESEARCH_REQUIRED');
 if((run.reserves!==undefined||run.reserveTarget!==undefined)&&
   (run.reserveTarget!==10||run.limitSearch!==true||!Array.isArray(run.reserves)||run.reserves.length>10))throw Error('INVALID_VALUE_TARGET');
 const pooled=automaticPool(run);
 if(run.alternates!==undefined&&(!Array.isArray(run.alternates)||(!pooled&&run.alternates.length))||
    pooled&&(!Array.isArray(run.alternates)||run.reserveTarget!==10))throw Error('INVALID_VALUE_TARGET');
 const candidates=[...run.selected,...(run.reserves||[]),...(run.alternates||[])];
 const fresh=t=>Number.isFinite(t)&&t<=now&&now-t<=DAY;
 if(!Number.isFinite(now)||!fresh(run.finishedAt)||candidates.some(r=>!fresh(r?.checkedAt)))
  throw Error('PARTIAL_RESEARCH_EXPIRED');
 const seen=new Set();
 for(const r of candidates){
  if(r.backdrop!=='Black')throw Error('BLACK_ONLY_PLAN_REQUIRED');
  if(r.paperOnly||r.value?.paperOnly)throw Error('PAPER_ONLY');
  if(pooled&&!eligiblePoolQuote(run,r,now))throw Error('INVALID_VALUE_TARGET');
  if(r.fallbackAllowed&&run.reserveTarget!==10)throw Error('INVALID_VALUE_TARGET');
  if((r.value?.market==='all4')!==!!run.allMarkets||run.allMarkets&&r.value?.mode!=='limit')throw Error('INVALID_VALUE_TARGET');
  if(!validName(r.collection)||!validName(r.model)||!supportsBidVenue(r.value?.market)||
     !positive(r.ceiling)||!positive(r.value.price)||r.ceiling>r.value.price||
     !Number.isSafeInteger(r.value.day)||!Number.isSafeInteger(r.value.week)||
     r.value.day>r.value.week||
     (r.value.mode==='limit'?!validLimit(r,run):r.value.day<2||r.value.week<8))throw Error('INVALID_VALUE_TARGET');
  if(seen.has(giftKey(r)))throw Error('PARTIAL_DUPLICATE');
  seen.add(giftKey(r));
 }
}

export function bidTerms(row){
 return {collection:row.collection,model:row.model,backdrop:'Black',ceiling:row.ceiling,
  ...(row.weekly?{weekly:true,expectedExit:row.value.exit}:{}),
  ...(row.value.market==='all4'&&row.value.allIn===true?{allIn:true}:{}),
  ...(row.weekly?.proof?.kind?{proofKind:row.weekly.proof.kind}:{}),
  ...(row.value.mode==='limit'?{limitMode:true,minDay:0,minWeek:3}:{minDay:2,minWeek:8}),
  ...(row.fallbackAllowed===true?{fallbackAllowed:true,...(row.fallbackSnapshot?{fallbackSnapshot:row.fallbackSnapshot}:{})}:{}),
  pricing:'value',venue:row.value.market,allowWatch:row.value.watch===true,
  partial:true,manualActivation:true,preserveExisting:false,partialFlags:venueFlags(row.value.market)};
}

// A subscription for every model or multiple filters may also buy the gift.
// Never add an overlapping bid, even when that subscription is unmanaged.
const includes=(values,name)=>!Array.isArray(values)||!values.length||values.includes(name);
export const overlapsPartial=(s,r)=>s.collectionName===r.collection&&includes(s.modelNames,r.model)&&includes(s.backdropNames,r.backdrop??'Black');
function activeRules(previous){
 const result=new Map();
 if(!previous)return result;
 if(!['completed','blocked'].includes(previous.status)||!Array.isArray(previous.rows))throw Error('PARTIAL_PREVIOUS_PLAN');
 for(const row of previous.rows){
  if(!validName(row?.subscriptionId)||result.has(row.subscriptionId))throw Error('PARTIAL_PREVIOUS_PLAN');
  if(row.paperOnly||row.value?.paperOnly)throw Error('PAPER_ONLY');
  result.set(row.subscriptionId,row);
 }
 return result;
}

export function partialPlan(run,slots=run?.slots,previous=null,now=Date.now()){
 validateResearch(run,now);
 if(partialSlotKey(run.slots)!==partialSlotKey(slots)||run.slots.length!==run.slotTarget)
  throw Error('PARTIAL_SLOTS_CHANGED');
 // The preview numbers follow the analysis snapshot, even after an API
 // reordering. Writes use subscriptionId exclusively.
 const number=new Map(run.slots.map((s,i)=>[s._id,i+1]));
 const active=run.slots.filter(s=>s.portalsAutobuy);
 if([...(run.reserves??[]),...(run.alternates??[])].some(r=>active.some(s=>overlapsPartial(s,r))))throw Error('PARTIAL_DUPLICATE');
 let chill=active.filter(s=>s.collectionName==='Chill Flame').length;
 if(chill>3)throw Error('COLLECTION_LIMIT');
 const rules=activeRules(previous);
 const retained=[],unmanaged=[],matched=[],skipped=[],pending=[];
 for(const slot of active){
  const old=rules.get(slot._id);
  if(!old||old.pendingMarketPrice!=null||old.partialSkipped===true||old.backdrop!=='Black'||!positive(old.ceiling)||!unfilteredPartial(slot)||
     !matchesPlan(slot,old)||!knownBuySwitches(slot)||!buySwitches.every(k=>typeof slot[k]==='boolean')||
     old.partial&&(old.partialPrice!==Number(slot.portalsAutobuyMaxPrice)||!sameBuySwitches(slot,old.partialFlags))){
   unmanaged.push(number.get(slot._id));
   continue;
  }
  if(old.pricing==='value'?!supportsBidVenue(old.venue):old.venue)throw Error('PARTIAL_PREVIOUS_PLAN');
  retained.push({...old,slot:number.get(slot._id),preserveExisting:true,partial:true,
    partialPrice:Number(slot.portalsAutobuyMaxPrice),
    partialFlags:Object.fromEntries(flags.filter(k=>slot[k]!==undefined).map(k=>[k,slot[k]])),replaces:partialSlotSnapshot(slot)});
 }
 const available=run.slots.filter(s=>isPartialFree(s)&&(!run.automatic||run.autoFree?.includes(s._id))).sort((a,b)=>
  Number(!!a.collectionName)-Number(!!b.collectionName)||byId(a,b));
 const skip=(r,reason)=>skipped.push({collection:r.collection,model:r.model,reason});
 for(const row of run.selected){
  const existing=active.filter(s=>overlapsPartial(s,row));
  if(existing.length){
   const slot=existing[0];
   if(existing.length===1&&unfilteredPartial(slot)&&matchesPlan(slot,row)&&
      (row.value.market==='all4'?matchesVenue(slot,'all4'):slot[BUY_MARKETS[row.value.market]]===true))
    matched.push(number.get(slot._id));
   else skip(row,'ACTIVE_CONFLICT');
   continue;
  }
  if(row.collection==='Chill Flame'&&chill>=3||run.maxPerCollection===3&&
     active.filter(s=>s.collectionName===row.collection).length+pending.filter(r=>r.collection===row.collection).length>=3){
   skip(row,'COLLECTION_LIMIT');continue;
  }
  if(pending.length>=available.length){skip(row,'NO_FREE_SLOT');continue;}
  if(row.collection==='Chill Flame')chill++;
  pending.push(row);
 }
 // Reserve exact inactive matches before consuming a free slot for another
 // candidate. Ranking still determines which candidates fit a limited book.
 const reserved=new Set();
 const pairs=pending.map(row=>{
  const slot=available.find(s=>!reserved.has(s._id)&&sameGift(s,row));
  if(slot)reserved.add(slot._id);
  return {row,slot};
 });
 const rest=available.filter(s=>!reserved.has(s._id));
 const terms=row=>({...bidTerms(row),...(run.automatic?{automatic:true}:{})});
 const additions=pairs.map(({row,slot})=>{
  slot??=rest.shift();
  return {slot:number.get(slot._id),subscriptionId:slot._id,original:slot.collectionName,
   ...terms(row),
   replaces:partialSlotSnapshot(slot)};
 }).sort(bySlot);
 return {rows:[...retained,...additions].sort(bySlot),additions,retained,matched,skipped,unmanaged,
  ...(run.reserveTarget===10?{reserves:run.reserves.map(terms)}:{}),
  ...(automaticPool(run)?{alternates:run.alternates.map(terms)}:{}),
  free:available.length-additions.length};
}
