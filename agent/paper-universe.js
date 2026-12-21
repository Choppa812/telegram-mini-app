// Read-only universe for paper trading. A provider listing never creates a
// financial instruction, and the owner-approved portfolio is not read or saved.
import {paperCollection,paperCollections} from './paper-catalog.js';
import {paperPriority,paperRank} from './paper-selection.js';
import {giftKey,venueLabel} from './value-policy.js';
import {giftSerial} from './value-strategy.js';
import {readSatellite} from './satellite.js';

const exact=({collection,model})=>({collection,model,backdrop:'Black'});
export const fullLifetime=6*3600000;

// An empty dictionary can also mean that a base gift cannot be upgraded.
// The public reference receives no credentials, gift IDs or portfolio data.
// This only annotates the owner's report and cannot exclude a trade.
export async function auditInventory(u,{key,reader=readSatellite,publicFetch=fetch}={}){
 if(!key||!u?.missing?.length)return u;
 try{
  const [inventory,dates]=await Promise.all([
   reader('/gift/collections',{},key,'token'),
   publicFetch('https://api.changes.tg/dates',{method:'GET',redirect:'error',signal:AbortSignal.timeout(6000)})
    .then(r=>r.ok?r.json():null).catch(()=>null)
  ]);
  if(!inventory.ok||!Array.isArray(inventory.data))return u;
  const ids=new Map(inventory.data.filter(x=>typeof x?.telegramId==='string'&&/^\d{15,22}$/.test(x.telegramId)).map(x=>[x.name,x.telegramId]));
  const inactive=new Set((Array.isArray(dates)?dates:[]).filter(x=>x?.upgradable===false&&x?.upgradableAt==null&&typeof x.id==='string').map(x=>x.id));
  const ordinary=u.missing.filter(n=>inactive.has(ids.get(n)));
  const missing=u.missing.filter(n=>!ordinary.includes(n));
  return {...u,ordinary,missing,unmatched:missing.map(n=>ids.has(n)?n+' ('+ids.get(n)+')':n)};
 }catch{return u;}
}
export function auditText(u){
 return [u.incomplete.length?'Без полной истории сделок — '+u.incomplete.join(', ')+'.':null,
  u.ordinary?.length?`Без доступного улучшения по справочнику Changes — ${u.ordinary.length}. ${u.ordinary.join(', ')}.`:null,
  u.missing.length?'Продажи проверены, список моделей неполный — '+(u.unmatched??u.missing).join(', ')+'.':null
 ].filter(Boolean).join('\n');
}
export function beginUniverse(){
 return {version:2,names:[],index:0,models:0,traded:0,peers:{},shortlist:[],incomplete:[],missing:[],pages:0,attempts:0};
}

// Resume a discovery started by an earlier deployment without re-reading
// successful collections. No quotes have been saved during this first phase.
export function updateDiscovery(u){
 if(u.version===2)return;
 const done=u.names.slice(0,u.index).filter(n=>!u.incomplete.includes(n));
 u.names=[...done,...u.names.slice(u.index),...u.incomplete];
 u.index=done.length;
 u.incomplete=[];
 u.attempts=0;
 delete u.lastError;
 u.version=2;
}

function mergeRows(first,more){
 const groups=new Map();
 for(const r of [...(first||[]),...more]){
  if(!r?.model||r.backdrop!=='Black'||!Array.isArray(r.sales))continue;
  const prev=groups.get(r.model);
  if(prev)prev.sales.push(...r.sales);
  else groups.set(r.model,{...r,sales:[...r.sales]});
 }
 return [...groups.values()];
}

function addCollection(u,rows,capital,now){
 u.models+=rows.length;
 const medians=[];
 for(const r of rows){
  if(!r.sales.length)continue;
  u.traded++;
  const known=new Map();
  for(const s of r.sales){
   const id=giftSerial(s)?.replace(/^.*-(\d+)$/,'serial:$1');
   const p=Number(s.normalizedPrice);
   if(id&&Number.isFinite(p)&&p>0&&!known.has(id))known.set(id,p);
  }
  const prices=[...known.values()].sort((a,b)=>a-b);
  if(prices.length>=3)medians.push([r.model,prices[Math.floor((prices.length-1)/2)]]);
  const priority=paperPriority(r,capital,now);
  if(priority>0&&Number.isFinite(priority))u.shortlist.push({...exact(r),priority,modelSupply:r.modelSupply??null});
 }
 if(medians.length)u.peers[u.names[u.index]]=medians;
}

// Each continuation is pinned to one collection/page and only appends after
// successful reads. An incomplete collection does not get counted as zero.
export async function scanUniverse(job,{key,clock=Date.now,collections=paperCollections,collection=paperCollection}){
 const u=job.universe;
 if(!u.names.length){
  u.names=await collections(key);
  if(!u.names.length)throw Error('PAPER_NO_CATALOG');
 }
 const name=u.names[u.index];
 u.asOf??=clock();
 let result;
 try{
  result=await collection(name,key,{now:u.asOf,cursor:u.cursor,verifyContent:true});
  if(!Array.isArray(result.models)||(!result.complete&&!result.cursor))throw Error('PAPER_INCOMPLETE_PAGE');
 }catch(error){
  result=null;
  u.lastError=/^[A-Z_0-9]{3,48}$/.test(error.message)?error.message:'READ_ERROR';
  if(++u.attempts<3)return;
  u.incomplete.push(name);
 }
 if(result){
  u.pages+=result.pages;
  u.partial=mergeRows(u.partial,result.models);
  u.attempts=0;
  if(!result.complete){u.cursor=result.cursor;return;}
  if(result.modelsComplete===false)u.missing.push(name);
  addCollection(u,u.partial,job.capital,u.asOf);
 }
 delete u.partial;delete u.cursor;delete u.asOf;
 u.attempts=0;
 u.index++;
 if(u.index<u.names.length)return;
 const observers=new Map(job.targets.map(r=>[giftKey(r),{...exact(r),observe:true}]));
 for(const r of u.shortlist.sort((a,b)=>b.priority-a.priority||giftKey(a).localeCompare(giftKey(b)))){
  const id=giftKey(r);
  observers.set(id,{...observers.get(id),...exact(r),evaluate:true,modelSupply:r.modelSupply});
 }
 job.targets=[...observers.values()];
 u.eligible=u.shortlist.length;
 delete u.shortlist;
 job.phase='quotes';
 job.index=0;
}

export function evidenceFor(job,target){
 const peers=job.universe?.peers?.[target.collection]||[];
 return {modelSupply:target.modelSupply,peerMedians:peers.filter(([m])=>m!==target.model).map(([,p])=>p)};
}

export function allocateStudy(candidates,slotCount,book){
 const open=new Set(book.open.map(giftKey));
 const busy=new Set(book.open.map(p=>String(p.slot)));
 let chill=book.open.filter(p=>p.collection==='Chill Flame').length;
 const ordered=paperRank(candidates.filter(r=>!open.has(giftKey(r))),candidates.length);
 const free=Array.from({length:slotCount},(_,i)=>String(i+1)).filter(id=>!busy.has(id));
 const result=[];
 for(const r of ordered){
  if(!free.length||result.length+book.open.length>=slotCount)break;
  if(r.collection==='Chill Flame'&&++chill>3)continue;
  if(r.backdrop!=='Black'||!r.value?.paperOnly)continue;
  result.push({...exact(r),...r.value,slot:free.shift()});
 }
 return result;
}

export function universeStats(job,good){
 const u=job.universe;
 const eligible=job.targets.filter(r=>r.evaluate).length;
 return {startedAt:job.startedAt,total:u.names.length,complete:u.names.length-u.incomplete.length,
   missing:u.missing,incomplete:u.incomplete,models:u.models,traded:u.traded,pages:u.pages,
   eligible,read:good.filter(s=>s.evaluated).length,accepted:good.filter(s=>s.candidate).length,slots:job.slotCount};
}
export function universeText(u){
 if(!u)return '';
 const stamp=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'}).format(new Date(u.startedAt));
 return [`Black · обход от ${stamp} МСК. История за неделю у ${u.complete} из ${u.total} коллекций.`,
  `Моделей проверено ${u.models}. С продажами Black — ${u.traded}, без них — ${u.models-u.traded}.`,
  `Детально проверено ${u.read} из ${u.eligible} сочетаний после отбора по сделкам. Ставку удалось рассчитать для ${u.accepted}.`,
  auditText(u),
  'Источник — Gift Satellite. Цены предложений Telegram, Portals, MRKT и Onchain.',
 ].filter(Boolean).join('\n');
}

// Earlier jobs retain per-variant observations until their temporary reads
// expire. Only show counts from the exact observation that armed the signal.
const verifiedCounts=r=>[r.day,r.week,r.entries].every(n=>Number.isSafeInteger(n)&&n>=0)&&r.day<=r.week&&r.entries<=r.week;
export async function planEvidence(state,store){
 const last=state?.ids?.at(-1),count=state?.coverage?.total;
 if(!last||!state.universe||!store.readPaperSlices||!Number.isSafeInteger(count)||count<=0||count<state.universe.eligible||
    !state.proposed.signals.some(r=>r.armedAt===state.lastAt&&!verifiedCounts(r)))return state;
 try{
  const data=await store.readPaperSlices(last,count);
  const byGift=new Map(data.flatMap(s=>s?.evaluated&&s.candidate?[[giftKey(s.candidate),s.candidate.value]]:[]));
  const signals=state.proposed.signals.map(r=>{
   const v=byGift.get(giftKey(r));
   if(r.armedAt!==state.lastAt||verifiedCounts(r)||!v?.paperOnly||!verifiedCounts(v)||
      r.market!==v.market||r.price!==v.price||r.exit!==v.exit||r.tier!==v.tier)return r;
   return {...r,day:v.day,week:v.week,entries:v.entries};
  });
  return {...state,proposed:{...state.proposed,signals}};
 }catch{return state;}
}
export function paperPlanText(state){
 if(!state)return 'Дождитесь первого виртуального подбора.';
 const book=state.proposed, rows=[...book.signals,...book.open].sort((a,b)=>Number(a.slot)-Number(b.slot));
 const slots=state.universe?.slots;
 return [`Виртуальные ставки · Black · ${rows.length}${slots?'/'+slots:''}`,universeText(state.universe),
  'Лимит покупки → цель продажи, TON. Только симуляция.',
  rows.some(verifiedCounts)?'Далее — разные проданные экземпляры за 24 ч / 7 дней по трём площадкам. «В лимите» — из них за неделю на указанной площадке по цене до лимита включительно. Данные на момент подбора.':null,
  ...rows.map(r=>`${r.slot}. ${r.collection} / ${r.model} · ${venueLabel(r.market)} · ${r.price.toFixed(2)} → ${r.exit.toFixed(2)}${verifiedCounts(r)?' · '+r.day+'/'+r.week+' · в лимите '+r.entries:''}${r.entryAt?' · куплен условно':r.tier==='reserve'?' · тест':r.watch?' · резерв':''}`),
  slots&&slots>rows.length?`Свободно ${slots-rows.length}. Недостаточно подтверждений для остальных ставок.`:null,
  'Тест — меньше независимых сделок. В резерве не подтверждён повторный спрос после дешёвых продаж. Реальные ставки не менялись.',
 ].filter(Boolean).join('\n');
}
