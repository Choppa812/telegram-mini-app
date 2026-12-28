// The live inventory, never the number of proposals, sets the slot count.
// Backup rows are alternatives for the same slots. They have no usable
// subscription ID, and they never enter the primary write queue by ranking.
import {matchesPlan} from './apply-status.js';
import {evidenceRank} from './limit-value.js';
import {BUY_MARKETS} from './opportunities.js';
import {automaticPool,eligiblePoolQuote,isPartialFree,overlapsPartial,samePartialSlot,unfilteredPartial} from './partial-plan.js';
import {giftKey,supportsBidVenue,matchesVenue,valueOrder} from './value-policy.js';

export const RESERVE_TARGET=10;
export const byEvidence=(a,b)=>
  Number(a.value.watch)-Number(b.value.watch)||
  evidenceRank(b.value)-evidenceRank(a.value)||
  Number(a.value.mode==='limit')-Number(b.value.mode==='limit')||valueOrder(a,b);

function affordable(row,balance){
 const {buyFee,transfer}=row.value;
 return Number.isFinite(buyFee)&&buyFee>=0&&buyFee<1&&Number.isFinite(transfer)&&transfer>=0&&
  (row.value.market==='all4'&&row.value.allIn===true?row.ceiling:row.ceiling*(1+Math.max(.03,buyFee))+transfer)<=balance+1e-8;
}

// Never let an unusually low ceiling or an isolated cheap sale masquerade
// as a large resale opportunity. Use the existing 75% comparable-price
// boundary from limit-value's 30-day replay, unless there is repeat support.
function credibleQuote(row,marketBased){
 const {value:v,ceiling}=row;
 if(!Number.isFinite(v.exit)||v.exit<=0||!Number.isFinite(v.sellFee)||v.sellFee<0||v.sellFee>=1||
    !Number.isFinite(v.net)||!Number.isFinite(v.price))return false;
 const net=v.exit*(1-v.sellFee)-(v.market==='all4'&&v.allIn===true?ceiling:v.transfer+ceiling*(1+v.buyFee));
 if(!(Math.min(net,v.net)+1e-8>=Math.max(1.5,v.minMargin??0)))return false;
 if(v.exit>v.fair+1e-8||v.exit>v.median7+1e-8)return false;
 return ceiling>=.75*v.exit||(!marketBased&&(v.repeated30===true||v.entries>=2&&v.hits72>=2));
}

// Feedback is a bounded tie-breaker within comparable observed outcomes.
// It cannot rescue an ineligible route, raise a bid, or promote a watch
// candidate ahead of a model with repeated recent demand.
function learnedScore(feedback){
 return Number.isSafeInteger(feedback?.n)&&feedback.n>=3&&
  Number.isFinite(feedback.score)&&Math.abs(feedback.score)<=1
   ?2*feedback.score*feedback.n/(feedback.n+5):0;
}
function rankScore({value:v,ceiling,feedback}){
 const learned=learnedScore(feedback);
 const reach=v.secondLowest>0?Math.min(1,ceiling/v.secondLowest):0;
 const fast=Math.min(3,v.hits24??0),paired=Math.min(4,v.hits72??0);
 const margin=v.entries>=2&&v.hits72>=2?Math.min(.10,v.net/ceiling):0;
 return 10*reach+2*fast+paired+20*margin+learned-(v.crossCheck?1:0)-(v.coverage===3?2:0);
}
const proofRank=r=>({weekly:0,history:1,liquid:2})[r.weekly?.proof?.kind??'weekly']??3;
const compareProposals=(a,b)=>
 proofRank(a)-proofRank(b)||
 Number(a.value.watch)-Number(b.value.watch)||
 evidenceRank(b.value)-evidenceRank(a.value)||
 Math.min(2,b.value.entries??0)-Math.min(2,a.value.entries??0)||
 rankScore(b)-rankScore(a)||byEvidence(a,b);

// Never feed the former order's price, the old score (which embeds hits at
// that price), or its entry count into the market-based ordering. Diminishing
// returns keep a single very busy day from dominating repeatable local sales.
const volume=n=>Math.log2(1+n);
function marketScore({value:v,weekly:{proof},feedback}){
 const demand=6*volume(v.demand)+4*volume(proof.recentExits)+2*volume(proof.days);
 const activity=3*volume(v.routeWeek)+volume(v.week)+volume(v.day);
 const spread=Number.isFinite(v.spread)?Math.max(0,Math.min(v.spread,1)):1;
 const stability=Number.isFinite(v.depthScore)?Math.min(1,Math.max(-1,v.depthScore)):0;
 const depth=Number.isFinite(v.competition)&&v.competition>0?
  (v.competition<2?0:3/(1+v.competition)):0;
 return demand+activity+stability+depth-10*spread-(v.crossCheck?1:0)+learnedScore(feedback);
}
const compareMarket=(a,b)=>marketScore(b)-marketScore(a)||
 giftKey(a).localeCompare(giftKey(b))||a.value.market.localeCompare(b.value.market);

export function selectWithReserves(run,now=Date.now()){
 const pooled=automaticPool(run);
 const marketBased=(pooled||run.allMarkets===true)&&run.marketBased===true;
 const active=run.slots.filter(s=>s.portalsAutobuy===true);
 const space=run.slots.filter(s=>isPartialFree(s)&&(!run.automatic||run.autoFree?.includes(s._id))).length;
 const bounded=run.maxPerCollection===3;
 const occupied=new Map();
 const used=name=>occupied.get(name)??0;
 const count=name=>occupied.set(name,used(name)+1);
 for(const s of active)count(s.collectionName);
 const additions=[],matched=[],reserves=[],deferred=[],seen=new Set();
 const available=Math.min(run.balance,run.reviewBalance??run.balance);
 const compare=marketBased?compareMarket:compareProposals;
 const ranked=run.qualified.filter(r=>r?.value&&!r.paperOnly&&!r.value.paperOnly&&
   r.backdrop==='Black'&&supportsBidVenue(r.value.market)&&!!run.allMarkets===(r.value.market==='all4')&&Number.isFinite(r.ceiling)&&
   r.ceiling>0&&r.ceiling<=r.value.price&&affordable(r,available)&&credibleQuote(r,marketBased)&&
   (!pooled||eligiblePoolQuote(run,r,now))).sort(compare);
 for(const r of ranked){
  const key=giftKey(r);
  if(seen.has(key))continue;
  seen.add(key);
  const conflicts=active.filter(s=>overlapsPartial(s,r));
  if(conflicts.length){
   const [s]=conflicts;
   if(conflicts.length===1&&unfilteredPartial(s)&&matchesPlan(s,r)&&
      (r.value.market==='all4'?matchesVenue(s,'all4'):s[BUY_MARKETS[r.value.market]]===true))
    matched.push(r);
   continue;
  }
  if((bounded||r.collection==='Chill Flame')&&used(r.collection)>=3){
   // A selected primary can fail before the write, or the controller can
   // later disable a row. Do not lose that collection's next eligible model.
   if(pooled)deferred.push(r);
   continue;
  }
  if(additions.length<space){
   additions.push(r);
   count(r.collection);
  }else if(pooled||reserves.length<RESERVE_TARGET){
   reserves.push(r);
   // Pre-cap plans counted Chill Flame backups as occupied. Preserve
   // that policy only for previously launched analyses.
   if(!bounded&&r.collection==='Chill Flame')count(r.collection);
  }
 }
 if(pooled){
  // Prefer currently usable backups for the ten displayed positions. The
  // rest keep their evidence order in case a primary's collection opens up.
  const backups=reserves.concat(deferred);
  return {selected:[...additions,...matched],reserves:backups.slice(0,RESERVE_TARGET),
   alternates:backups.slice(RESERVE_TARGET).sort(compare)};
 }
 return {selected:[...additions,...matched],reserves};
}

// Extend an analysis only for new unused slots. A consumed, edited or
// disabled existing order must never be treated as an extra free slot.
export async function refreshResearchInventory(run,accountReader,key){
 const [profile,subs]=await Promise.all([
  accountReader('/user/me',{},key,'token'),accountReader('/user/subscriptions',{},key,'token'),
 ]);
 const balance=Number(profile?.data?.tonBalance);
 if(!profile?.ok||!subs?.ok||!Array.isArray(subs.data)||!Number.isFinite(balance))
  throw Error('ACCOUNT_READ_FAILED');
 const before=new Set(run.slots.map(s=>s._id)),latest=new Map(subs.data.map(s=>[s._id,s]));
 if(!subs.data.length||latest.size!==subs.data.length||before.size!==run.slots.length||
   !run.slots.every(s=>samePartialSlot(s,latest.get(s._id)))||
   subs.data.some(s=>!before.has(s._id)&&!isPartialFree(s)))
  return 'Во время подбора изменились действующие настройки или состав слотов. Запустите анализ заново. Ставки не менялись.';
 if(balance<=0)return 'Нет доступного баланса для подтверждения. Ставки не менялись.';
 run.slots=subs.data;
 run.slotTarget=subs.data.length;
 run.reviewBalance=balance;
 Object.assign(run,selectWithReserves(run));
 return null;
}
