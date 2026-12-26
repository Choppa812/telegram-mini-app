import {randomUUID} from 'node:crypto';
import {advancePaper,paperTargets,paperText} from './paper-trading.js';
import {readVariant} from './variants.js';
import {readCrossMarket} from './cross.js';
import {readSatellite} from './satellite.js';
import {BUY_MARKETS,marketName} from './opportunities.js';
import {VALUE_VERSION,giftKey,selectValue,priceContext,valuePick,venueCosts} from './value-policy.js';
import {paperPick} from './paper-selection.js';
import {comparisonText,paperComparison,paperSnapshots,studyFallback} from './paper-fallback.js';
import {allocateStudy,auditInventory,auditText,beginUniverse,evidenceFor,fullLifetime,paperPlanText,planEvidence,scanUniverse,universeStats,universeText,updateDiscovery} from './paper-universe.js';

const DAY=86400000;
const STUDY=2;
const shape=({collection,model,backdrop})=>({collection,model,backdrop});
const isExact=r=>r?.collection&&r.model&&r.backdrop==='Black';
const release=(store,token)=>store.releasePaperLease(token);
const finished=research=>['completed','insufficient'].includes(research?.status);

function liveSignals(slots,profile,fees){
 if(profile.isAutobuyEnabled!==true)return [];
 return slots.flatMap((s,i)=>{
  const price=Number(s.portalsAutobuyMaxPrice);
  if(!s.portalsAutobuy||!s.collectionName||s.modelNames?.length!==1||s.backdropNames?.length!==1||
    s.backdropNames[0]!=='Black'||!(s.portalsAutobuyQuantity>0)||s.symbolNames?.length||String(s.numberPattern??'').trim()||
    !(price>0)||!Number.isFinite(price))return [];
  return Object.entries(BUY_MARKETS).filter(([venue,flag])=>s[flag]===true&&!fees[venue]?.blocked)
   .map(([market])=>({collection:s.collectionName,model:s.modelNames[0],backdrop:'Black',market,slot:String(s._id||i+1),price,...fees[market]}));
 });
}

async function schedule(job,enqueue,resume=false){
 const extra=resume?':resume:'+Math.floor(Date.now()/60000):'';
 await enqueue('catalog-scan',{kind:'paper',run:job.id,index:job.index,phase:job.phase||'quotes'},{
  idempotencyKey:'paper:'+job.id+':'+(job.phase||'quotes')+':'+job.index+extra,retentionSeconds:86400});
}

// Independent from the financial queue's state and write leases. Never submit
// a financial command. No retrospective entries when the experiment starts.
export async function startPaper({store,key,enqueue,reader=readSatellite,now=Date.now(),source='manual'}){
 if(await store.isPaused())return 'paused';
 if(source==='catalog'){
  const active=await store.getPaperJob();
  if(active?.phase==='catalog'&&!active.failed&&active.universe.version!==2&&active.since===await store.paperSince()&&now-active.startedAt<fullLifetime){
   await enqueue('catalog-scan',{kind:'paper',upgrade:true,run:active.id},{idempotencyKey:'paper-recheck:'+active.id+':'+Math.floor(now/60000),retentionSeconds:86400});
   return 'upgrading';
  }
 }
 const token=await store.acquirePaperLease();
 if(!token)return 'busy';
 let next,resuming=false;
 try{
  const [job,state,since,research]=await Promise.all([store.getPaperJob(),store.getPaper(),store.paperSince(),store.getResearchRun()]);
  const all=source==='catalog'||source==='research';
  if(job&&!job.failed&&job.since===since&&now-job.startedAt<fullLifetime){
   if(all&&!job.universe){job.requestFull=true;await store.savePaperJob(job);}
   next=job;resuming=true;return 'running';
  }
  if(source==='manual'&&state?.study===STUDY&&now-state.lastAt<1800000&&since<=state.lastAt)return 'current';
  const recent=finished(research)&&research.finishedAt<=now&&now-research.finishedAt<DAY;
  const revision=recent?research.id:null;
  if(source==='research'&&(!revision||revision===state?.researchId))return 'current';
  if(source==='timer'&&state&&now-state.lastAt<1800000&&since<=state.lastAt&&state.researchId===revision)return 'current';
  const [account,subs]=await Promise.all([reader('/user/me',{},key,'token'),reader('/user/subscriptions',{},key,'token')]);
  const balance=Number(account.data?.tonBalance);
  if(!account.ok||!subs.ok||account.data?.tonBalance==null||!Number.isFinite(balance)||balance<0||!Array.isArray(subs.data))throw Error('PAPER_ACCOUNT_UNAVAILABLE');
  if(!state&&!(balance>0))return 'waiting';
  const fees=venueCosts();
  const baseline=liveSignals(subs.data,account.data,fees).sort((a,b)=>a.slot.localeCompare(b.slot)||a.market.localeCompare(b.market));
  const refresh=all||(!state?.universe&&(!state||state.study!==STUDY||revision&&revision!==state.researchId||since>state.lastAt||!state.proposed.signals.length));
  // A pre-upgrade shortlist is only a source of model names. Its bids and
  // historical ranks never enter the new book.
  const pool=!all&&refresh&&finished(research)?research.selected??[]:[];
  const confirmedCaps=new Map(recent&&research.valuationVersion===VALUE_VERSION?
    pool.map(r=>[giftKey(r),r.ceiling]):[]);
  const extra=!all&&refresh&&recent?(research.paperPool??(research.qualified??[]).filter(q=>!pool.some(p=>giftKey(p)===giftKey(q))).slice(0,8)):[];
  const candidates=[...new Map([...pool,...baseline,...extra].filter(isExact).map(r=>[giftKey(r),shape(r)])).values()]
   .slice(0,Math.max(pool.length+subs.data.length,2*subs.data.length));
  const observations=new Map(paperTargets(state).map(row=>[giftKey(row),row]));
  for(const candidate of candidates)observations.set(giftKey(candidate),candidate);
  if(!all&&!observations.size)return 'waiting';
  const targets=[...observations.values()].map(row=>({
    ...row,...(!all&&refresh&&candidates.some(c=>giftKey(c)===giftKey(row))?{
      evaluate:true,cap:confirmedCaps.get(giftKey(row)),context:recent?priceContext(research,row.collection,row.model):{}}:{})
  }));
  const baselineKey=JSON.stringify(baseline);
  next={id:randomUUID(),startedAt:now,index:0,balance,capital:state?state.startNano/1e9:balance,
    refresh:!!refresh,revision,baselineKey,baseline,targets,fees,slotCount:subs.data.length,since,
    sourceVersion:recent?research.valuationVersion:null,
    ...(all?{universe:beginUniverse(),phase:'catalog',notify:source==='catalog',
      fallbackSnapshots:paperSnapshots([...(research?.qualified??[]),...(research?.selected??[]),
       ...Object.values(state?.comparison?.snapshots??{}).map(fallbackSnapshot=>({fallbackSnapshot}))],now)}:{})};
  if(await store.isPaused()||since!==await store.paperSince()){next=null;return 'paused';}
  await store.savePaperJob(next);
  return 'started';
 }finally{
  await release(store,token);
  if(next)await schedule(next,enqueue,resuming);
 }
}

export async function readPaperSlice(target,job,{key,variantReader=readVariant,marketReader=readCrossMarket,clock=Date.now}){
 const row=shape(target),now=clock();
 const limit=AbortSignal.timeout(72000);
 const fetcher=(url,options={})=>fetch(url,{...options,signal:options.signal?AbortSignal.any([options.signal,limit]):limit});
 const [history,market]=await Promise.all([
  variantReader(row.collection,row.model,row.backdrop,key,
   {now,fetcher,excludeRetiredMarkets:true,includeSales:true,valueHistory:!!target.evaluate,maxPages:target.evaluate?36:14}),
  marketReader(row.collection,key,fetcher,undefined,row.backdrop,row.model,{captureListings:true,parallelBooks:true})
 ]);
 if(!history?.ok||!history.complete||!Array.isArray(history.sales))return {error:'history'};
 const context=job.universe&&target.evaluate?evidenceFor(job,target):undefined;
 const {shadow,quote}=context?studyFallback(row,history,market,{now,marketNow:clock(),capital:job.capital,fees:job.fees,
  context,snapshot:job.fallbackSnapshots?.[giftKey(row)]}):{};
 const partial=quote?.value.coverage===3;
 if(!partial&&(!market?.ok||!Array.isArray(market.rows)||market.rows.some(r=>r.error)))return {error:'market'};
 const listings=market.rows.filter(book=>!book.error).flatMap(book=>(book.listings||[]).map(item=>({
  ...row,market:marketName(book.market),slug:item.slug,number:item.number,price:item.price,observedAt:book.observedAt,
 }))).filter(l=>Object.hasOwn(BUY_MARKETS,l.market));
 const sales=history.sales.filter(s=>Object.hasOwn(BUY_MARKETS,marketName(s.market))).map(s=>({
  ...row,market:marketName(s.market),slug:s.slug,number:s.number??s.giftNumber??s.serialNumber??s.num??s.serial,normalizedPrice:s.normalizedPrice,soldAt:s.soldAt,currency:s.currency,
 }));
 if(job.universe){
  let pick=target.evaluate?paperPick(row,history,market,{now,capital:job.capital,fees:job.fees,context}):{};
  if(quote&&(!pick.candidate||pick.candidate.value.tier==='reserve'&&quote.ceiling<=pick.candidate.ceiling))
   pick={candidate:quote};
  return {listings:target.observe||pick.candidate?listings:[],sales:target.observe?sales:[],evaluated:!!target.evaluate,
   ...(shadow?{shadow}:{}),...(partial?{partial:true}:{}),...pick};
 }
 const pick=target.evaluate?valuePick(row,history,market,{now,cap:Math.min(job.capital,target.cap??Infinity),balance:job.capital,fees:job.fees,context:target.context,paperStudy:true}):{};
 return {listings,sales,...(pick.value?{candidate:{...row,...pick}}:{}),reason:pick.reason};
}

async function settle(job,store,token,clock,send){
 const [state,slices]=await Promise.all([store.getPaper(),store.readPaperSlices(job.id,job.targets.length)]);
 if(slices.length!==job.targets.length||slices.some(row=>!row))throw Error('PAPER_SLICE_MISSING');
 const good=slices.filter(s=>!s.error);
 if(!good.length&&(slices.length||job.universe?.incomplete.length)){
  await store.savePaperJob({...job,failed:true});
  console.warn('Paper comparison could not read market data');
  return;
 }
 const candidates=good.flatMap(row=>row.candidate?[row.candidate]:[]);
 const proposed=job.universe?book=>allocateStudy(candidates,job.slotCount,book):
   selectValue(candidates,job.slotCount).map((r,index)=>({...shape(r),...r.value,slot:String(index+1)}));
 const updateLive=!state||state.baselineKey!==job.baselineKey||job.refresh;
 const next=advancePaper(state,{now:clock(),id:job.id,balance:job.balance,since:job.since,
   baseline:updateLive?job.baseline:undefined,proposed:job.refresh?proposed:undefined,
   listings:good.flatMap(row=>row.listings),sales:good.flatMap(row=>row.sales)});
 if(!next)throw Error('PAPER_INVALID_STATE');
 next.baselineKey=job.baselineKey;
 next.study=STUDY;
 if(job.refresh){
  next.researchId=job.revision;next.fromValueScan=job.sourceVersion===VALUE_VERSION;
  next.rejections=Object.fromEntries([...new Set(good.map(r=>r.reason).filter(Boolean))].map(reason=>[reason,good.filter(r=>r.reason===reason).length]));
 }
 next.coverage={checked:good.filter(s=>!s.partial).length,total:slices.length};
 if(job.universe){
  next.universe=universeStats(job,good);
  next.comparison=paperComparison(good,clock());
  next.fromValueScan=true;
 }
 const saved=await store.finishPaper(next,token,job.since);
 if(saved&&job.notify&&send&&!await store.isPaused()){
  await send([`Виртуальный подбор завершён. Занято ${next.proposed.signals.length+next.proposed.open.length} из ${job.slotCount} слотов.`,
   universeText(next.universe),'Список и лимиты — «Виртуальные ставки». Реальный автобай не менялся.'].join('\n')).catch(()=>console.warn('Paper notice unavailable'));
 }
 return saved;
}

export async function processPaperStep(message,deps){
 const {store,enqueue,clock=Date.now,read=readPaperSlice}=deps;
 let token=await store.acquirePaperLease();
 for(let i=0;message.upgrade&&!token&&i<110;i++){
  await new Promise(resolve=>setTimeout(resolve,350));
  token=await store.acquirePaperLease();
 }
 if(!token){
  if((await store.getPaperJob())?.id!==message.run)return;
  throw Error('PAPER_BUSY');
 }
 let next,follow=false;
 try{
  const job=await store.getPaperJob();
  if(!job||job.failed||job.id!==message.run||await store.isPaused()||job.since!==await store.paperSince())return;
  if(clock()-job.startedAt>fullLifetime)return;
  if(message.upgrade){
   if(job.phase!=='catalog'||job.universe.version===2)return;
   updateDiscovery(job.universe);
   job.id=randomUUID();
   await store.savePaperJob(job);
   next=job;
   return;
  }
  if((message.phase||'quotes')!==(job.phase||'quotes')){if(message.phase==='catalog')next=job;return;}
  if(job.index!==message.index){if(message.index<job.index)next=job;return;}
  const deadline=clock()+18000;
  for(let n=0;n<(job.universe?8:1);n++){
   if(job.phase==='catalog'){
    await scanUniverse(job,deps);
    if(job.phase==='catalog')job.index++;
   }else if(job.index<job.targets.length){
    let slice;
    try{slice=await read(job.targets[job.index],job,deps);}
    catch{slice={error:'unavailable'};}
    if(job.universe&&slice.error&&!job.retry){
     job.retry=true;
     await store.savePaperJob(job);
     next=job;
     break;
    }
    delete job.retry;
    await store.savePaperSlice(job.id,job.index,slice);
    job.index++;
   }
   if(await store.isPaused()||job.since!==await store.paperSince())return;
   if(job.phase!=='catalog'&&job.index>=job.targets.length){
    const saved=await settle(job,store,token,clock,deps.send);
    follow=saved&&job.requestFull;
    return;
   }
   await store.savePaperJob(job);
   if(clock()>=deadline||job.phase==='catalog'&&job.universe.attempts)break;
  }
  next=job;
 }finally{
  await release(store,token);
  if(next)await schedule(next,enqueue,!!next.retry);
  if(follow)await startPaper({...deps,source:'catalog'});
 }
}

export async function paperReport(store,now=Date.now(),deps={}){
 const [state,job,paused]=await Promise.all([store.getPaper(),store.getPaperJob(),store.isPaused()]);
 const progress=job?.failed?'Нет полных данных рынка. Пропустил этот срез, повторю по расписанию.':
  job?now-job.startedAt>fullLifetime?'Сбор прервался. Повторю по расписанию.':
  job.phase==='catalog'?`Сбор Black для ${job.slotCount} виртуальных слотов. Коллекции ${job.universe.index}/${job.universe.names.length||'…'}, моделей ${job.universe.models}, с продажами ${job.universe.traded}. К детальной проверке ${job.universe.shortlist.length}. Неполных коллекций ${job.universe.incomplete.length+job.universe.missing.length}.${job.universe.lastError?' Последняя ошибка '+job.universe.lastError+'.':''}`:
  job.universe?`Проверяю предложения и продажи. Обработано ${job.index} из ${job.targets.length} сочетаний. Каталог — ${job.universe.names.length} коллекций, ${job.universe.models} моделей.`:
  `Идёт наблюдение. Проверено сочетаний ${job.index} из ${job.targets.length}.`:null;
 const reasons={INSUFFICIENT_UNIQUE_SALES:'мало разных экземпляров',MISSING_SERIALS:'не хватает номеров подарков',
   NO_SUPPORTED_VENUE:'на одной площадке не совпали спрос, цены и расходы',NO_VERIFIED_VENUE:'нет допустимой ставки',
   EXACT_MARKET_UNAVAILABLE:'неполные предложения',EXACT_SALES_UNAVAILABLE:'неполная история',INVALID_PRICE:'не удалось рассчитать цену'};
 if(job?.universe&&!paused){
  const u=await auditInventory(job.universe,deps);
  let preview;
  if(job.phase==='quotes'&&job.index>0&&store.readPaperSlices){
   try{
    const data=await store.readPaperSlices(job.id,job.index);
    const ranked=allocateStudy(data.flatMap(s=>s?.candidate?[s.candidate]:[]),job.slotCount,state?.proposed??{open:[]});
    preview=`Предварительно подходят ${ranked.length} из ${job.slotCount} ставок. Итоговый состав определю после проверки всех кандидатов.`;
   }catch{}
  }
  return [progress,
   auditText(u),preview,
   job.phase==='quotes'?`За неделю продажи были у ${u.traded} моделей. К расчёту отобрано ${u.eligible}. Остальные запросы нужны для наблюдения за прежними ставками.`:null,
   job.notify?'Итог пришлю после завершения. Реальные ставки не меняются.':'Проверка идёт автоматически. Реальные ставки не меняются.'
  ].filter(Boolean).join('\n').slice(0,3950);
 }
 const rejected=Object.entries(state?.rejections||{}).map(([reason,n])=>`${reasons[reason]??'другие ограничения'} — ${n}`);
 return [paused?'Наблюдения на паузе.':progress,job&&state?'Ниже результат предыдущего обхода.':null,paperText(state),
  universeText(paused?state?.universe:await auditInventory(state?.universe,deps)),
  state?.coverage?`Полные данные по ${state.coverage.checked} из ${state.coverage.total} сочетаний последнего среза.`:null,
  comparisonText(state?.comparison),
  rejected.length?'Причины отсева при последнем подборе\n'+rejected.join('\n'):null,
  state&&!state.fromValueScan?'Сравнение по прежней подборке и действующим слотам.':null,
  state&&now-state.lastAt>DAY?'Последний срез старше суток. Данные могут быть устаревшими.':null,
  'Учтены только замеченные объявления. По умолчанию заложены 3% на покупку и 2% на продажу без перевода между площадками.',
  'Список — /paperplan. Полный виртуальный подбор Black — /paperall.',
 ].filter(Boolean).join('\n');
}

export async function handlePaper(update,deps){
 const m=update?.message;
 if(!m||m.chat?.type!=='private'||!deps.ownerId||String(m.chat.id)!==String(deps.ownerId)||
    String(m.from?.id)!==String(deps.ownerId)||!Number.isSafeInteger(update.update_id))return false;
 const text=String(m.text||'').trim().replace(/@GiftPriceControl812_bot$/i,'');
 if(!['/paper','/paperstart','/paperall','/paperplan','Виртуальная торговля','Виртуальные ставки'].includes(text))return false;
 try{
  if(text==='/paperplan'||text==='Виртуальные ставки'){
   const snapshot=await deps.store.getPaper();
   let view=snapshot;
   if(snapshot?.universe&&!await deps.store.isPaused()){
    const [report,universe]=await Promise.all([planEvidence(snapshot,deps.store),auditInventory(snapshot.universe,deps)]);
    view={...report,universe};
   }
   const plan=paperPlanText(view);
   let part='';
   for(const line of plan.split('\n')){
    if(part.length+line.length>3850){await deps.send(part);part='';}
    part+=(part?'\n':'')+line;
   }
   if(part)await deps.send(part);
   return true;
  }
  if(text==='/paperstart'||text==='/paperall'){
   const status=await startPaper({...deps,source:text==='/paperall'?'catalog':'manual'});
   if(status==='waiting'){await deps.send('Жду доступного баланса и моделей Black для виртуального сравнения.');return true;}
   if(text==='/paperall'){
    if(status==='upgrading'){await deps.send('Продолжаю обход с сохранённого места. Пропущенные коллекции проверю повторно по датам сделок.');return true;}
    await deps.send(status==='paused'?'Наблюдения на паузе.':status==='started'?'Начал полный подбор Black для виртуальной торговли. Проверю все коллекции, включая модели без продаж. Итог пришлю после завершения. Реальные ставки не меняются.':status==='busy'?'Сбор занят. Ход проверки — /paper.':'Сбор уже идёт. Ход проверки — /paper.');
    return true;
   }
  }
  const result=await paperReport(deps.store,Date.now(),deps);
  if(result.length>4000){
   const end=result.lastIndexOf('\n',3850);
   await deps.send(result.slice(0,end));
   await deps.send(result.slice(end+1));
  }else await deps.send(result);
 }catch{await deps.send('Сейчас виртуальный отчёт недоступен. Повторите /paper позже. Реальные ставки не менялись.');}
 return true;
}
