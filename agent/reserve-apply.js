// Only a privately confirmed proposal or a scheduled owner policy can create these jobs. Their input
// is the canonical stored plan, never the payload received from the queue.
import {createHash} from 'node:crypto';
import {readSatellite} from './satellite.js';
import {applyPortfolioSlot} from './portfolio.js';
import {venueLabel,supportsBidVenue} from './value-policy.js';
import {isPartialFree,samePartialSlot,overlapsPartial} from './partial-plan.js';
import {approvalDeadline} from './research-confirmation.js';
import {matchesPlan} from './apply-status.js';

const offsets=[5,20,60].map(minutes=>minutes*60000);
const weak=reason=>['NO_VERIFIED_VENUE','INSUFFICIENT_EXACT_SALES','NO_REPEATED_FOLLOW_THROUGH'].includes(reason);
export const missingRead=reason=>['TEMPORARY_MARKET_UNAVAILABLE','EXACT_MARKET_UNAVAILABLE',
 'EXACT_MARKET_EMPTY','EXACT_SALES_UNAVAILABLE'].includes(reason);
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function reservePolicy(run,mapping,token){
 const pool=run.automatic&&run.marketBased&&run.poolVersion===1;
 const terms={version:1,run:run.id,confirmation:token,expiresAt:approvalDeadline(run),
  ...(run.maxPerCollection===3?{independentModels:true}:{}),
  ...(run.automatic?{automatic:true}:{}),
  ...(run.allMarkets?{allMarkets:true}:{}),
  ...(pool?{poolVersion:1,publicReserves:mapping.reserves.length}:{}),
  inventory:run.slots.map(s=>s._id).sort(),candidates:pool?[...mapping.reserves,...(mapping.alternates??[])]:mapping.reserves};
 return {terms,hash:digest(terms),used:[],pending:[],serial:0};
}
function permitted(plan,now){
 const p=plan?.reservePolicy,t=p?.terms;
 const authorized=t?.automatic?plan?.automatic&&plan.authority==='weekly-v1'&&t.confirmation===plan.authority:
  !plan?.automatic&&!!plan?.approvalToken&&t?.confirmation===plan.approvalToken;
 return !!t&&t.version===1&&plan.partial===true&&t.run===plan.id&&authorized&&
  t.expiresAt>now&&p.hash===digest(t)&&!p.hold&&!p.cancelled&&Array.isArray(t.candidates)&&
  !!t.allMarkets===!!plan.allMarkets&&t.candidates.every(r=>!!t.allMarkets===(r.venue==='all4'))&&
  (t.poolVersion===1?plan.poolVersion===1&&plan.marketBased===true&&t.automatic&&
   Number.isSafeInteger(t.publicReserves)&&t.publicReserves>=0&&t.publicReserves<=10&&
   t.candidates.every(r=>r.weekly&&r.automatic&&r.proofKind==='liquid'&&r.backdrop==='Black'&&!r.paperOnly):
   !plan.marketBased&&t.candidates.length<=10);
}
const replaceable=(p,reason)=>weak(reason)||p.terms.poolVersion===1&&reason==='BALANCE_INSUFFICIENT_FOR_SINGLE_PURCHASE';
export function sameInventory(plan,slots){
 const ids=plan.reservePolicy.terms.inventory;
 return Array.isArray(slots)&&slots.length===ids.length&&new Set(slots.map(s=>s._id)).size===ids.length&&
  slots.every(s=>ids.includes(s._id));
}

// A skipped flag by itself is never authority to re-arm a slot. We require
// either a pre-write skip or the exact snapshot of a verified daily disable.
export function deferOrder(plan,row,reason,now,disabledSnapshot){
 if(!permitted(plan,now)||!row.partial||row.backdrop!=='Black'||!row.subscriptionId)return false;
 const p=plan.reservePolicy;
 const retry=missingRead(reason);
 const daily=disabledSnapshot!==undefined;
 if(daily){
  if(plan.status!=='completed'||reason!=='INSUFFICIENT_EXACT_SALES'||!row.partialPrice||
     disabledSnapshot?._id!==row.subscriptionId||disabledSnapshot.collectionName!==row.collection||
     JSON.stringify(disabledSnapshot.modelNames)!==JSON.stringify([row.model])||
     JSON.stringify(disabledSnapshot.backdropNames)!=='["Black"]')return false;
 }else if(plan.status!=='applying'||row.preserveExisting||plan.inFlight!=null||
   !plan.additions.includes(row.subscriptionId)||(!retry&&!replaceable(p,reason)))return false;
 const original=daily?disabledSnapshot:row.replaces;
 if(!original||original._id!==row.subscriptionId||!isPartialFree(original)||
    p.pending.some(j=>j.id===row.subscriptionId)||(!retry&&!p.terms.candidates.length))return false;
 p.pending.push({id:row.subscriptionId,slot:row.slot,original,reason,source:daily?'daily':'unwritten',
  first:now,due:now+(retry?offsets[0]:0),candidate:retry?-1:0,tries:retry?1:0,revision:++p.serial});
 return true;
}

const nextJob=p=>p.pending.slice().sort((a,b)=>a.due-b.due||a.slot-b.slot)[0];
export async function scheduleReserve(plan,enqueue,now=Date.now()){
 if(plan?.status!=='completed'||!permitted(plan,now))return;
 const job=nextJob(plan.reservePolicy);
 if(!job||job.due>=plan.reservePolicy.terms.expiresAt)return;
 await enqueue('catalog-scan',{kind:'reserve-check',run:plan.id,revision:job.revision},
  {delaySeconds:Math.max(0,Math.ceil((job.due-now)/1000)),retentionSeconds:86400,
   idempotencyKey:`reserve:${plan.id}:${job.revision}`});
}

function choose(plan,job,row,slots){
 const p=plan.reservePolicy;
 if(job.candidate<0){
  if(job.source!=='unwritten'||row.preserveExisting||!samePartialSlot(row.replaces,job.original))return null;
  const {partialSkipped, ...candidate}=row;
  return candidate;
 }
 for(let i=job.candidate;i<p.terms.candidates.length;i++){
  const candidate=p.terms.candidates[i];
  if(p.used.includes(i)||p.exhausted?.includes(i)||candidate.backdrop!=='Black'||!supportsBidVenue(candidate.venue))continue;
  if(slots.filter(s=>s.collectionName===candidate.collection&&s.portalsAutobuy===true).length>=3)continue;
  if(slots.some(s=>s.portalsAutobuy===true&&overlapsPartial(s,candidate)))continue;
  job.candidate=i;
  return {...candidate,slot:row.slot,subscriptionId:row.subscriptionId,original:job.original.collectionName,
   ceiling:p.terms.independentModels&&(candidate.collection!==row.collection||candidate.model!==row.model)
     ?candidate.ceiling:Math.min(candidate.ceiling,row.ceiling),replaces:job.original,reserveRank:i+1};
 }
}

export async function processReserve(message,{store,key,send,enqueue,apply=applyPortfolioSlot,reader=readSatellite,clock=Date.now}){
 const lease=await store.acquireBidLease();
 if(!lease)throw Error('BID_UPDATE_IN_PROGRESS');
 let plan,notice;
 try{
  plan=await store.getActiveResearchPlan();
  if(plan?.id!==message.run||plan.status!=='completed'||!permitted(plan,clock())||await store.isPaused())return;
  if(plan.automatic&&!await store.isAutopilotEnabled())return;
  const p=plan.reservePolicy,job=nextJob(p);
  if(!job)return;
  if(p.pendingWrite){
   p.hold=p.pendingWrite;
   await store.saveActiveResearchPlan(plan);
   await send(`Нужна сверка записи №${p.hold.slot}. Повторная запись заблокирована. /applystatus`);return;
  }
  if(job.revision!==message.revision||job.due>clock()+1000){
   await scheduleReserve(plan,enqueue,clock());return;
  }
  const row=plan.rows.find(r=>r.subscriptionId===job.id&&r.slot===job.slot);
  const finish=text=>{p.pending=p.pending.filter(j=>j!==job);notice=text;};
  const later=()=>{job.revision=++p.serial;};
  const advance=()=>{
   job.candidate++;job.tries=0;job.first=clock();job.due=job.first;later();
   if(job.candidate>=p.terms.candidates.length)finish(`Слот №${job.slot} остаётся свободным. Нет подходящей одобренной замены.`);
  };
  const defer=()=>{
   if(job.tries>=offsets.length){advance();return;}
   job.due=job.first+offsets[job.tries++];later();
   if(job.due>=p.terms.expiresAt)finish(`Для слота №${job.slot} нужен свежий план.`);
  };
  const read=async()=>{const r=await reader('/user/subscriptions',{},key,'token');if(!r?.ok||!Array.isArray(r.data))throw Error('ACCOUNT_READ_FAILED');return r.data;};
  const slots=await read(),live=slots.find(s=>s._id===job.id);
  if(!row?.partialSkipped||!sameInventory(plan,slots)||!isPartialFree(live)||!samePartialSlot(live,job.original)){
   finish(`Слот №${job.slot} или набор слотов изменился. Замена отменена.`);
  }else{
   const candidate=choose(plan,job,row,slots);
   if(!candidate)finish(`Слот №${job.slot} остаётся свободным. Подходящий запас исчерпан.`);
   else if(((store.allMarkets||plan.allMarkets)&&candidate.venue!=='all4')||(!plan.allMarkets&&candidate.venue==='all4'))
    finish(`Слот №${job.slot} ждёт расчёта по всем рынкам.`);
   else if(plan.automatic&&(!candidate.automatic||!candidate.weekly))finish('Не удалось проверить правила замены. /applystatus');
   else{
    const beforeWrite=async({price,slots:current}={})=>{
     if(!permitted(plan,clock())||!sameInventory(plan,current)||!Number.isFinite(price)||price<=0||
        price>candidate.ceiling||!samePartialSlot(current.find(s=>s._id===job.id),job.original))throw Error('SLOT_CHANGED');
     if(await store.isPaused()||plan.automatic&&!await store.isAutopilotEnabled())throw Error('AUTOMATION_PAUSED');
     // Publish the exact assignment before the only permitted PUT.
     p.pendingWrite={slot:job.slot,revision:job.revision,price};
     Object.assign(candidate,{partialPrice:price,partialSkipped:true});
     plan.rows[plan.rows.indexOf(row)]=candidate;
     await store.saveActiveResearchPlan(plan);
     if(await store.isPaused()||!permitted(plan,clock())||plan.automatic&&!await store.isAutopilotEnabled())throw Error('AUTOMATION_PAUSED');
    };
    try{
     const result=await apply(job.slot,key,{portfolio:[candidate],allowManualActivation:true,allowApprovedReplacement:true,beforeWrite});
     if(p.pendingWrite){
      if(!result.changed||result.disabled||result.price!==p.pendingWrite.price)throw Error('PORTFOLIO_WRITE_NOT_VERIFIED');
      const after=await read();
      if(!sameInventory(plan,after)||!matchesPlan(after.find(s=>s._id===job.id),candidate))throw Error('PORTFOLIO_WRITE_NOT_VERIFIED');
      if(job.candidate>=0)p.used.push(job.candidate);
      if(result.fallbackSnapshot)candidate.fallbackSnapshot=result.fallbackSnapshot;
      delete candidate.partialSkipped;
      if(result.expectedExit)candidate.expectedExit=result.expectedExit;
      delete p.pendingWrite;
      const index=plan.results.findIndex(r=>r.slot===job.slot);
      if(index>=0)plan.results[index]={...result,reserveRank:candidate.reserveRank};
      finish(`Слот №${job.slot} · ${candidate.collection} / ${candidate.model} / Black · ${venueLabel(candidate.venue)} · ${result.price.toFixed(2)} TON × 1. ${job.candidate>=0?'Запасной вариант №'+(job.candidate+1):'Повторная проверка'}. Запись подтверждена через API.`);
     }else if(replaceable(p,result.reason)){
      if(p.terms.poolVersion===1&&job.candidate>=0)(p.exhausted??=[]).push(job.candidate);
      advance();
     }
     else finish(`Слот №${job.slot} не изменён. Проверьте /applystatus.`);
    }catch(error){
     if(p.pendingWrite){
      p.hold=p.pendingWrite;
      finish(`Требуется сверка №${job.slot}. Повторная запись заблокирована. /applystatus`);
     }else if(missingRead(error.message))defer();
     else if(error.message==='AUTOMATION_PAUSED')return;
     else finish(`Замена №${job.slot} остановлена до записи. Проверьте /applystatus.`);
    }
   }
  }
  if(notice&&!p.hold){
   (p.summary??=[]).push({slot:job.slot,applied:!plan.rows.find(r=>r.subscriptionId===job.id)?.partialSkipped});
  }
  await store.saveActiveResearchPlan(plan);
  if(!await store.isPaused()){
   await scheduleReserve(plan,enqueue,clock());
   if(notice&&p.hold)await send(notice);
   else if(!p.pending.length&&p.summary?.length){
    const success=p.summary.filter(i=>i.applied);
    const rows=success.map(i=>plan.rows.find(r=>r.slot===i.slot)).filter(Boolean);
    const missed=p.summary.filter(i=>!i.applied);
    await send([`Замены Black · подтверждено ${success.length}/${p.summary.length}`,
     ...rows.slice(0,6).map(r=>`№${r.slot} ${r.collection} / ${r.model} · ${r.partialPrice.toFixed(2)}${r.expectedExit?' → ~'+r.expectedExit.toFixed(2):''} TON`),
     missed.length?'Без замены · №'+missed.map(i=>i.slot).join(', '):null,
     'Сверка слотов · /applystatus'].filter(Boolean).join('\n'));
    delete p.summary;
    await store.saveActiveResearchPlan(plan);
   }
  }
 }finally{await store.releaseBidLease(lease);}
}
