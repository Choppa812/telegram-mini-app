// Scheduled-only authorization. Never synthesize a user command, call the
// Telegram approval path, or take an order/price from a queue message.
import {isPartialFree,partialSlotSnapshot,samePartialSlot,isPartialResearch} from './partial-plan.js';
import {checkedPartial,summarizePartial,previousKey} from './research-confirmation.js';
import {reservePolicy} from './reserve-apply.js';
import {readSatellite} from './satellite.js';
import {sameGift} from './apply-status.js';
import {matchesVenue} from './value-policy.js';
import {validPoolEvidence} from './pool-evidence.js';
import {selectWithReserves} from './research-selection.js';
import {attachPartialPreview} from './research-confirmation.js';

const day=now=>new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
const time=now=>new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'}).format(now);
const valid=x=>Number.isFinite(x)&&x>0;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

// Before vacant snapshots were stored, a retained (never queued) row could
// become partialSkipped only on a verified daily disable. Some provider
// responses drop the inactive limit. Recover just this transition, never a
// manual stop, a purchase, an uncertain submission or a different filter.
function clearedLegacyCap(s,r,plan){
 const initial=r.replaces;
 if(s.portalsAutobuyMaxPrice!=null||plan?.status!=='completed'||!plan.partial||plan.automatic||
    !Array.isArray(plan.additions)||plan.additions.includes(s._id)||!r.partial||r.automatic||
    r.preserveExisting!==true||r.partialSkipped!==true||r.pricing!=='value'||
    !valid(r.partialPrice)||r.partialPrice>r.ceiling||!valid(r.ceiling)||!r.venue||
    plan.reservePolicy?.pendingWrite||plan.reservePolicy?.hold||
    plan.reservePolicy?.pending?.some(j=>j.id===s._id)||
    !initial||initial._id!==s._id||!sameGift(initial,r)||!matchesVenue(initial,r.venue)||
    !matchesVenue(r.partialFlags,r.venue)||initial.portalsAutobuy!==true||
    initial.portalsAutobuyQuantity!==1||Number(initial.portalsAutobuyMaxPrice)!==r.partialPrice)return false;
 const expected={...initial,portalsAutobuy:false,portalsAutobuyQuantity:0,
   autobuyTg:false,autobuyMrkt:false,autobuyPortals:false,autobuyTonnel:s.autobuyTonnel,
   portalsAutobuyMaxPrice:s.portalsAutobuyMaxPrice};
 return samePartialSlot(s,expected);
}

export function freeForAutomatic(slots,plan){
 const rules=new Map((plan?.rows??[]).map(r=>[r.subscriptionId,r]));
 return slots.filter(s=>{
  if(!s._id||!isPartialFree(s))return false;
  const r=rules.get(s._id);
  if(!r)return (!s.collectionName&&!s.modelNames?.length&&!s.backdropNames?.length)||
    !!plan?.vacancies?.some(old=>samePartialSlot(s,old));
  if(!r.partialSkipped||r.backdrop!=='Black')return false;
  if(r.vacant)return samePartialSlot(s,r.vacant);
  if(samePartialSlot(s,r.replaces))return true;
  // Migration of a verified disable from the former controller. An active
  // row that merely became inactive (filled or manually paused) has no flag.
  return !!r.partialPrice&&sameGift(s,r)&&s.portalsAutobuyQuantity===0&&
   (Number(s.portalsAutobuyMaxPrice)===r.partialPrice||clearedLegacyCap(s,r,plan))&&
   s.autobuyMrkt===false&&s.autobuyTg===false&&s.autobuyPortals===false;
 }).map(s=>s._id);
}

export const pendingReserves=(plan,now)=>plan?.status==='completed'&&plan.reservePolicy?.terms?.expiresAt>now&&
 !plan.reservePolicy.hold&&plan.reservePolicy.pending?.length>0;

// An opt-out invalidates only unsubmitted work. Never touch an uncertain PUT.
export async function stopPendingAuto(store){
 const catalog=await store.acquireCatalogLease();
 if(!catalog)throw Error('BUSY');
 let bids;
 try{
  bids=await store.acquireBidLease();
  if(!bids)throw Error('BID_UPDATE_IN_PROGRESS');
  const plan=await store.getActiveResearchPlan();
  if(!plan?.automatic||await store.isAutopilotEnabled())return;
  if(plan.inFlight!=null||plan.reservePolicy?.pendingWrite||plan.reservePolicy?.hold)return;
  if(plan.status==='applying'){
   for(const id of plan.additions.slice(plan.index)){
    const r=plan.rows.find(r=>r.subscriptionId===id);
    if(r){r.partialSkipped=true;r.vacant=r.replaces;}
   }
   plan.status='completed';
  }
  if(plan.reservePolicy){plan.reservePolicy.pending=[];plan.reservePolicy.cancelled=true;}
  await store.saveActiveResearchPlan(plan);
 }finally{
  if(bids)await store.releaseBidLease(bids);
  await store.releaseCatalogLease(catalog);
 }
}

// The old market and subsequent fills may have changed during discovery.
// A fresh daily checkpoint and unchanged inventory are mandatory.
export async function publishAutomatic(run,{store,key,enqueue,accountReader=readSatellite,now=Date.now()}){
 if(store.allMarkets&&!run.allMarkets)return 'Для всех площадок нужен новый расчёт. Ставки сохранены.';
 if(!run.automatic||run.previewOnly||!run.weekly||run.maxPerCollection!==3||!run.scheduledDay||
    day(now)!==run.scheduledDay||run.studyError||run.retryIndices||
    !valid(run.startedAt)||!valid(run.finishedAt)||run.finishedAt<run.startedAt||run.finishedAt>now||
    now-run.startedAt>3*3600000||!run.coverage.length||run.coverage.length!==run.discoveryTotal||
    run.coverage.some(c=>c.complete!==true&&!(c.excludedBlack===true&&c.hasExactBlack===false&&c.dictionary>0&&!c.error&&
      ![...run.selected,...run.reserves,...(run.alternates??[])].some(r=>r.collection===c.collection)))||run.index!==run.candidates.length)
  return 'Неполные или устаревшие данные. Ставки сохранены.';
 const lease=await store.acquireBidLease();
 if(!lease)throw Error('BID_UPDATE_IN_PROGRESS');
 try{
  if(await store.isPaused()||!await store.isAutopilotEnabled())return 'Автоподбор выключен.';
  const old=await store.getActiveResearchPlan();
  const schedule=async plan=>{
   if(plan.status!=='applying')return 'План уже обработан.';
   await enqueue('catalog-scan',{kind:'research-apply',run:plan.id,index:plan.index},
    {idempotencyKey:'apply:'+plan.id+':'+plan.index,retentionSeconds:604800,...(plan.allMarkets?{delaySeconds:4}:{})});
   return null;
  };
  if(old?.id===run.id&&old.automatic)return schedule(old);
  if(old?.status!=='completed'||old.inFlight!=null||old.rows?.some(r=>r.pendingMarketPrice!=null)||old.reservePolicy?.hold||old.reservePolicy?.pendingWrite||
     pendingReserves(old,now)||previousKey(old)!==run.previousKey||run.partialPreview?.error||
     (await store.getDayReport(run.scheduledDay))?.status!=='completed')
    return 'Изменился план или нужна сверка. Ставки сохранены. /applystatus';
  if(!isPartialResearch(run)||(!run.partialPreview?.additions?.length&&!run.reserves?.length))
   return 'Новых моделей с подтверждённым спросом нет.';
  if([...run.selected,...run.reserves,...(run.alternates??[])].some(r=>!validPoolEvidence(r)||
      !valid(r.weekly.cap)||r.ceiling>r.weekly.cap||!valid(r.value.exit)||r.market?.ok!==true))
    return 'Недостаточно подтверждений спроса. Ставки сохранены.';
  const [account,subs]=await Promise.all(['/user/me','/user/subscriptions'].map(p=>accountReader(p,{},key,'token')));
  const balance=Number(account?.data?.tonBalance);
  if(!account?.ok||account.data.isAutobuyEnabled!==true||!valid(balance)||!subs?.ok||!Array.isArray(subs.data))
    return 'Проверьте баланс и общий автобай в Gift Satellite.';
  const allowed=freeForAutomatic(subs.data,old);
  if(run.marketBased&&run.poolVersion===1&&balance<(run.reviewBalance??run.balance)){
   run.reviewBalance=balance;
   Object.assign(run,selectWithReserves(run,now));
   attachPartialPreview(run,old);
   if(!run.partialPreview?.additions?.length&&!run.reserves.length)return 'Нет доступных вариантов с учётом комиссии.';
  }
  let mapping;
  try{mapping=checkedPartial(run,subs.data,old,now);}
  catch{return 'Настройки изменились. Ставки сохранены.';}
  if(!same(summarizePartial(mapping),run.partialPreview)||mapping.additions.some(a=>!allowed.includes(a.subscriptionId))||
    [...mapping.additions,...mapping.reserves,...(mapping.alternates??[])].some(r=>!r.weekly||!r.automatic||r.backdrop!=='Black'||
     (run.allMarkets?(r.venue!=='all4'||r.allIn!==true||r.ceiling>balance+1e-8):r.ceiling*1.03>balance+1e-8)))
    return 'Состав или баланс изменился. Новых ставок нет.';
  if(!mapping.additions.length&&!mapping.retained.length)return 'Нет слотов для автоматического управления.';
  const plan={id:run.id,status:mapping.additions.length?'applying':'completed',automatic:true,
   ...(run.allMarkets?{allMarkets:true}:{}),
   ...(run.marketBased&&run.poolVersion===1?{marketBased:true,poolVersion:1}:{}),
   authority:'weekly-v1',partial:true,index:0,rows:mapping.rows,
   vacancies:subs.data.filter(s=>allowed.includes(s._id)&&!mapping.additions.some(a=>a.subscriptionId===s._id)).map(partialSlotSnapshot),
   additions:mapping.additions.map(r=>r.subscriptionId),retained:mapping.retained.length,results:[]};
  plan.reservePolicy=reservePolicy(run,mapping,'weekly-v1');
  if(await store.isPaused()||!await store.isAutopilotEnabled())return 'Автоподбор остановлен.';
  await store.saveActiveResearchPlan(plan);
  if(plan.status==='completed')return `Без новых ставок · резерв ${mapping.reserves.length}/10`;
  return schedule(plan);
 }finally{await store.releaseBidLease(lease);}
}

export function autoSummary(run,result){
 const active=run.slots.filter(s=>s.portalsAutobuy===true).length;
 return [`Black · ${time(run.finishedAt)} МСК`,
  `Слоты ${active}/${run.slotTarget} · коллекции ${run.coverage.filter(c=>c.complete).length}/${run.discoveryTotal??'?'}`,
  result].join('\n');
}
