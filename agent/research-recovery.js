// Owner-initiated reconciliation of a partial application. An uncertain PUT
// is never repeated. Only a verified checkpoint may advance the queue.
import {isDeepStrictEqual} from 'node:util';
import {readSatellite} from './satellite.js';
import {matchesVenue,venueFlags} from './value-policy.js';
import {sameGift} from './apply-status.js';
import {isPartialResearch,partialPlan,samePartialSlot,unfilteredPartial} from './partial-plan.js';
import {freshResearch,researchToken,sameResearchSlots,summarizePartial} from './research-confirmation.js';

const paused='Автонастройка на паузе. Продолжение не запущено.';
const invalid='Состав или условия остановленного плана отличаются от подтверждённых. Продолжение заблокировано.';
const stale='Срок действия анализа истёк. Нужен свежий анализ и ваше подтверждение.';
const unavailable='Не удалось дважды проверить данные Gift Satellite. Повторной записи не было.';
const same=(a,b)=>isDeepStrictEqual(JSON.parse(JSON.stringify(a)),JSON.parse(JSON.stringify(b)));
const positive=n=>Number.isFinite(n)&&n>0;
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

// Reconstruct from the original inventory, never from partially applied
// live slots. Completed rows may differ only by their recorded result.
function checkpoint(plan,run,now){
 const expected=partialPlan(run,run.slots,plan,now);
 if(!same(summarizePartial(expected),run.partialPreview)||
    !same(expected.additions.map(r=>r.subscriptionId),plan.additions)||
    plan.retained!==expected.retained.length||plan.results.length!==plan.index)return;
 const applied=new Map();
 for(let i=0;i<plan.index;i++){
  const row=expected.additions[i],result=plan.results[i];
  if(result?.slot!==row.slot||result.disabled)return;
  if(result.changed===true){
   if(!positive(result.price)||result.price>row.ceiling)return;
   row.partialPrice=result.price;
   applied.set(row.subscriptionId,row);
  }else if(result.changed===false)row.partialSkipped=true;
  else return;
 }
 if(!same(expected.rows,plan.rows))return;
 const row=expected.additions[plan.index];
 if(row?.slot!==plan.failedSlot||!positive(row.ceiling))return;
 // Legacy checkpoints only retained the authorized ceiling. Do not infer
 // what was written from a lower current price, even within that ceiling.
 const price=plan.inFlightPrice===undefined&&plan.approvalToken===undefined?row.ceiling:plan.inFlightPrice;
 if(!positive(price)||price>row.ceiling)return;
 applied.set(row.subscriptionId,{...row,partialPrice:price});
 return {row,price,applied};
}

function checkInventory(run,slots,applied){
 if(!sameResearchSlots(run,slots))return 'Изменился состав слотов. Продолжение заблокировано.';
 const byId=new Map(slots.map(s=>[s._id,s]));
 for(const [index,original] of run.slots.entries()){
  const s=byId.get(original._id),row=applied.get(original._id);
  const mismatch=detail=>`Слот №${index+1} — ${detail}. Повторная запись заблокирована.`;
  if(!row){
   if(!samePartialSlot(s,original))return mismatch('настройки изменились после подтверждения');
   continue;
  }
  if(!sameGift(s,row))return mismatch('не совпадают коллекция, модель или фон');
  if(s.portalsAutobuy!==true||s.portalsAutobuyQuantity!==1||!unfilteredPartial(s))
   return mismatch('не совпадают активность, количество или фильтры');
  if(!matchesVenue(s,row.venue))return mismatch('набор площадок отличается от подтверждённого');
  if(Number(s.portalsAutobuyMaxPrice)!==row.partialPrice)return mismatch('цена отличается от ожидаемой');
 }
}

export async function resumeVerifiedPlan({store,key,enqueue,accountReader=readSatellite,
 confirmation,dryRun=false,now=Date.now(),pause=wait,checkpointGuard}){
 const lease=await store.acquireCatalogLease();
 if(!lease)return 'Сейчас идёт другая проверка. Повторите сверку позже.';
 let bidLease;
 try{
  bidLease=await store.acquireBidLease();
  if(!bidLease)return 'Сейчас обновляются ставки. Повторите сверку позже.';
  if(await store.isPaused())return paused;
  const [plan,run]=await Promise.all([store.getActiveResearchPlan(),store.getResearchRun()]);
  if(checkpointGuard&&!checkpointGuard(run,plan))return invalid;
  if(plan?.status!=='blocked'||plan.partial!==true||plan.failureStage!=='write'||
     plan.failureCode!=='PORTFOLIO_WRITE_NOT_VERIFIED'||!Number.isSafeInteger(plan.index)||
     plan.index<0||plan.index!==plan.inFlight||!(plan.index<plan.additions?.length))
   return 'Нет остановленной записи частичного плана, которую можно безопасно сверить. Проверьте /applystatus.';
  if(!plan.id||plan.id!==run?.id||!isPartialResearch(run)||!run.partialPreview?.additions?.length)return invalid;
  if(!freshResearch(run,now))return stale;
  let token,verified;
  try{
   token=researchToken(run);
   if((!dryRun||confirmation!==undefined)&&confirmation!==token||
      plan.approvalToken!==undefined&&plan.approvalToken!==token)return invalid;
   verified=checkpoint(plan,run,now);
  }catch{return invalid;}
  if(!verified)return invalid;
  const {row,price,applied}=verified;
  let first;
  for(let i=0;i<2;i++){
   if(i)await pause(600);
   if(await store.isPaused())return paused;
   try{
    const [subs,profile]=await Promise.all([accountReader('/user/subscriptions',{},key,'token'),
      i?accountReader('/user/me',{},key,'token'):null]);
    if(!subs?.ok||!Array.isArray(subs.data))return unavailable;
    const error=checkInventory(run,subs.data,applied);
    if(error)return error;
    if(!i){first=new Map(subs.data.map(s=>[s._id,s]));continue;}
    if(subs.data.some(s=>!samePartialSlot(s,first.get(s._id))))return 'Слоты изменились между проверками. Продолжение заблокировано.';
    if(!profile?.ok||!Number.isFinite(Number(profile.data?.tonBalance))||profile.data?.tonBalance==null)return unavailable;
    if(profile.data.isAutobuyEnabled!==true)return 'Глобальная автопокупка выключена. Продолжение заблокировано.';
    if(Number(profile.data.tonBalance)<=0)return 'Нет доступного баланса для продолжения.';
   }catch{return unavailable;}
  }
  const remaining=plan.additions.length-plan.index-1;
  const confirmed=`Слот №${row.slot} подтверждён двумя чтениями API.`;
  if(await store.isPaused())return paused;
  if(dryRun)return `${confirmed} Осталось проверить ${remaining} ставок. Действующие ставки не менялись.`;
  if(remaining&&typeof enqueue!=='function')return 'Очередь недоступна. План не менялся.';
  // Compare under both leases one last time, including owner-lowered caps.
  const [current,latest]=await Promise.all([store.getActiveResearchPlan(),store.getResearchRun()]);
  if(!current||!same(current,plan)||!latest||latest.id!==run.id||
     !isPartialResearch(latest)||researchToken(latest)!==token)return invalid;
  if(!freshResearch(latest,now))return stale;
  if(checkpointGuard&&!checkpointGuard(latest,current))return invalid;
  const next=structuredClone(plan);
  const saved=next.rows.find(r=>r.subscriptionId===row.subscriptionId);
  saved.partialPrice=price;
  saved.partialFlags=venueFlags(row.venue);
  next.results.push({slot:row.slot,collection:row.collection,model:row.model,backdrop:row.backdrop,
   changed:true,price,reconciled:true});
  next.index++;
  next.status=remaining?'applying':'completed';
  next.approvalToken=token;
  for(const name of ['failureCode','failureStage','failedSlot','readRetry','inFlight','inFlightPrice'])delete next[name];
  if(await store.isPaused())return paused;
  await store.saveActiveResearchPlan(next);
  if(!remaining)return `${confirmed} План завершён. Повторной записи не было. Проверьте /applystatus.`;
  await store.releaseCatalogLease(lease);
  await enqueue('catalog-scan',{kind:'research-apply',run:next.id,index:next.index},
   {idempotencyKey:'apply:'+next.id+':'+next.index,retentionSeconds:604800});
  return `${confirmed} Повторной записи не было. Продолжаю проверку оставшихся ставок (${remaining}) из подтверждённого плана.`;
 }finally{
  if(bidLease)await store.releaseBidLease(bidLease).catch(()=>{});
  await store.releaseCatalogLease(lease);
 }
}
