// Forward evaluation of frozen quotes. A hypothetical event never becomes a
// purchase, a journal entry, a price change or permission to place an order.
import {limitSales} from './limit-value.js';
import {giftKey,supportsVenue} from './value-policy.js';
const DAY=86400000;
const positive=x=>Number.isFinite(x)&&x>0;
const exact=r=>r?.backdrop==='Black'&&r.collection&&r.model&&supportsVenue(r.market);
const route=r=>JSON.stringify([r.collection,r.model,r.market]);
const cohort=r=>JSON.stringify([r.collection,r.market]);
const empty=()=>({version:1,pending:[],observed:[],missed:0});
const windowMs=4*DAY;

export async function beginLearning(run,store){
 if(!store.getLearning)return;
 try{
  const memo=await store.getLearning();
  const due=(memo?.pending??[]).filter(p=>run.startedAt-p.at>=windowMs&&run.startedAt-p.at<7*DAY);
  run.study={due,scored:[]};
 }catch{run.studyError=true;}
}

// Ensure forecasts of models that fell out of today's shortlist are evaluated
// too. These extra names can never enter today's trading proposal by this path.
export function includeDue(run){
 const seen=new Set(run.candidates.map(giftKey));
 for(const p of run.study?.due??[])if(!seen.has(giftKey(p))){
  run.candidates.push({collection:p.collection,model:p.model,backdrop:'Black',studyOnly:true});
  seen.add(giftKey(p));
 }
}

export function observeQuote(run,target,history,now){
 if(!run.study||!history?.ok||!history.complete||!(history.historyDays>=7)||!Array.isArray(history.valueSales))return;
 for(const p of run.study.due){
  if(giftKey(p)!==giftKey(target)||now-p.at<windowMs||now-p.at>=7*DAY)continue;
  // Remove later sales before de-duplicating physical serial numbers.
  const all=['all','all4'].includes(p.market)&&p.marketBased===true;
  const sold=limitSales(p,history.valueSales,p.at+windowMs,4,all).filter(s=>(all||s.market===p.market)&&s.time>p.at);
  if(p.marketBased){
   const exits=sold.filter(s=>s.time<=p.at+3*DAY&&s.price>=p.exit&&s.price<=p.exit*1.25);
   run.study.scored.push({...p,result:exits.length>=2?'supported':'slow'});
   continue;
  }
  const entry=sold.find(s=>s.time<=p.at+DAY&&s.price<=p.bid&&s.price>=p.bid*.5);
  const exits=entry?sold.filter(s=>s.time>entry.time&&s.time>=entry.time+p.delay*3600000&&
   s.time<=entry.time+3*DAY&&s.price>=p.exit&&s.price<=p.exit*1.25):[];
  const result=!entry?'noEntry':exits.length>=2?'supported':'slow';
  run.study.scored.push({...p,result});
 }
}

function confirmed(trades,now){
 const seen=new Set();
 return trades.filter(r=>{
  if(!exact(r)||!r.id||seen.has(r.id)||!positive(r.cost)||!Number.isSafeInteger(r.profit)||
    !positive(r.soldAt)||!positive(r.purchasedAt)||r.soldAt<r.purchasedAt||r.soldAt>now||now-r.soldAt>60*DAY)return false;
  seen.add(r.id);return true;
 });
}

// Regularize by sample size and recency. A comparable market trade is weaker
// evidence than realized proceeds. Recompute from the journal after corrections.
export function feedbackFor(target,observed,trades,now){
 let sum=0,weight=0,n=0;
 function add(r,time,value,w){
  if(cohort(r)!==cohort(target))return;
  const scale=route(r)===route(target)?1:.15;
  const strength=w*scale*2**(-(now-time)/(21*DAY));
  n++;weight+=strength;sum+=strength*value;
 }
 for(const r of observed)add(r,r.at,r.result==='supported'?1:r.result==='noEntry'?-.45:-1,1);
 for(const r of trades)add(target.market==='all4'?{...r,market:'all4'}:r,r.soldAt,Math.max(-1,Math.min(1,r.profit/r.cost/.05)),2);
 const score=n>=3&&weight>=1?Math.round(1000*sum/(weight+4))/1000:0;
 return {score,n};
}

export async function completeLearning(run,store,now=Date.now()){
 if(!run.study||!store.saveLearning)return;
 const study=run.study;
 delete run.study;
 try{
  const [stored,ledger]=await Promise.all([store.getLearning(),store.getTrades()]);
  const trades=confirmed(ledger,now);
  const state=stored??empty();
  if(state.version!==1)throw Error('UNKNOWN_FEEDBACK_VERSION');
  const matched=new Map(study.scored.map(r=>[route(r),r]));
  const pending=[];
  for(const p of state.pending){
   const outcome=matched.get(route(p));
   if(outcome?.at===p.at)state.observed.push(outcome);
   else if(now-p.at<7*DAY)pending.push(p);
   else state.missed++;
  }
  state.observed=state.observed.filter(r=>now-r.at<=60*DAY).slice(-1800);
  const existing=new Set(pending.map(route));
  let used=0;
  for(const row of run.qualified){
   const v=row.value;
   if(!v||row.paperOnly||v.paperOnly||!positive(row.ceiling)||!positive(v.exit)||row.ceiling>=v.exit||
      !positive(row.checkedAt)||row.checkedAt>now||now-row.checkedAt>2*3600000)continue;
   const p={collection:row.collection,model:row.model,backdrop:row.backdrop,market:v.market,
    bid:row.ceiling,exit:v.exit,delay:v.delayHours??0,at:now};
   const aggregate=run.allMarkets&&run.marketBased&&p.market==='all4'&&p.backdrop==='Black'&&p.collection&&p.model;
   if(!exact(p)&&!aggregate||!Number.isFinite(p.delay)||p.delay<0||p.delay>=72)continue;
   if(run.marketBased)p.marketBased=true;
   row.feedback=feedbackFor(p,state.observed.filter(r=>!!r.marketBased===!!p.marketBased),trades,now);
   if(row.feedback.score)used++;
   if(existing.has(route(p))||pending.length>=300)continue;
   pending.push(p);existing.add(route(p));
  }
  state.pending=pending;
  state.last=now;
  state.used=used;
  state.closed=trades.length;
  if(await store.isPaused())return;
  if(!await store.saveLearning(state))throw Error('LEARNING_WRITE_FAILED');
  run.lesson={tracked:pending.length,checked:state.observed.length,used,closed:trades.length};
 }catch{
  run.studyError=true;
  for(const r of run.qualified)delete r.feedback;
 }
}

export function learningText(state){
 if(!state)return 'Обучение · Black\nПервые прогнозы сохранятся после анализа. Проверка начнётся через 4 дня.';
 const records=state.observed;
 const entered=records.filter(r=>!r.marketBased&&r.result!=='noEntry').length;
 const sold=records.filter(r=>r.result==='supported').length;
 const date=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}).format(state.last);
 return [`Обучение · ${date} МСК`,
  `Прогнозов на проверке — ${state.pending.length} · проверено — ${records.length}`,
  records.some(r=>r.marketBased)?`Повторные продажи по целевой цене за 72 ч — ${sold}`:
   `Сделка в лимите за сутки — ${entered} · спрос по цели за 72 ч — ${sold}`,
  `Закрытых сделок из журнала — ${state.closed} · скорректировано оценок — ${state.used}`,
  state.missed?`Без полной истории пропущено — ${state.missed}`:null,
  'Рыночные совпадения влияют на порядок отбора. Прибыль учитывается только в журнале.'].filter(Boolean).join('\n');
}
