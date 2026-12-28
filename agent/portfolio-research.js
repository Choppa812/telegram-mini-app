import { randomUUID } from 'node:crypto';
import {beginLearning,includeDue,observeQuote,completeLearning} from './learning.js';
import {weeklyLimit,evidenceSummary} from './weekly-pricing.js';
import {marketQuote} from './market-quote.js';
import {freeForAutomatic,publishAutomatic,autoSummary} from './automatic.js';
import {recordDemand,demandText,inspectBackground} from './research-insights.js';
import { readVariant } from './variants.js';
import { LISTING_MARKETS, readCrossMarket } from './cross.js';
import { readSatellite } from './satellite.js';
import { competitivePrice } from './competitive.js';
import { BUY_MARKETS, compareBids } from './opportunities.js';
import { recommendPurchase } from './purchase-evidence.js';
import { captureMarketObservation } from './market-observations.js';
import { scanCatalog } from './catalog-scan.js';
import { VALUE_VERSION, priceContext, readModelSupply, valuePick, selectValue, valueLabel, valueDetail } from './value-policy.js';
import {attachPartialPreview,confirmationText,previousKey,researchOptions,researchPageCount,sameResearchSlots,slotTarget} from './research-confirmation.js';
import {isPartialResearch,isPartialFree,overlapsPartial} from './partial-plan.js';
import {limitCandidates} from './limit-discovery.js';
import {limitPick} from './limit-value.js';
import {venueCosts} from './value-policy.js';
import {fallbackPick} from './fallback-pricing.js';
import {RESERVE_TARGET,byEvidence,refreshResearchInventory,selectWithReserves} from './research-selection.js';

const identity=r=>JSON.stringify([r.collection,r.model,r.backdrop]);
const runningResearch = run => ['running','discovering'].includes(run?.status);
const STALLED_AFTER_MS = 6 * 60 * 60 * 1000;
const VALUATION_VERSION = VALUE_VERSION;
const THREE_DAYS = 3 * 86400000;
export const evidenceLabel = tier => ['резерв','ограниченные данные','приоритет'][tier];

function discoveryCandidate(row,balance,now){
 if(row.backdrop!=='Black')return false;
 if(row.discovery)return row.week?.count>=8&&row.discovery.latest>=now-THREE_DAYS&&
  row.discovery.low>0&&row.discovery.low*1.03<=balance;
 // Older scans did not store the lower-tail price or the last sale time.
 return row.day?.count>=1&&row.week?.count>=3&&row.day.q1>0&&row.day.q1<=balance;
}

function approvedCeilings(rows=[]){
 const result={};
 for(const row of rows){
  if(!(row.ceiling>0))continue;
  const id=identity(row);
  result[id]=Math.min(result[id]??Infinity,row.ceiling);
 }
 return result;
}
export function consistentPrices(history){
 const day=history?.day?.q1,week=history?.week?.q1,median=history?.week?.median;
 return Number.isFinite(day)&&Number.isFinite(week)&&day>0&&week>0&&day>=week*.5&&
  (!(Number.isFinite(median)&&median>0)||week>=median*.5);
}
export function diversifySelection(rows,collection='Chill Flame',limit=3,ranked=false){
 const candidates=rows.filter(r=>r.collection===collection);
 if(!ranked)candidates.sort((a,b)=>b.history.day.count-a.history.day.count||b.history.week.count-a.history.week.count);
 const retained=new Set(candidates.slice(0,limit).map(identity));
 return rows.filter(r=>r.collection!==collection||retained.has(identity(r)));
}
export function researchCandidates(rows,balance,runId,slots,approved=[]){
 // Discovery may use a partial observation. Every proposed bid still needs
 // complete exact-model history with multiple daily and weekly sales below.
 const now=Date.now();
 const ranked=rows.filter(r=>r?.runId===runId).flatMap(r=>(r.combinations||[])
  .filter(c=>discoveryCandidate(c,balance,now))
  .map(c=>({...c,collection:r.collection})))
  .sort((a,b)=>b.day.count-a.day.count||b.week.count-a.week.count||a.collection.localeCompare(b.collection)),seen=new Set(),result=[];
 const add=r=>{const id=identity(r);if(!seen.has(id)){seen.add(id);result.push(r);}};
 for(const s of slots.filter(s=>s.portalsAutobuy&&s.modelNames?.length===1&&s.backdropNames?.length===1&&s.backdropNames[0]==='Black')){
  const row={collection:s.collectionName,model:s.modelNames[0],backdrop:s.backdropNames[0]};
  const saved=approved.find(plan=>plan.subscriptionId===s._id&&identity(plan)===identity(row));
  const current=Number(s.portalsAutobuyMaxPrice), ceiling=saved?.ceiling??current;
  add({...row,...(current>0?{current}:{}),...(ceiling>0?{approvedCeiling:ceiling}:{})});
 }
 const groups=new Map();
 for(const r of ranked){if(!groups.has(r.collection))groups.set(r.collection,[]);groups.get(r.collection).push(r);}
 // Round-robin prevents one newly popular collection from filling the portfolio.
 while([...groups.values()].some(g=>g.length)&&result.length<160)
  for(const group of groups.values())if(group.length&&result.length<160)add(group.shift());
 return result;
}
export function rankResearch(rows,limit){
 if(rows.some(row=>row.value))return selectValue(rows,limit);
 const ordered=[...rows].sort((a,b)=>
  (b.evidence?.tier??0)-(a.evidence?.tier??0)||
  (b.evidence?.days??0)-(a.evidence?.days??0)||
  (b.evidence?.recent??0)-(a.evidence?.recent??0)||
  (b.evidence?.week??0)-(a.evidence?.week??0)||
  (b.evidence?.routes?.length??0)-(a.evidence?.routes?.length??0)||
  (b.evidence?.margin??0)/(b.ceiling||1)-(a.evidence?.margin??0)/(a.ceiling||1)||
  (b.evidence?.atCap??0)-(a.evidence?.atCap??0)||
  (b.opportunities?.standard.week??0)-(a.opportunities?.standard.week??0)||
  (b.opportunities?.standard.day??0)-(a.opportunities?.standard.day??0)||
  Math.min(b.history.day.count,b.history.week.count/7)-Math.min(a.history.day.count,a.history.week.count/7)||
  b.history.week.count-a.history.week.count||a.collection.localeCompare(b.collection));
 return diversifySelection(ordered,'Chill Flame',3,true).slice(0,limit);
}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const hasReserves=run=>run?.limitSearch===true&&run.reserveTarget===RESERVE_TARGET;
const finished=run=>['completed','insufficient'].includes(run.status);
function recentSnapshots(rows,now){
 const result={};
 for(const r of rows){
  const saved=r.fallbackSnapshot;
  if(!saved||!Number.isFinite(saved.observedAt)||saved.observedAt>now||now-saved.observedAt>15*60000)continue;
  const id=identity(r);
  if(saved.observedAt>(result[id]?.observedAt??0))result[id]=saved;
 }
 return result;
}

async function finalizeResearch(run,store,key,accountReader){
 let problem;
 if(hasReserves(run)){
  await completeLearning(run,store);
  if(run.automatic){
   run.screened=run.qualified.length+(run.repairBase?.screened??0);
   recordDemand(run);
   if(run.repairBase)for(const k of Object.keys(run.demandStats))run.demandStats[k]+=run.repairBase.stats[k]??0;
   const excluded=new Set(run.coverage.filter(c=>c.excludedBlack).map(c=>c.collection));
   run.qualified=run.qualified.filter(r=>r.weekly?.confirmed&&!excluded.has(r.collection));
  }
  problem=await refreshResearchInventory(run,accountReader,key);
  if(run.automatic&&!problem){
   run.autoFree=freeForAutomatic(run.slots,await store.getActiveResearchPlan());
   Object.assign(run,selectWithReserves(run));
  }
  run.status=run.selected.length===slotTarget(run)?'completed':'insufficient';
  delete run.marketSnapshots;
 }
 run.finishedAt=Date.now();
 if(problem)run.partialPreview={error:problem};
 else if(isPartialResearch(run))attachPartialPreview(run,await store.getActiveResearchPlan?.());
}
// New searches supplement live orders. Reserve the actual number of available
// places first, including the collection exposure of any unmanaged orders.
export function selectAdditions(run){
 if(hasReserves(run))return selectWithReserves(run).selected;
 const active=run.slots.filter(s=>s.portalsAutobuy===true);
 const space=run.slots.filter(isPartialFree).length;
 let chill=active.filter(s=>s.collectionName==='Chill Flame').length;
 const additions=[],matched=[],seen=new Set();
 for(const r of [...run.qualified].sort(byEvidence)){
  if(seen.has(identity(r)))continue;
  seen.add(identity(r));
  if(active.some(s=>overlapsPartial(s,r))){matched.push(r);continue;}
  if(additions.length>=space||r.collection==='Chill Flame'&&chill>=3)continue;
  additions.push(r);
  if(r.collection==='Chill Flame')chill++;
 }
 return [...additions,...matched].slice(0,slotTarget(run));
}
async function researchLease(store,wait,attempts){
 for(let attempt=0;attempt<attempts;attempt++){
  const lease=await store.acquireCatalogLease();
  if(lease)return lease;
  if(attempt+1<attempts)await wait(500);
 }
 throw Error('RESEARCH_BUSY');
}
export async function startResearch({store,key,enqueue,send,diversify=false,audit=false,fill=false,all=false,retry=false,scheduledDay,accountReader=readSatellite,wait=sleep}){
 // Queue sends are pinned to the sending deployment. A correction must acquire
 // the shared checkpoint between steps and resume from the current deployment,
 // rather than letting an old running worker overwrite the revised proposal.
 const lease=await researchLease(store,wait,60);
 try{
  let previous=await store.getResearchRun();
  if(scheduledDay){
   if(await store.isPaused())return {status:'paused'};
   const active=await store.getActiveResearchPlan();
   if(active?.status==='applying')return {status:'busy'};
   if(previous?.scheduledDay===scheduledDay&&previous.reviewTag===store.reviewTag&&['completed','insufficient'].includes(previous.status)){
    if(!previous.notifiedAt){await sendScheduledResearch(previous,store,send,{enqueue,key,accountReader});}
    return {status:'completed',duplicate:true};
   }
   if(runningResearch(previous)){
    const lastProgress = previous.progressAt ?? previous.revisedAt ?? previous.startedAt;
    const stalled = Number.isFinite(lastProgress) && Date.now() - lastProgress >= STALLED_AFTER_MS;
    if(stalled && previous.scheduledDay !== scheduledDay) previous = null;
    else if(!previous.scheduledDay || !previous.fullCatalog) return {status:'busy'};
   }
  }
  if(retry){
   if(!previous?.fullCatalog||!['completed','insufficient'].includes(previous.status))return 'Сначала дождитесь завершения полного обхода.';
   if(previous.valuationVersion!==VALUE_VERSION||Date.now()-previous.startedAt>86400000)return 'Нужна новая подборка. Нажмите «Запустить анализ».';
   if(await store.isPaused?.())return 'Автонастройка на паузе.';
   const preview=previous.automatic&&previous.previewOnly&&previous.weekly;
   const retryIndices=previous.coverage.flatMap((r,i)=>!r.complete&&!r.excludedBlack&&(preview||r.error!=='PAGE_LIMIT_REACHED')?[i]:[]);
   if(!retryIndices.length)return 'Коллекций с ошибкой чтения нет.';
   const run={...previous,id:randomUUID(),status:'discovering',retryIndices,retryCursor:0,discoveryIndex:retryIndices[0],revisedAt:Date.now()};delete run.finishedAt;
   if(preview&&previous.repriced>0&&previous.demandStats&&!previous.qualified.length&&
      previous.index===previous.candidates.length&&Date.now()-previous.finishedAt<3600000){
    run.repairBase={screened:previous.screened,stats:previous.demandStats,at:previous.repairBase?.at??previous.finishedAt};
    run.catalogReadVersion=1;delete run.discoveryRetry;
    run.previewOnly=true;run.progressAt=Date.now();await beginLearning(run,store);
   }else if(preview){
    delete run.repairBase;
    // Reuse only identities from the earlier screen. Re-read all quotes,
    // never mutate a frozen forecast or treat a repaired preview as a plan.
    const memo=await store.getLearning?.();
    const ids=new Set((memo?.pending??[]).filter(p=>p.backdrop==='Black'&&p.at>=previous.startedAt&&p.at<=previous.finishedAt).map(identity));
    for(const row of previous.qualified??[])ids.add(identity(row));
    const pool=previous.candidates.filter(c=>!c.studyOnly&&ids.has(identity(c)));
    if(pool.length!==previous.screened){
     // Not all quotes belong to the current learning cohort. Fall back to
     // the complete earlier shortlist so none silently disappear.
     run.candidates=previous.candidates.filter(c=>!c.studyOnly);
    }else run.candidates=pool;
    run.catalogReadVersion=1;delete run.discoveryRetry;
    run.repriced=run.candidates.length;run.index=0;run.previewOnly=true;
    run.qualified=[];run.selected=[];run.reserves=[];run.rejected=[];run.progressAt=Date.now();
    delete run.studyError;delete run.demandStats;delete run.screened;
    await beginLearning(run,store);
   }
   delete run.notifiedAt;delete run.reportPartsSent;delete run.partialPreview;
   await store.saveResearchRun(run);await store.releaseCatalogLease(lease);
   await enqueue('catalog-scan',{kind:'research',run:run.id,index:run.index,discoveryIndex:run.discoveryIndex},{idempotencyKey:run.id+':retry:0',retentionSeconds:604800});
   if(preview)return run.repairBase?`Сверяю справочник и историю · коллекций ${retryIndices.length}. Без записи.`:
    `Повторная проверка Black · коллекций ${retryIndices.length} · расчётов ${run.repriced}. Без записи.`;
   return researchText(run);
  }
  if(all){
   if(await store.isPaused?.())return 'Автонастройка на паузе. Нажмите «Продолжить», чтобы запустить анализ.';
   if(!scheduledDay && (await store.getActiveResearchPlan?.())?.status==='applying')return 'Сначала дождитесь завершения применения текущего плана.';
   const [profile,subs]=await Promise.all([accountReader('/user/me',{},key,'token'),accountReader('/user/subscriptions',{},key,'token')]);
   if(!profile.ok||!subs.ok||!Array.isArray(subs.data)||!subs.data.length)throw Error('ACCOUNT_READ_FAILED');
   const sameInventory=previous?.fullCatalog&&runningResearch(previous)&&slotTarget(previous)===subs.data.length&&sameResearchSlots(previous,subs.data);
   if(sameInventory&&hasReserves(previous)&&previous.valuationVersion===VALUATION_VERSION&&previous.previousKey&&
      Date.now()-previous.startedAt<86400000&&Date.now()-(previous.progressAt??previous.startedAt)<STALLED_AFTER_MS){
    await store.releaseCatalogLease(lease);
    await enqueue('catalog-scan',{kind:'research',run:previous.id,index:previous.index,...(previous.status==='discovering'?discoveryCursor(previous):{})},{idempotencyKey:previous.id+':all-resume:'+previous.index+':'+previous.discoveryIndex+':'+Math.floor(Date.now()/60000),retentionSeconds:604800});
    return researchText(previous);
   }
   const balance=Number(profile.data.tonBalance);if(!Number.isFinite(balance)||balance<=0)throw Error('INVALID_BALANCE');
   const approved=await store.getActiveResearchPlan?.();
   const ceilings=['completed','blocked'].includes(approved?.status)?approved.rows??[]:[];
   const candidates=researchCandidates([],balance,'',subs.data,ceilings);
   // Older collection checkpoints used a narrower discovery filter.
   const run={id:randomUUID(),scope:'Black',fullCatalog:true,valuationVersion:VALUATION_VERSION,limitSearch:true,
    status:'discovering',startedAt:Date.now(),progressAt:Date.now(),
    index:0,balance,slotTarget:subs.data.length,slots:subs.data,candidates,selected:[],qualified:[],rejected:[],
    reserveTarget:RESERVE_TARGET,reserves:[],maxPerCollection:3,catalogReadVersion:1,
    weekly:!!store.isAutopilotEnabled,automatic:!!await store.isAutopilotEnabled?.(),
    marketSnapshots:recentSnapshots([...ceilings,...(previous?.qualified??[])],Date.now()),
    approvedCaps:approvedCeilings(ceilings),previousKey:previousKey(approved),
    coverage:[],collectionCaps:{'Chill Flame':3},discoveryIndex:0,peers:{},supply:{},
    ...(scheduledDay&&store.reviewTag?{reviewTag:store.reviewTag}:{}),
    scheduledDay:scheduledDay||(sameInventory?previous.scheduledDay:undefined)};
   if(store.allMarkets&&run.weekly){
    run.allMarkets=true;
    run.marketBased=true;
   }
   if(run.automatic){
    run.marketBased=true;
    run.poolVersion=1;
    run.alternates=[];
    run.previewOnly=!scheduledDay;
    run.autoFree=freeForAutomatic(run.slots,approved);
   }
   await beginLearning(run,store);
   await store.saveResearchRun(run);await store.releaseCatalogLease(lease);
   await enqueue('catalog-scan',{kind:'research',run:run.id,index:0,...(run.status==='discovering'?{discoveryIndex:run.discoveryIndex}:{})},{idempotencyKey:run.id+':all:0',retentionSeconds:604800});
   return researchText(run);
  }
  if(fill){
   if(previous?.preserveExisting&&['running','discovering'].includes(previous.status)){
    await store.releaseCatalogLease(lease);
    await enqueue('catalog-scan',{kind:'research',run:previous.id,index:previous.index,...(previous.status==='discovering'?{discoveryIndex:previous.discoveryIndex}:{})},{idempotencyKey:previous.id+':fill-resume:'+previous.index,retentionSeconds:604800});
    return researchText(previous);
   }
   const [profile,subs]=await Promise.all([readSatellite('/user/me',{},key,'token'),readSatellite('/user/subscriptions',{},key,'token')]);
   if(!profile.ok||!subs.ok||!Array.isArray(subs.data)||!subs.data.length)throw Error('ACCOUNT_READ_FAILED');
   const balance=Number(profile.data.tonBalance);if(!Number.isFinite(balance)||balance<=0)throw Error('INVALID_BALANCE');
   const selected=[];
   for(const s of subs.data.filter(s=>s.portalsAutobuy===true&&s.portalsAutobuyQuantity===1)){
    if(s.modelNames?.length!==1||JSON.stringify(s.backdropNames)!=='["Black"]')throw Error('UNEXPECTED_ACTIVE_ORDER');
    const r=previous?.selected.find(r=>r.collection===s.collectionName&&r.model===s.modelNames[0]&&r.backdrop==='Black');
    if(!r)throw Error('ACTIVE_ORDER_NOT_IN_RESEARCH');
    selected.push({...r,ceiling:Number(s.portalsAutobuyMaxPrice),retained:true});
   }
   if(selected.length>=subs.data.length)return 'Все имеющиеся слоты активны.';
   const occupied=new Set(subs.data.filter(s=>s.modelNames?.length===1&&s.backdropNames?.length===1).map(s=>identity({collection:s.collectionName,model:s.modelNames[0],backdrop:s.backdropNames[0]})));
   const candidates=(previous?.candidates||[]).filter(r=>r.backdrop==='Black'&&!occupied.has(identity(r))).sort((a,b)=>(b.day?.count||0)-(a.day?.count||0));
   const run={id:randomUUID(),scope:'Black',status:candidates.length?'running':'discovering',startedAt:Date.now(),index:0,balance,slotTarget:subs.data.length,slots:subs.data,candidates,selected,rejected:[],collectionCaps:{'Chill Flame':3},preserveExisting:true,discoveryIndex:previous?.discoveryIndex??0,discoveryTotal:previous?.discoveryTotal??132};
   await store.saveResearchRun(run);await store.releaseCatalogLease(lease);
   await enqueue('catalog-scan',{kind:'research',run:run.id,index:0,...(run.status==='discovering'?{discoveryIndex:run.discoveryIndex}:{})},{idempotencyKey:run.id+':fill:0',retentionSeconds:604800});
   return researchText(run);
  }
  if(audit&&previous?.scope==='Black'){
   const selected=[];
   for(const r of previous.selected){
    if(!consistentPrices(r.history))continue;
    const floors=(r.market?.rows||[]).map(m=>m.floor).filter(f=>Number.isFinite(f)&&f>0);
    if(!floors.length)continue;
    const ceiling=competitivePrice({ceiling:r.ceiling,day:r.history.day.q1,week:r.history.week.q1,floor:Math.min(...floors)});
    if(ceiling>0)selected.push({...r,ceiling,...(ceiling===r.ceiling?{}:{opportunities:undefined,evidence:undefined})});
   }
   previous={...previous,id:randomUUID(),revisedAt:Date.now(),selected};
   delete previous.partialPreview;
   previous.status=selected.length===slotTarget(previous)?'completed':previous.index<previous.candidates.length?'running':(previous.discoveryIndex??0)<(previous.discoveryTotal??132)?'discovering':'insufficient';
   previous.discoveryIndex??=0;await store.saveResearchRun(previous);
   if(previous.status==='completed')return researchText(previous);
  }
  if(previous?.scope==='Black'&&previous.selected?.some(r=>!consistentPrices(r.history))){
   const removed=previous.selected.filter(r=>!consistentPrices(r.history));
   previous={...previous,id:randomUUID(),revisedAt:Date.now(),selected:previous.selected.filter(r=>consistentPrices(r.history)),
    rejected:[...previous.rejected,...removed.map(r=>({collection:r.collection,model:r.model,backdrop:r.backdrop,reason:'INCONSISTENT_EXACT_PRICES'}))]};
   previous.status=previous.index<previous.candidates.length?'running':(previous.discoveryIndex??0)<(previous.discoveryTotal??132)?'discovering':'insufficient';
   previous.discoveryIndex??=0;await store.saveResearchRun(previous);
  }
  if(diversify&&previous?.scope==='Black'&&previous.selected?.length&&previous.collectionCaps?.['Chill Flame']!==3){
   const profile=await readSatellite('/user/me',{},key,'token');
   const balance=Number(profile.data?.tonBalance);
   if(!profile.ok||!Number.isFinite(balance)||balance<=0)throw Error('INVALID_BALANCE');
   previous={...previous,id:randomUUID(),balance,revisedAt:Date.now(),collectionCaps:{'Chill Flame':3},selected:diversifySelection(previous.selected).filter(r=>r.ceiling*1.03<=balance)};
   previous.status=previous.index<previous.candidates.length?'running':(previous.discoveryIndex??0)<(previous.discoveryTotal??132)?'discovering':'insufficient';
   previous.discoveryIndex??=0;
   await store.saveResearchRun(previous);
  }
  if(previous?.status==='insufficient'&&previous.scope==='Black'&&previous.discoveryIndex===undefined){
   previous.status='discovering';previous.discoveryIndex=0;await store.saveResearchRun(previous);
  }
  if(['running','discovering'].includes(previous?.status)&&previous.scope==='Black'){
   await store.releaseCatalogLease(lease);
   await enqueue('catalog-scan',{kind:'research',run:previous.id,index:previous.index,...(previous.status==='discovering'?{discoveryIndex:previous.discoveryIndex}:{})},{idempotencyKey:previous.id+':resume:'+previous.index+':'+(previous.discoveryIndex??0)+':'+Math.floor(Date.now()/60000),retentionSeconds:604800});
   return researchText(previous);
  }
  const catalog=await store.getCatalogRun();if(!catalog?.total)throw Error('NO_CATALOG');
  const [profile,subs]=await Promise.all([readSatellite('/user/me',{},key,'token'),readSatellite('/user/subscriptions',{},key,'token')]);
  if(!profile.ok||!subs.ok||!Array.isArray(subs.data)||!subs.data.length)throw Error('ACCOUNT_READ_FAILED');
  const balance=Number(profile.data.tonBalance);if(!Number.isFinite(balance)||balance<=0)throw Error('INVALID_BALANCE');
  const rows=await store.getCatalogRows(catalog.total);
  const run={id:randomUUID(),scope:'Black',status:'running',startedAt:Date.now(),index:0,balance,slotTarget:subs.data.length,slots:subs.data,
   candidates:researchCandidates(rows,balance,catalog.id,subs.data),selected:[],rejected:[],collectionCaps:{'Chill Flame':3}};
  // Reuse discoveries as candidates, never as sales evidence. Each is checked
  // again against current complete exact history and active marketplaces.
  const seen=new Set(run.candidates.map(identity));
  for(const r of previous?.scope==='Black'?previous.candidates||[]:[]){
   if(r.backdrop==='Black'&&!seen.has(identity(r))){run.candidates.push(r);seen.add(identity(r));}
  }
  if(!run.candidates.length){run.status='discovering';run.discoveryIndex=0;}
  await store.saveResearchRun(run);
  await store.releaseCatalogLease(lease);
  await enqueue('catalog-scan',{kind:'research',run:run.id,index:0,...(run.status==='discovering'?{discoveryIndex:0}:{})},{idempotencyKey:run.id+':0',retentionSeconds:604800});
  return researchText(run);
 }finally{await store.releaseCatalogLease(lease);}
}
function discoveryCursor(run){
 return {discoveryIndex:run.discoveryIndex,...(run.discoveryRetry?{discoveryAttempt:run.discoveryRetry.attempt}:{}),
  ...(run.partition?{modelOffset:run.partition.end}:{})};
}

function queueDiscovery(run,enqueue){
 const retry=run.discoveryRetry;
 return enqueue('catalog-scan',{kind:'research',run:run.id,index:run.index,...discoveryCursor(run)},
  {idempotencyKey:run.id+':discover:'+run.discoveryIndex+(retry?':attempt:'+retry.attempt:'')+(run.partition?':models:'+run.partition.end:''),
   ...(retry&&!run.partition?{delaySeconds:retry.attempt===1?10:30}:{}),retentionSeconds:604800});
}

// A retry is a new bounded queue delivery for just this index. Do not feed
// partial pages to either the candidate list or the peer-price baseline.
async function readCatalogIndex(run,key,scan){
 const index=run.discoveryIndex;
 const options={offset:index,limit:1,maxPages:60,backdrop:'Black',historyOnly:true,
  ...(run.limitSearch?{limitDiscovery:true}:{}),...(run.allMarkets?{allMarkets:true}:{})};
 if(!run.fullCatalog||run.catalogReadVersion!==1)return scan(key,options);
 const retry=run.discoveryRetry;
 const prior=run.retryIndices?run.coverage[index]:null;
 const attempt=retry?.attempt??0;
 // Fall back to the same documented history, unfiltered by the server, only
 // if it rejects the backdrop parameter. Validate the entire window locally.
 if(retry?.filterLocally||/^(READ_HTTP_400|READ_HTTP_422)$/.test(retry?.error??prior?.error))
  options.filterLocally=true;
 const parts=run.partition;
 if(options.filterLocally||parts)Object.assign(options,{filterLocally:true,modelTake:attempt===2?2:5,
   modelOffset:parts?.end??0,now:parts?.now??Date.now()});
 const known=parts?.name??retry?.collection??(prior?.missingName?null:prior?.collection);
 const expected=run.discoveryTotal??parts?.total??retry?.total??(prior?run.coverage.length:null);
 options.maxPages=retry?.maxPages??(prior?.error==='PAGE_LIMIT_REACHED'?100:60);
 // Leave headroom for the inner per-request retry, checkpoint and enqueue.
 const deadline=AbortSignal.timeout(190000);
 options.fetcher=(url,init)=>fetch(url,{...init,signal:AbortSignal.any([deadline,init.signal])});
 let result,error;
 try{result=await scan(key,options);}
 catch(e){
  if(e.message==='API_KEY_MISSING'||e.message==='INVALID_SCAN_RANGE')throw e;
  error=/^(READ_HTTP_\d{3}|INVALID_CATALOG)$/.test(e.message)?e.message:'READ_FAILED';
 }
 const row=result?.collections?.length===1?result.collections[0]:null;
 const size=Number.isSafeInteger(result?.catalogTotal)&&result.catalogTotal>index?result.catalogTotal:null;
 const total=expected??size;
 if(deadline.aborted)error='READ_TIMEOUT';
 if(!error){
  if(!size||!row?.collection||typeof row.collection!=='string')error='INVALID_CATALOG';
  else if(size!==total||known&&known!==row.collection||
    run.coverage.some((r,i)=>i!==index&&r.collection===row.collection))error='CATALOG_CHANGED';
  else if(row.complete!==true&&!(options.filterLocally&&row.excludedBlack&&row.dictionary>0&&row.hasExactBlack===false&&!row.combinations?.length))
   error=/^(READ_HTTP_\d{3}|INVALID_ATTRIBUTES|INVALID_HISTORY|UNSORTED_HISTORY|MISSING_SALE_ID|PAGE_LIMIT_REACHED|READ_FAILED)$/.test(row.error)?row.error:'READ_FAILED';
 }
 if(!error&&(parts||row.partition)){
  const p=row.partition;
  if(!p||p.start!==(parts?.end??0)||p.end<=p.start||p.end>p.names.length||
     parts&&JSON.stringify(parts.names)!==JSON.stringify(p.names))error='CATALOG_CHANGED';
  else{
   const combinations=[...(parts?.combinations??[]),...row.combinations];
   const observedSales=(parts?.observedSales??0)+row.observedSales;
   const pages=(parts?.pages??0)+row.pages;
   if(p.end<p.names.length){
    run.partition={name:row.collection,names:p.names,total,end:p.end,now:options.now,combinations,observedSales,pages};
    return null;
   }
   Object.assign(row,{combinations,observedSales,pages,partitionModels:p.names.length});
   delete row.partition;
  }
 }
 delete run.partition;
 const collection=known??(error==='CATALOG_CHANGED'||error==='INVALID_CATALOG'?null:row?.collection);
 if(error&&attempt<2&&!['READ_HTTP_401','READ_HTTP_403'].includes(error)){
  run.discoveryRetry={attempt:attempt+1,collection,total,error,...(options.filterLocally?{filterLocally:true}:{}),
   maxPages:error==='PAGE_LIMIT_REACHED'?Math.min(options.maxPages+40,140):options.maxPages};
  return null;
 }
 delete run.discoveryRetry;
 if(!error)return {...result,readAttempts:attempt+1};
 // No collection list was obtained at all if total is null. Keep the error
 // visible and fail closed, never fabricate a completed single-item catalog.
 return {startedAt:result?.startedAt??new Date().toISOString(),catalogTotal:total,readAttempts:attempt+1,
  collections:[{collection:collection||'№'+(index+1),missingName:!collection,complete:false,error,
    dictionary:row?.dictionary,hasExactBlack:row?.hasExactBlack,pages:row?.pages,combinations:[]}]};
}

export async function processResearchStep(message,{store,key,send,enqueue,variantReader=readVariant,marketReader=readCrossMarket,scan=scanCatalog,wait=sleep,supplyReader=readModelSupply,accountReader=readSatellite}){
 const lease=await researchLease(store,wait,10);
 try{
  const run=await store.getResearchRun();if(!run||run.id!==message.run)return;
  if((run.scheduledDay||run.limitSearch)&&await store.isPaused?.())return;
  if(!['running','discovering'].includes(run.status)){
   if((run.scheduledDay||hasReserves(run))&&finished(run)&&!run.notifiedAt)await sendScheduledResearch(run,store,send,{enqueue,key,accountReader});
   return;
  }
  if(run.status==='discovering'){
   if(message.discoveryIndex===run.discoveryIndex&&(message.discoveryAttempt??0)===(run.discoveryRetry?.attempt??0)&&
      (message.modelOffset??0)===(run.partition?.end??0)){
    const result=await readCatalogIndex(run,key,scan);
    if(!result){
     run.progressAt=Date.now();
     await store.saveResearchRun(run);
     await store.releaseCatalogLease(lease);
     await queueDiscovery(run,enqueue);
     return run.status;
    }
    if(run.valuationVersion===VALUE_VERSION)for(const row of result.collections){
     const peers=row.complete?(row.combinations||[]).filter(c=>c.backdrop==='Black'&&c.distinctWeek>=3&&c.distinctMedian>0):[];
     (run.peers??={})[row.collection]=peers.map(c=>[c.model,c.distinctMedian]);
    }
    const seen=new Set(run.candidates.map(identity));
    if(run.limitSearch){
     const fees=venueCosts();
     for(const row of result.collections)for(const candidate of limitCandidates(row,run.balance,Date.parse(result.startedAt)||Date.now(),fees,run.allMarkets)){
      const id=identity(candidate);
      if(!seen.has(id)){run.candidates.push(candidate);seen.add(id);}
     }
    }
    for(const row of result.collections)for(const c of row.combinations||[]){
     const candidate={...c,collection:row.collection};
     const id=identity(candidate);
     if(run.valuationVersion===VALUE_VERSION&&c.backdrop==='Black'&&c.distinctWeek>=4&&c.day?.count>=1&&c.discovery?.low*1.03<=run.balance){
      // These are names for an independent, read-only replay. They never
      // enter the real proposal through the paper shortlist.
      const pool=(run.paperPool??=[]);
      if(!pool.some(p=>identity(p)===id))pool.push({collection:row.collection,model:c.model,backdrop:'Black',distinctWeek:c.distinctWeek});
      pool.sort((a,b)=>b.distinctWeek-a.distinctWeek);
      pool.length=Math.min(pool.length,slotTarget(run));
     }
     if((run.valuationVersion!==VALUE_VERSION||c.distinctWeek===undefined||c.distinctWeek>=8)&&discoveryCandidate(c,run.balance,Date.parse(result.startedAt)||Date.now())&&!seen.has(id)){
      run.candidates.push(run.limitSearch?{collection:row.collection,model:c.model,backdrop:'Black'}:candidate);seen.add(id);
     }
    }
    const scannedIndex=run.discoveryIndex;
    run.discoveryIndex++;run.discoveryTotal=result.catalogTotal;
    if(run.fullCatalog){
     const coverage=result.collections.map(r=>({collection:r.collection,complete:r.complete,error:r.error,observedSales:r.observedSales,date:result.startedAt,
      ...(r.excludedBlack?{excludedBlack:true}:{}),
      ...(r.dictionary!==undefined?{dictionary:r.dictionary,hasExactBlack:r.hasExactBlack}:{}),
      ...(r.pages!==undefined?{pages:r.pages}:{}),...(r.partitionModels?{partitionModels:r.partitionModels}:{}),
      ...(result.readAttempts?{attempts:result.readAttempts}:{}),...(r.missingName?{missingName:true}:{}),
      ...(run.limitSearch?{traded:(r.combinations??[]).filter(c=>c.backdrop==='Black').length}:{})}));
     if(run.retryIndices){
      run.coverage[scannedIndex]=coverage[0];run.retryCursor++;
      run.discoveryIndex=run.retryIndices[run.retryCursor]??result.catalogTotal;
      run.status=run.retryCursor<run.retryIndices.length?'discovering':run.index<run.candidates.length?'running':run.selected.length===slotTarget(run)?'completed':'insufficient';
     }else{
      run.coverage.push(...coverage);
      if(run.discoveryIndex>=result.catalogTotal)includeDue(run);
      run.status=run.discoveryIndex<result.catalogTotal?'discovering':run.candidates.length?'running':'insufficient';
     }
     if(finished(run))await finalizeResearch(run,store,key,accountReader);
    }else run.status=run.index<run.candidates.length?'running':run.discoveryIndex<result.catalogTotal?'discovering':'insufficient';
    run.progressAt=Date.now();
    await store.saveResearchRun(run);
    if(!run.scheduledDay&&['completed','insufficient'].includes(run.status))await sendScheduledResearch(run,store,send,{enqueue,key,accountReader});
    else if(!run.scheduledDay&&!run.maxPerCollection&&run.discoveryIndex%10===0)try{await send(researchText(run));}catch{}
    if(run.scheduledDay&&['completed','insufficient'].includes(run.status))await sendScheduledResearch(run,store,send,{enqueue,key,accountReader});
   }
   await store.releaseCatalogLease(lease);
   if(run.status==='discovering')await queueDiscovery(run,enqueue);
   else if(run.status==='running')await enqueue('catalog-scan',{kind:'research',run:run.id,index:run.index},{idempotencyKey:run.id+':'+run.index,retentionSeconds:604800});
   return run.status;
  }
  if(run.index===message.index&&!(run.catalogReadVersion===1&&message.discoveryIndex!==undefined)){
   const candidate=run.candidates[run.index];
   if(!candidate)throw Error('EMPTY_RESEARCH');
   const {collection,model,backdrop}=candidate;
   if(backdrop!=='Black')throw Error('BLACK_ONLY_RESEARCH');
   const cap=run.collectionCaps?.[collection];
   let reason='INSUFFICIENT_EXACT_SALES',selected;
   if(!run.fullCatalog&&cap!==undefined&&run.selected.filter(r=>r.collection===collection).length>=cap){
    reason='COLLECTION_LIMIT';
   }else{
   const now=Date.now();
   const useValue=run.valuationVersion===VALUE_VERSION;
   let history;
   try{history=await variantReader(collection,model,backdrop,key,{maxPages:useValue?36:100,now,includeSales:true,excludeRetiredMarkets:true,valueHistory:useValue});}
   catch(error){if(run.limitSearch||error.message==='INVALID_VARIANT_REQUEST')history={ok:false,complete:false};else throw error;}
   observeQuote(run,candidate,history,now);
   const {sales,valueSales,...stats}=history;
   history=stats;
   if(!history.ok||!history.complete)reason='EXACT_SALES_UNAVAILABLE';
   else if(!useValue&&history.day.count>=2&&history.week.count>=8&&!consistentPrices(history))reason='INCONSISTENT_EXACT_PRICES';
   const extended=useValue&&run.limitSearch===true;
   const strict=history.day?.count>=2&&history.week?.count>=8;
   if(!candidate.studyOnly&&history.ok&&history.complete&&(strict||extended&&history.week.count>=3)&&(useValue||consistentPrices(history))){
    const liveSlot=run.scheduledDay&&store.saveMarketObservation&&run.slots?.find(slot=>slot._id&&slot.portalsAutobuy===true&&
      slot.collectionName===collection&&slot.modelNames?.length===1&&slot.modelNames[0]===model&&
      slot.backdropNames?.length===1&&slot.backdropNames[0]===backdrop);
    let market;
    try{market=await marketReader(collection,key,undefined,undefined,backdrop,model,{captureListings:useValue||Boolean(liveSlot),...(extended?{parallelBooks:true}:{}),...(hasReserves(run)?{retryMissing:true}:{})});}
    catch(error){if(!extended)throw error;market={ok:false,rows:[]};}
    if(liveSlot&&market.rows?.length){
      try { await captureMarketObservation({store,runId:run.id,slotId:liveSlot._id,market,key}); }
      catch { console.warn('Scheduled market observation unavailable'); }
    }
    const floors=(market.rows||[]).map(r=>r.floor).filter(f=>Number.isFinite(f)&&f>0);
    reason='EXACT_MARKET_UNAVAILABLE';
    if(useValue&&(market.ok||hasReserves(run)&&market.rows?.length===LISTING_MARKETS.length)&&floors.length){
     if(run.marketBased&&(run.allMarkets||run.automatic&&run.poolVersion===1)){
      const pick=marketQuote(candidate,{...history,valueSales},market,{now,marketNow:Date.now(),balance:run.balance,allMarkets:run.allMarkets===true});
      if(pick.value){
       const summary={...market,rows:market.rows.map(({listings,...row})=>row)};
       selected={collection,model,backdrop,...pick,minWeek:3,pricing:'value',value:pick.value,history,market:summary,checkedAt:Date.now()};
      }else reason=pick.reason;
     }else{
     const supply=run.supply??={};
     if(!Object.hasOwn(supply,collection))supply[collection]=await supplyReader(collection,key);
     const rule=run.weekly?weeklyLimit(candidate,{...history,valueSales},market,Date.now()):null;
     const cap=Math.min(run.balance/1.03,candidate.approvedCeiling??Infinity,run.approvedCaps?.[identity(candidate)]??Infinity,rule?.cap??Infinity);
     const options={now,balance:run.balance,cap,context:priceContext(run,collection,model)};
     let pick=!market.ok?{reason:'EXACT_MARKET_UNAVAILABLE'}:strict?valuePick(candidate,{...history,valueSales},market,options):{reason:'INSUFFICIENT_EXACT_SALES'};
     // Never relax an already active bid. Only a new proposal for a free
     // slot may use the additional pricing rule, after owner approval.
     if(extended&&!pick.value&&!run.slots.some(s=>s.portalsAutobuy&&overlapsPartial(s,candidate)))
      pick=hasReserves(run)?fallbackPick(candidate,{...history,valueSales},market,
       {...options,marketNow:Date.now(),snapshot:run.marketSnapshots?.[identity(candidate)]}):
       limitPick(candidate,{...history,valueSales},market,options);
     if(rule?.error)pick={reason:rule.error};
     // A route that was ranked first by projected margin may have no realistic
     // entry. Check other supported venues on the same captured books too.
     if(run.automatic&&rule&&!rule.error&&!evidenceSummary(rule,pick,now)?.confirmed&&
        !run.slots.some(s=>s.portalsAutobuy&&overlapsPartial(s,candidate))){
      const viable=[];
      for(const venue of Object.keys(BUY_MARKETS)){
       const cfg={...options,venue,marketNow:Date.now()};
       const base=strict?valuePick(candidate,{...history,valueSales},market,cfg):null;
       const choice=evidenceSummary(rule,base,now)?.confirmed?base:
        fallbackPick(candidate,{...history,valueSales},market,cfg);
       if(evidenceSummary(rule,choice,now)?.confirmed)viable.push(choice);
      }
      if(viable.length)pick=viable.sort(byEvidence)[0];
     }
     if(pick.value){
      const {value,ceiling}=pick;
      const marketSummary={...market,rows:market.rows.map(({listings,...row})=>row)};
      selected={collection,model,backdrop,ceiling,minWeek:value.mode==='limit'?3:8,pricing:'value',value,history,market:marketSummary,checkedAt:Date.now()};
      if(rule)selected.weekly=evidenceSummary(rule,pick,now);
      if(hasReserves(run)&&value.mode==='limit'){
       selected.fallbackAllowed=true;
       if(pick.snapshot)selected.fallbackSnapshot=pick.snapshot;
      }
     }else reason=pick.reason||reason;
     }
    }else if(!useValue&&market.ok&&market.rows.length===LISTING_MARKETS.length&&floors.length){
     const floor=Math.min(...floors),price=competitivePrice({ceiling:Math.min(run.balance/1.03,candidate.approvedCeiling??Infinity,run.approvedCaps?.[identity(candidate)]??Infinity),day:history.day.q1,week:history.week.q1,floor});
     reason='NO_POSITIVE_MARGIN';
     if(price>0&&price*1.03<=run.balance){
      const evidence=sales&&recommendPurchase(sales,{history,market,now,cap:price});
      const ceiling=evidence?.price??price;
      const opportunities=sales&&compareBids(sales,{history,market,now,balance:run.balance,markets:Object.keys(BUY_MARKETS),current:candidate.current,cap:ceiling});
      const marketSummary={...market,rows:market.rows.map(({listings,...row})=>row)};
      selected={collection,model,backdrop,ceiling,minWeek:8,pricing:'competitive',history,market:marketSummary,checkedAt:Date.now(),opportunities,evidence};
     }
    }
   }
   }
   if(selected){
    if(run.fullCatalog){
     run.qualified.push(selected);
     if(!run.marketBased){
      if(hasReserves(run))Object.assign(run,selectWithReserves(run));
      else run.selected=run.limitSearch?selectAdditions(run):rankResearch(run.qualified,slotTarget(run));
     }
    }
    else run.selected.push(selected);
   }else if(!candidate.studyOnly)run.rejected.push({collection,model,backdrop,reason});
   run.index++;
   run.status=run.fullCatalog?(run.index<run.candidates.length?'running':run.selected.length===slotTarget(run)?'completed':'insufficient'):
    run.selected.length===slotTarget(run)?'completed':run.index===run.candidates.length?(run.discoveryIndex===undefined||run.discoveryIndex<run.discoveryTotal?'discovering':'insufficient'):'running';
   if(finished(run))await finalizeResearch(run,store,key,accountReader);
   if(run.status==='discovering'&&run.discoveryIndex===undefined)run.discoveryIndex=0;
   run.progressAt=Date.now();
   await store.saveResearchRun(run);
   if(!run.scheduledDay&&!run.maxPerCollection&&!(hasReserves(run)&&finished(run))&&(run.status!=='running'||run.index%(run.limitSearch&&run.candidates.length>100?25:10)===0))try{
    const parts=run.status==='running'
     ? [`Проверено сочетаний ${run.index}/${run.candidates.length}. ${selectionSummary(run)} Итоговый список придёт после завершения.`]
     : splitTelegramText(researchText(run));
    for(const [index,part] of parts.entries()){
     await send(part,index===parts.length-1?researchOptions(run):{});
    }
   }catch{}
   if((run.scheduledDay||hasReserves(run))&&finished(run))await sendScheduledResearch(run,store,send,{enqueue,key,accountReader});
  }
  if(run.status==='discovering'){
   await store.releaseCatalogLease(lease);
   await queueDiscovery(run,enqueue);
  }else if(run.status==='running'){
   // Release before publishing: fast delivery can otherwise collide with our
   // own lease and impose a full queue retry interval on the following step.
   await store.releaseCatalogLease(lease);
   await enqueue('catalog-scan',{kind:'research',run:run.id,index:run.index},{idempotencyKey:run.id+':'+run.index,retentionSeconds:604800});
  }
  return run.status;
 }finally{await store.releaseCatalogLease(lease);}
}
async function sendScheduledResearch(run,store,send,deps){
 if(!send||run.notifiedAt||await store.isPaused?.())return;
 if(run.automatic){
  if(run.previewOnly){
   const p=run.partialPreview;
   const outside=run.coverage.filter(c=>c.excludedBlack);
   const head=`${run.retryIndices?'Досбор':'Проверка'} Black · ${run.coverage.filter(c=>c.complete).length}/${run.discoveryTotal?run.discoveryTotal-outside.length:'?'} коллекций`;
   const body=p?.error||[run.marketBased?
    `Спрос подтверждён · ${run.qualified.length} из ${run.index} проверенных сочетаний`:
    `Спрос подтверждён · ${run.qualified.length} из ${run.screened} расчётов`,
    `Для свободных слотов · ${p?.additions?.length??0} · резерв ${p?.reserves?.length??0}/10`].join('\n');
   const top=p?.additions?.slice(0,3).map(a=>{
    const r=run.selected.find(r=>r.collection===a.collection&&r.model===a.model);
    return `${a.collection} / ${a.model} · ${a.ceiling.toFixed(2)} → ~${r.value.exit.toFixed(2)} TON`;
   })??[];
   const missing=run.coverage.filter(c=>!c.complete&&!c.excludedBlack);
   const gaps=missing.length?'Нет полной истории · '+missing.slice(0,3).map(c=>c.collection+(/^READ_HTTP_\d{3}$/.test(c.error)?' (HTTP '+c.error.slice(-3)+')':'')).join(', '):null;
   await inspectBackground(store,run);
   const scoped=outside.length?'Нет фона Black по справочнику · '+outside.slice(0,3).map(c=>c.collection).join(', '):null;
   const asOf=run.repairBase?'Прежние расчёты · '+new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'}).format(run.repairBase.at)+' МСК':null;
   await send([head,scoped,gaps,asOf,body,demandText(run),...top,'Без записи. Автоподбор по расписанию.'].filter(Boolean).join('\n'));
  }else{
   const reason=await publishAutomatic(run,{store,...deps});
   if(run.marketBased)await inspectBackground(store,run);
   if(reason&&!await store.isPaused())await send(autoSummary(run,reason));
  }
  run.notifiedAt=Date.now();
  await store.saveResearchRun(run);
  return;
 }
 const parts=splitTelegramText(researchText(run));
 for(let i=run.reportPartsSent||0;i<parts.length;i++){
  if(await store.isPaused?.())return;
  await send(parts[i],i===parts.length-1?researchOptions(run):{});run.reportPartsSent=i+1;await store.saveResearchRun(run);
 }
 run.notifiedAt=Date.now();await store.saveResearchRun(run);
}
export function splitTelegramText(text) {
 const parts = [];
 while(text.length > 3800) {
  const newline = text.lastIndexOf('\n', 3800);
  const end = newline > 0 ? newline : 3800;
  parts.push(text.slice(0,end));
  text = text.slice(newline > 0 ? end + 1 : end);
 }
 if(text) parts.push(text);
 return parts;
}
const readableReason={
 INSUFFICIENT_UNIQUE_SALES:'мало разных проданных экземпляров',INSUFFICIENT_EXACT_SALES:'мало продаж точного сочетания',
 NO_SUPPORTED_VENUE:'не подтверждён спрос по цене выхода',NO_VERIFIED_VENUE:'нет подходящей площадки',
 EXACT_SALES_UNAVAILABLE:'история недоступна',EXACT_MARKET_UNAVAILABLE:'предложения недоступны',
 MISSING_SERIALS:'нет номеров подарков для проверки',INVALID_PRICE:'не удалось рассчитать цену',
 TEMPORARY_MARKET_UNAVAILABLE:'временный сбой площадки, недостаточно других данных',
 MARKET_ACCESS_DENIED:'отказано в доступе к рыночным данным',NO_REPEATED_FOLLOW_THROUGH:'нет устойчивого спроса после покупки',
};
function selectionSummary(run){
 if(!hasReserves(run))return `Подобрано для слотов ${run.selected.length}/${slotTarget(run)}.`;
 const active=run.slots.filter(s=>s.portalsAutobuy===true);
 const proposed=run.partialPreview?.additions?.length??run.selected.filter(r=>!active.some(s=>overlapsPartial(s,r))).length;
 return `Основных позиций ${active.length+proposed}/${slotTarget(run)} (действующих ${active.length}, новых ${proposed}). Запасных ${run.reserves.length}/${RESERVE_TARGET}.`;
}
function coverageSummary(run){
 const pool=[...run.selected,...run.reserves];
 const limited=pool.filter(r=>r.value?.coverage===3);
 const lowered=pool.filter(r=>r.value?.fallbackMode);
 return [
  ...(limited.length?[`По трём площадкам с недавним полным снимком рассчитано ${limited.length}.`]:[]),
  ...(lowered.length?[`С дополнительной проверкой цены выхода — ${lowered.length}.`]:[]),
  ...(run.reviewBalance!==undefined&&run.reviewBalance!==run.balance?
   [`Баланс при итоговой сверке ${run.reviewBalance.toFixed(2)} TON.`]:[]),
  ...(run.reserves.length<RESERVE_TARGET?['Запасных меньше цели. Включены только прошедшие проверку сочетания.']:[]),
 ];
}
function entrySummary(run){
 const added=run.partialPreview.additions;
 const values=run.selected.filter(r=>added.some(a=>a.collection===r.collection&&a.model===r.model)).map(r=>r.value);
 const covered=values.filter(v=>Number.isSafeInteger(v.entries30));
 return [
  `По цене ставки или ниже за неделю были сделки у ${values.filter(v=>v.entries>0).length} из ${added.length} новых сочетаний.`,
  ...(covered.length?[`За 30 дней проверено ${covered.length} из ${added.length}. Сопоставимые покупки в лимите — у ${covered.filter(v=>v.entries30>0).length}. После них продажи по ориентиру за 72 ч — у ${covered.filter(v=>v.hits30>0).length}, неоднократно — у ${covered.filter(v=>v.repeated30).length}.`]:[]),
  'Это сделки рынка с разными номерами. Исполнение и прибыль не гарантированы.'
 ];
}
export function researchText(run,{offerConfirmation=true}={}){
 if(!run)return 'Подбор портфеля ещё не запущен.';
 if(run.maxPerCollection===3&&run.weekly){
  const count=run.coverage.length,full=run.coverage.filter(c=>c.complete).length;
  const title=`Black · ${slotTarget(run)} слотов · до 3 на коллекцию`;
  if(!finished(run))return [title,
   run.status==='discovering'?`Сбор продаж · ${count}/${run.discoveryTotal??'…'} коллекций`:
    `Сверка предложений · ${run.index}/${run.candidates.length}`,
   run.previewOnly?'Проверка без изменения ставок. Итог пришлю по завершении.':'Итог пришлю после проверки.'].join('\n');
  const stats=`История за неделю · ${full}/${run.discoveryTotal} коллекций · ${run.index} проверок`;
  const body=run.partialPreview?.error||(!isPartialResearch(run)?'Подходящих новых ставок нет.':
   offerConfirmation?confirmationText(run):selectionSummary(run));
  return [title,stats,body].join('\n');
 }
 const trials=['completed','insufficient'].includes(run.status)?trialCandidates(run.revisedAt?run.selected:run.qualified||run.selected):[];
 const done=['completed','insufficient'].includes(run.status);
 const supplemental=run.limitSearch&&done&&run.partialPreview&&!run.partialPreview.error;
 const status={discovering:'собираю историю',running:'сверяю цены и продажи',completed:'полный план готов',insufficient:'анализ завершён'}[run.status]||run.status;
 const lines=[`Подбор Black для ${slotTarget(run)} слотов${hasReserves(run)?' и '+RESERVE_TARGET+' запасных позиций':''} — ${status}.`,
  run.status==='discovering'?`К детальной проверке пока отобрано ${run.candidates.length}.`:
  `Проверено сочетаний после отбора ${run.index}/${run.candidates.length}. ${hasReserves(run)?selectionSummary(run):supplemental?'Для добавления отобрано '+run.partialPreview.additions.length+'.':'Подобрано '+run.selected.length+'/'+slotTarget(run)+'.'}`,
  ...(done&&hasReserves(run)?coverageSummary(run):[]),
  ...(run.limitSearch?[`Сочетаний Black с продажами за неделю в просмотренной истории — ${run.coverage.reduce((n,c)=>n+(c.traded??0),0)}.`]:[]),
  ...(run.fullCatalog?[`Обход коллекций ${run.coverage.length}/${run.discoveryTotal??'?'}. Продажи Black за 7 дней по данным Gift Satellite — полная история у ${run.coverage.filter(r=>r.complete).length}, неполная у ${run.coverage.filter(r=>!r.complete).length}.`,
   `Данные с ${new Date(run.startedAt).toISOString()}${run.finishedAt?' по '+new Date(run.finishedAt).toISOString():''}; баланс при запуске ${run.balance.toFixed(2)} TON.`,
   ...(run.limitSearch?[]:run.valuationVersion===VALUE_VERSION?['Учитываю цены других моделей Black, тираж, доступные предложения и последующие продажи на той же площадке за 24 и 72 часа.']:
   run.valuationVersion>=3?['Приоритет — сделки в пределах лимита в разные дни и сопоставимые продажи на той же площадке.']:
    ['Приоритет — число сделок, которые укладывались бы в расчётный лимит на площадках автобая.'])]:[]),
  ...(run.preserveExisting?[`Действующих ставок сохраняется: ${run.selected.filter(r=>r.retained).length}; изменения только для свободных мест.`]:[]),
  ...(run.collectionCaps?.['Chill Flame']===3?['Chill Flame: максимум 3 слота; остальные — другие коллекции.']:[]),
  ...(run.discoveryIndex!==undefined&&!run.fullCatalog?[`Дополнительный сбор Black: ${run.discoveryIndex}/${run.discoveryTotal??132} коллекций.`]:[]),
  ...(run.status==='insufficient'&&!run.selected.length&&!run.reserves?.length?['Подходящих ставок нет. Подтверждать нечего. Действующие слоты не менялись.']:[]),
  ...(run.status==='running'&&run.candidates[run.index]?[`Следующий: ${run.candidates[run.index].collection} / ${run.candidates[run.index].model} / ${run.candidates[run.index].backdrop}.`]:[]),
  ...(['completed','insufficient'].includes(run.status)&&run.rejected?.length
   ? [`Причины отклонений: ${Object.entries(run.rejected.reduce((counts,{reason})=>{
     counts[reason]=(counts[reason]||0)+1;return counts;
    },{})).map(([reason,count])=>`${readableReason[reason]??reason} — ${count}`).join(', ')}.`] : []),
  ...(run.selected.some(r=>r.evidence)?[
   `Состав: приоритет ${run.selected.filter(r=>r.evidence?.tier===2).length}, ограниченные данные ${run.selected.filter(r=>r.evidence?.tier===1).length}, резерв ${run.selected.filter(r=>r.evidence?.tier===0).length}.`,
   'Для резерва не подтверждён полный сценарий покупки и перепродажи по рассчитанной цене.']:[]),
  ...(supplemental&&offerConfirmation?[]:run.selected).map((r,i)=>r.value?`${i+1}. ${r.collection} / ${r.model} · ${valueLabel(r.value)} · до ${r.ceiling.toFixed(2)} TON`:`${i+1}. ${r.collection} / ${r.model} / ${r.backdrop}: до ${r.ceiling.toFixed(2)} TON; ${r.history.day.count}/${r.history.week.count} продаж${r.evidence?`; ${evidenceLabel(r.evidence.tier)}, подходящих сделок за неделю: ${r.evidence.week}`:r.opportunities?`, в пределах лимита ${r.opportunities.standard.day}/${r.opportunities.standard.week}`:''}.`),
  ...(supplemental&&run.partialPreview.additions.length?entrySummary(run):[]),
  ...(hasReserves(run)&&done&&!offerConfirmation&&run.reserves.length?['Запасные варианты по порядку проверки',
    ...run.reserves.map((r,i)=>`З${i+1}. ${r.collection} / ${r.model} · ${valueLabel(r.value)} · до ${r.ceiling.toFixed(2)} TON`)]:[]),
  ...(trials.length?['Отдельные ставки для обсуждения. Узкий разброс цен по нескольким площадкам, расчёт до расходов на перевод.',
   ...trials.map(row=>{const {trial,standard,current}=row.opportunities; return `${row.collection} / ${row.model} / Black: ${trial.price.toFixed(2)} TON, +${trial.week-Math.max(standard.week,current.week)} исторических сделок за неделю, запас ${trial.net.toFixed(2)} TON.`;}),
   'Эти ставки требуют отдельного согласования.']:[]),
  ...(run.scheduledDay?[`Ежедневный поиск за ${run.scheduledDay}. Новых сочетаний в подборке: ${run.selected.filter(r=>!run.slots.some(s=>s.collectionName===r.collection&&JSON.stringify(s.modelNames)==JSON.stringify([r.model])&&JSON.stringify(s.backdropNames)==JSON.stringify([r.backdrop]))).length}.`,
   'Источники: агрегатор Gift Satellite, Telegram, Portals, MRKT и Onchain. Новый состав — только после вашего согласования; кнопки «Основания» показывают расчёты.']:[]),
  run.limitSearch?'Основной отбор — от 2 разных номеров за сутки и 8 за неделю. Дополнительный — от 3 за неделю, из них минимум 2 на одной площадке с интервалом от 18 ч и последней продажей за 72 ч. Запас после расчётных расходов от 4–5% и не менее 1,50 TON. Ставки не менялись.':
  run.valuationVersion===VALUE_VERSION?'Минимум 2 разных подарка за сутки и 8 за неделю. Расходы оценочные. Подбор сам по себе ставки не меняет.':'Требуется полная точная история: минимум 2 продажи за сутки и 8 за неделю. Ценовые расхождения более чем вдвое исключаются. Покупка: 3%; продажа: резерв 2%; запас 1,5 TON до переводов. Это анализ; слоты не изменялись.'];
 if((run.status==='completed'||isPartialResearch(run))&&offerConfirmation)lines.push(confirmationText(run));
 return lines.join('\n');
}

function trialCandidates(rows) {
 const extra=row=>row.opportunities.trial.week-Math.max(row.opportunities.standard.week,row.opportunities.current.week);
 return rows.filter(row=>row.opportunities?.trial).sort((a,b)=>extra(b)-extra(a)||b.opportunities.trial.net-a.opportunities.trial.net).slice(0,5);
}

export function researchDetails(run,page){
 const pages=researchPageCount(run);
 if(!pages)return 'Пока нет сочетаний с расчётом.';
 if(!Number.isInteger(page)||page<0||page>=pages)return `Укажите номер страницы от 0 до ${pages-1}.`;
 const fixed=n=>Number.isFinite(n)?n.toFixed(2):'нет';
 const rows=[...run.selected,...(run.reserves??[])];
 return [`Расчёты Black · страница ${page+1}/${pages}.`,
  ...(page===0&&run.fullCatalog?[`Неполная общая история: ${(run.coverage||[]).filter(r=>!r.complete).map(r=>r.collection+' ('+r.error+')').join('; ')||'нет'}.`]:[]),
  ...rows.slice(page*7,page*7+7).map((r,i)=>{
   const index=page*7+i;
   const label=index<run.selected.length?String(index+1):'Запасной '+(index-run.selected.length+1);
   if(r.weekly?.proof?.kind==='liquid'){
    const v=r.value;
    return [`${label}. ${r.collection} / ${r.model} / Black · ${v.market==='all4'?'Telegram + Portals + MRKT + Marketapp':v.market}`,
     ...(v.market==='all4'?[`Предложений ${v.askCount} · медиана ${fixed(v.askMedian)} TON · 4 площадки`]:[]),
     `Медиана ${fixed(r.weekly.median)} TON · сделок 24 ч / 7 дн. — ${v.day} / ${v.week}`,
     ...(v.market==='all4'?[`Лот до ~${fixed(v.itemPrice)} TON · комиссия и доставка входят в лимит`]:[]),
     `Покупка до ${fixed(r.ceiling)} → продажа ~${fixed(v.exit)} TON · спрос по цели ${v.demand} за неделю`,
     `После расчётных расходов +${fixed(v.net)} TON (${(100*v.roi).toFixed(1)}%) · цель от ${Math.round(100*v.requiredReturn)}%`,
     `Gift Satellite · ${r.market.rows.map(m=>m.market+' '+fixed(m.floor)).join(', ')}`].join('\n');
   }
   if(r.value)return `${label}. ${r.collection} / ${r.model} / Black · до ${fixed(r.ceiling)} TON\n${valueDetail(r.value)}\nПредложения по данным Gift Satellite — ${r.market.rows.map(m=>m.market+' '+(m.error?'недоступно':fixed(m.floor))).join(', ')}.`;
   const floors=r.market.rows.map(m=>m.floor).filter(f=>Number.isFinite(f)&&f>0);
   const exit=Math.min(r.history.day.q1,r.history.week.q1,...floors);
   const replay=r.opportunities?.scenarios?.length?`\nСравнение ставок (TON → ${r.opportunities.repeated===undefined?'сделки':'разные подарки'} за 24 ч/7 д): ${r.opportunities.scenarios.map(s=>`${fixed(s.price)} → ${s.day}/${s.week}`).join(', ')}.${r.opportunities.suspicious?` Отдельно аномально дешёвых: ${r.opportunities.suspicious}.`:''}${r.opportunities.repeated?` Повторных продаж исключено ${r.opportunities.repeated}.`:''}`:'';
   const e=r.evidence;
   const routes=e?`\n${evidenceLabel(e.tier)}. В пределах ставки: ${e.atCap} разных подарков. Из них с сопоставимыми продажами на той же площадке: ${e.week} за ${e.days} дн. в недельной выборке.${
    e.routes.length?' Оценка перепродажи: '+e.routes.map(route=>`${route.venue} ${fixed(route.exit)} TON, запас ${fixed(route.net)} TON, ${route.sales} сопоставимых продаж`).join(' / ')+'.':''}${
    e.declining?' Цены за сутки снизились относительно недели.':''}${
    e.nextPrice&&!e.week?` Ближайшая сопоставимая продажа выше ставки: ${fixed(e.nextPrice)} TON.`:''}`:'';
   return `${page*7+i+1}. ${r.collection} / ${r.model} / ${r.backdrop}: лимит ${fixed(r.ceiling)} TON.\nПродажи 24ч/7д: ${r.history.day.count}/${r.history.week.count}; Q1 ${fixed(r.history.day.q1)}/${fixed(r.history.week.q1)}; медиана ${fixed(r.history.day.median)}/${fixed(r.history.week.median)}.\nСделки 7д: ${Object.entries(r.history.week.markets||{}).map(([m,n])=>m+' '+n).join('; ')}.\nФлоры: ${r.market.rows.map(m=>m.market+' '+fixed(m.floor)).join('; ')}.\nРасчётный выход ${fixed(exit)}, остаток после 3% покупки и 2% продажи ${fixed(exit*.98-r.ceiling*1.03)} TON до переводов. Проверено ${new Date(r.checkedAt).toISOString()}.${routes}${replay}`;
  }), 'Только анализ. Цена выхода и срок продажи не гарантированы. Слоты не менялись.'].join('\n');
}


