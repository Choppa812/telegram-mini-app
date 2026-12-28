import { readSatellite } from './satellite.js';
import { applyPortfolioSlot, isMissingMarketData } from './portfolio.js';
import { blockedNotice, failureCode, matchesPlan, sameGift as fits } from './apply-status.js';
import {researchToken,confirmationText,sameResearchSlots,slotTarget,checkedPartial,partialError,summarizePartial} from './research-confirmation.js';
import {isPartialResearch} from './partial-plan.js';
import { VALUE_VERSION, supportsVenue,venueFlags } from './value-policy.js';
import {hasReserveScope} from './research-confirmation.js';
import {deferOrder,missingRead,reservePolicy,sameInventory,scheduleReserve} from './reserve-apply.js';
export {resumeVerifiedPlan} from './research-recovery.js';
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export function assignResearchSlots(selected,slots){
 if(!selected.length||slots.length!==selected.length||
  new Set(slots.map(s=>s._id)).size!==slots.length)throw Error('FULL_PLAN_REQUIRED');
 if(selected.some(r=>r.backdrop!=='Black'))throw Error('BLACK_ONLY_PLAN_REQUIRED');
 if(selected.some(r=>r.value?.paperOnly||r.paperOnly))throw Error('PAPER_ONLY');
 if(selected.some(r=>r.value?.mode==='limit'))throw Error('PARTIAL_RESEARCH_REQUIRED');
 if(selected.some(r=>r.value&&(!supportsVenue(r.value.market)||!Number.isFinite(r.ceiling)||r.ceiling<=0||r.ceiling>r.value.price)))throw Error('INVALID_VALUE_TARGET');
 if(selected.filter(r=>r.collection==='Chill Flame').length>3)throw Error('COLLECTION_LIMIT');
 const used=new Set(),assigned=[];
 // Match exact active settings first and keep the mapping independent of
 // the order in which Gift Satellite returns the inventory.
 const priority=s=>same(s.backdropNames,['Black'])?(s.portalsAutobuy===true?2:1):0;
 const byId=(a,b)=>String(a._id).localeCompare(String(b._id));
 const ordered=[...slots].sort((a,b)=>priority(a)-priority(b)||byId(a,b));
 for(const row of selected){
  const exact=ordered.find(s=>s.portalsAutobuy===true&&!used.has(s._id)&&fits(s,row))
   ||ordered.find(s=>!used.has(s._id)&&fits(s,row));
  if(exact){
   used.add(exact._id);assigned.push({row,slot:exact});
  }else assigned.push({row});
 }
 const free=ordered.filter(s=>!used.has(s._id));
 return assigned.map(({row,slot})=>{
  slot=slot||free.shift();
  const replaces=Object.fromEntries(['collectionName','modelNames','backdropNames','portalsAutobuy','portalsAutobuyQuantity','portalsAutobuyMaxPrice','autobuyTg','autobuyPortals','autobuyMrkt','autobuyTonnel'].filter(k=>slot[k]!==undefined).map(k=>[k,slot[k]]));
  return {slot:slots.indexOf(slot)+1,subscriptionId:slot._id,original:slot.collectionName,
   collection:row.collection,model:row.model,backdrop:row.backdrop,ceiling:row.ceiling,minDay:2,minWeek:8,pricing:'competitive',
   ...(row.value?{pricing:'value',venue:row.value.market,allowWatch:row.value.watch===true}:{}),
   manualActivation:true,preserveExisting:row.retained===true,replaces};
 }).sort((a,b)=>a.slot-b.slot);
}
export async function startResearchApply({store,key,enqueue,confirmation,accountReader=readSatellite,now=Date.now()}){
 const lease=await store.acquireCatalogLease();if(!lease)throw Error('BUSY');
 let bidLease;
 try{
  bidLease=await store.acquireBidLease?.();
  if(store.acquireBidLease&&!bidLease)throw Error('BID_UPDATE_IN_PROGRESS');
  if(await store.isPaused())return 'Автонастройка на паузе. Слоты не менялись.';
  const existing=await store.getActiveResearchPlan();
  const research=await store.getResearchRun();
  if(research?.automatic&&confirmation)return 'Это автоматический подбор. Проверить результат · /applystatus';
  if(confirmation){
   if(store.allMarkets&&!research?.allMarkets)return 'Нужен новый расчёт для всех площадок. Ставки не менялись.';
   if(!/^[a-f0-9]{16}$/.test(confirmation)||!research||confirmation!==researchToken(research))return 'Этот план уже заменён новым. /researchstatus — актуальная подборка. Слоты не менялись.';
  }
  if(existing?.status==='blocked' && existing.id===research?.id) {
   return blockedNotice(existing);
  }
  if(!confirmation&&existing?.status!=='applying')return confirmationText(research,now);
  if(existing?.status==='applying'){
   if(confirmation&&existing.id!==research.id)return 'Сначала дождитесь завершения уже подтверждённого плана. /status — состояние.';
   await store.releaseCatalogLease(lease);
   await enqueue('catalog-scan',{kind:'research-apply',run:existing.id,index:existing.index},{idempotencyKey:'apply:'+existing.id+':resume:'+existing.index+':'+Math.floor(Date.now()/60000),retentionSeconds:604800});
   return 'Применение подтверждённого плана уже выполняется.';
  }
  // The approved composition and ceilings remain fixed. Fresh complete sales,
  // offers and account balance are required by applyPortfolioSlot before EVERY
  // write, including when the owner activates a morning plan in the evening.
  const partial=isPartialResearch(research);
  if(!partial&&(research?.limitSearch||research?.selected?.some(r=>r.value?.mode==='limit')))throw Error('FRESH_FULL_RESEARCH_REQUIRED');
  if(!partial&&(research?.scope!=='Black'||research?.collectionCaps?.['Chill Flame']!==3||research?.status!=='completed'||research.selected?.length!==slotTarget(research)))throw Error('FRESH_FULL_RESEARCH_REQUIRED');
  if(partial&&!research.partialPreview?.additions?.length&&!hasReserveScope(research))return confirmationText(research,now);
  if(research.valuationVersion===VALUE_VERSION&&research.selected.some(row=>!row.value||!Number.isFinite(row.checkedAt)||now<row.checkedAt||now-row.checkedAt>86400000))
    return 'Данные подбора устарели. Запустите новый анализ. Слоты не менялись.';
  if(existing?.id===research.id)return 'Этот портфель уже применён. Проверьте /positions.';
  if(!Number.isFinite(research.finishedAt)||now-research.finishedAt>86400000||research.finishedAt>now)return 'Подбор устарел. Дождитесь нового ежедневного анализа. Слоты не менялись.';
  const response=await accountReader('/user/subscriptions',{},key,'token');
  if(!response.ok||!Array.isArray(response.data))throw Error('ACCOUNT_READ_FAILED');
  if(!sameResearchSlots(research,response.data))return 'Состав слотов изменился после анализа. Нажмите «Запустить анализ», чтобы собрать план на все текущие слоты.';
  if(existing?.status==='blocked'){
   const interrupted=existing.rows?.find(row=>row.slot===existing.failedSlot);
   const actual=response.data.find(slot=>slot._id===interrupted?.subscriptionId);
   if(!interrupted?.subscriptionId || !actual || typeof actual.portalsAutobuy!=='boolean') {
    return 'Не удалось прочитать фактическое состояние остановленного слота. Новый план не опубликован.';
   }
  }
  if(research.preserveExisting&&research.selected.filter(r=>r.retained).some(r=>!response.data.some(s=>fits(s,r)&&s.portalsAutobuy===true&&s.portalsAutobuyQuantity===1&&Math.abs(Number(s.portalsAutobuyMaxPrice)-r.ceiling)<.001)))throw Error('PRESERVED_SLOT_CHANGED');
  let plan;
  if(partial){
   try{
    const mapping=checkedPartial(research,response.data,existing,now);
    if((!mapping.additions.length&&!hasReserveScope(research))||!same(summarizePartial(mapping),research.partialPreview))throw Error('PARTIAL_SLOTS_CHANGED');
    // Publish previous rules and the authorized additions together. Only
    // additions are queued. Retained orders never enter the write loop.
    plan={id:research.id,status:'applying',partial:true,index:0,approvalToken:confirmation,rows:mapping.rows,
      ...(research.allMarkets?{allMarkets:true}:{}),
      additions:mapping.additions.map(r=>r.subscriptionId),retained:mapping.retained.length,results:[]};
    if(research.reserveTarget===10){
     plan.reservePolicy=reservePolicy(research,mapping,confirmation);
     if(!plan.additions.length)plan.status='completed';
    }
   }catch(error){return partialError(error);}
  }else plan={id:research.id,status:'applying',index:0,rows:assignResearchSlots(research.selected,response.data),results:[]};
  if(await store.isPaused())throw Error('AUTOMATION_PAUSED');
  // Publish the canonical plan before the first financial write. Daily uses it
  // instead of the legacy environment plan, so it cannot restore old models.
  await store.saveActiveResearchPlan(plan);
  if(plan.status==='completed')return `Подтверждены только запасные варианты — ${plan.reservePolicy.terms.candidates.length}. Действующие ставки сохранены.`;
  await store.releaseCatalogLease(lease);
  await enqueue('catalog-scan',{kind:'research-apply',run:plan.id,index:0},{idempotencyKey:'apply:'+plan.id+':0',retentionSeconds:604800});
  if(partial)return `Частичный план подтверждён. Новых ставок к проверке — ${plan.additions.length}. Действующие ставки не меняю. Перед каждой записью сверю рынок, баланс и паузу.`;
  return `Запущено применение ${plan.rows.length} слотов. Перед каждой записью заново проверяются рынок, баланс и пауза; результат читается из API.`;
 }finally{
  if(bidLease)await store.releaseBidLease(bidLease).catch(()=>{});
  await store.releaseCatalogLease(lease);
 }
}
export async function processResearchApply(message,{store,key,send,enqueue,apply=applyPortfolioSlot,accountReader=readSatellite,clock=Date.now}){
 let lease=await store.acquireCatalogLease();
 // The last research step can still be persisting its Telegram notice.
 // Retry only acquisition of the lock. Never retry a subscription PUT.
 if(!lease&&store.allMarkets){
  for(const ms of [300,700,1400]){
   await new Promise(resolve=>setTimeout(resolve,ms));
   lease=await store.acquireCatalogLease();
   if(lease)break;
  }
 }
 if(!lease)throw Error('BUSY');
 try{
  const plan=await store.getActiveResearchPlan();if(!plan||plan.id!==message.run)return;
  if(await store.isPaused())return;
  if(plan.status==='completed')return scheduleReserve(plan,enqueue,clock());
  if(plan.status!=='applying')return;
  const stopped=async()=>await store.isPaused()||plan.automatic&&
   (plan.authority!=='weekly-v1'||!await store.isAutopilotEnabled());
  if(await stopped())return;
  if(plan.index===message.index){
   const row=plan.partial?plan.rows.find(r=>r.subscriptionId===plan.additions[plan.index]):plan.rows[plan.index];
   if(!row||plan.partial&&(!row.partial||row.preserveExisting||row.partialSkipped))throw Error('INVALID_APPLICATION_TARGET');
   if(((plan.allMarkets||store.allMarkets)&&row.venue!=='all4')||(row.venue==='all4'&&!plan.allMarkets))
    throw Error('INVALID_APPLICATION_TARGET');
   if(plan.automatic&&(!row.automatic||!row.weekly||row.backdrop!=='Black'||!plan.reservePolicy?.terms?.automatic))throw Error('INVALID_APPLICATION_TARGET');
   if(plan.marketBased&&(!plan.automatic||plan.poolVersion!==1||row.proofKind!=='liquid'||row.refreshMarketCap))
    throw Error('INVALID_APPLICATION_TARGET');
   const target=plan.partial?plan.additions.length:plan.rows.length;
   const block=async(code,stage)=>{
    plan.failureCode=code;plan.failureStage=stage;
    plan.status='blocked';plan.failedSlot=row.slot;await store.saveActiveResearchPlan(plan);
    await send(`${blockedNotice(plan)} Проверено ранее ${plan.results.length} из ${target}.`);
   };
   if(plan.inFlight===plan.index){await block('INTERRUPTED','write');return;}
   // Only the pre-write hook can cross the boundary from reads to a PUT.
   // Persist first, then recheck pause. A lost response must never re-arm a bid.
   const beforeWrite=async({price,slots}={})=>{
    if(await stopped())throw Error('AUTOMATION_PAUSED');
    if(plan.automatic&&(!Number.isFinite(price)||!sameInventory(plan,slots)||
      slots.filter(s=>s.portalsAutobuy&&s.collectionName===row.collection).length>=3))throw Error('SLOT_CHANGED');
    if(plan.reservePolicy&&(clock()>=plan.reservePolicy.terms.expiresAt||slots&&!sameInventory(plan,slots)))throw Error('SLOT_CHANGED');
    if(plan.partial&&price!==undefined){
     if(!Number.isFinite(price)||price<=0||price>row.ceiling)throw Error('INVALID_PRICE');
     plan.inFlightPrice=price;
    }
    plan.inFlight=plan.index;await store.saveActiveResearchPlan(plan);
    if(await stopped())throw Error('AUTOMATION_PAUSED');
   };
   let result;
   try{result=row.preserveExisting?{slot:row.slot,changed:false,reason:'PRESERVED_EXISTING',price:row.ceiling}:await apply(row.slot,key,{portfolio:plan.rows,allowManualActivation:true,allowApprovedReplacement:true,beforeWrite});}
   catch(error){
    if(error?.message==='AUTOMATION_PAUSED'){delete plan.inFlight;delete plan.inFlightPrice;await store.saveActiveResearchPlan(plan);return;}
    const code=failureCode(error);
    const uncertain=plan.inFlight===plan.index||['PORTFOLIO_WRITE_NOT_VERIFIED','DISABLE_NOT_VERIFIED'].includes(code);
    if(plan.reservePolicy&&!uncertain&&missingRead(error.message)){
     result={slot:row.slot,changed:false,reason:error.message};
    }else if(!uncertain&&isMissingMarketData(error)&&plan.readRetry!==plan.index){
     plan.readRetry=plan.index;
     await store.saveActiveResearchPlan(plan);
     await store.releaseCatalogLease(lease);
     await enqueue('catalog-scan',{kind:'research-apply',run:plan.id,index:plan.index},
      {idempotencyKey:'apply:'+plan.id+':read-retry:'+plan.index,retentionSeconds:604800});
     return;
    }else{await block(code,uncertain?'write':'read');return;}
   }
   delete plan.readRetry;
   const crossed=plan.inFlight===plan.index;
   delete plan.inFlight;
   delete plan.inFlightPrice;
   if(plan.partial){
    if(result.changed&&!result.disabled&&Number.isFinite(result.price)&&result.price>0&&result.price<=row.ceiling){
     row.partialPrice=result.price;
     if(result.expectedExit)row.expectedExit=result.expectedExit;
     row.partialFlags=venueFlags(row.venue);
     if(result.fallbackSnapshot)row.fallbackSnapshot=result.fallbackSnapshot;
    }else{
     row.partialSkipped=true;
     if(plan.reservePolicy&&!crossed&&!result.changed)deferOrder(plan,row,result.reason,clock());
    }
   }
   plan.results.push(result);plan.index++;plan.status=plan.index===target?'completed':'applying';
   await store.saveActiveResearchPlan(plan);
   if(plan.status==='completed'){
    await scheduleReserve(plan,enqueue,clock());
    const verified=await accountReader('/user/subscriptions',{},key,'token');
    const active=verified.ok&&Array.isArray(verified.data)?plan.rows.filter(r=>verified.data.some(s=>s._id===r.subscriptionId&&matchesPlan(s,r))).length:null;
    if(plan.automatic){
     const updates=plan.rows.filter(r=>!r.preserveExisting&&!r.partialSkipped);
     if(!await store.isPaused())await send([`Автоподбор Black · выставлено ${updates.length}/${target}`,
      plan.allMarkets?'Одна покупка на слот · Telegram, Portals, MRKT и Marketapp':null,
      `С планом совпало · ${active??'нет ответа API'} · резерв ${plan.reservePolicy.terms.publicReserves??plan.reservePolicy.terms.candidates.length}`,
      updates.length?'Покупка → ориентир продажи, TON':null,
      ...updates.slice(0,8).map(r=>`№${r.slot} ${r.collection} / ${r.model} · ${r.partialPrice.toFixed(2)} → ~${r.expectedExit.toFixed(2)}`),
      plan.reservePolicy.pending.length?'На повторной проверке · '+plan.reservePolicy.pending.length:null,
      'Все ставки · /applystatus'].filter(Boolean).join('\n'));
     return;
    }
    const inactive = plan.results.filter(row=>row.disabled||['INSUFFICIENT_EXACT_SALES','NO_VERIFIED_VENUE','BALANCE_INSUFFICIENT_FOR_SINGLE_PURCHASE'].includes(row.reason));
    const reasons = inactive.map(row=>`№${row.slot} — ${row.reason==='BALANCE_INSUFFICIENT_FOR_SINGLE_PURCHASE'?'не хватает баланса на покупку с комиссией':row.reason==='NO_VERIFIED_VENUE'?'спрос на выбранной площадке не подтвердился, замена пропущена':'недостаточно продаж точного сочетания'}`);
    await send([
     plan.partial?`Частичный план обработан. Проверено новых ставок — ${target}. Подтверждено записей — ${plan.results.filter(r=>r.changed&&!r.disabled).length}. Совпадений с планом при итоговой сверке — ${active??'нет ответа API'}. Прежние ставки не перезаписывались.`:
      `Проверено ${plan.rows.length} слотов. Активных совпадений с планом: ${active??'не удалось проверить'}/${plan.rows.length}. Изменено слотов: ${plan.results.filter(row=>row.changed).length}.`,
     ...(plan.partial?plan.rows.filter(r=>!r.preserveExisting&&!r.partialSkipped).map(r=>`№${r.slot} · ${r.collection} / ${r.model} · ${r.partialPrice.toFixed(2)} TON`):[]),
     ...reasons,...(plan.reservePolicy?.pending.length?[`На повторной проверке или подборе из подтверждённого запаса — ${plan.reservePolicy.pending.length}.`]:[]),'/applystatus — результат по каждой позиции. /positions — фактические настройки.',
    ].join('\n'));
   }
  }
  if(plan.status==='applying'){
   await store.releaseCatalogLease(lease);
   await enqueue('catalog-scan',{kind:'research-apply',run:plan.id,index:plan.index},{idempotencyKey:'apply:'+plan.id+':'+plan.index,retentionSeconds:604800});
  }
 }finally{await store.releaseCatalogLease(lease);}
}
