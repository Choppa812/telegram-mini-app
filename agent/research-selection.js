// The live inventory, never the number of proposals, sets the slot count.
// Backup rows are alternatives for the same slots. They have no usable
// subscription ID, and they never enter the primary write queue by ranking.
import {matchesPlan} from './apply-status.js';
import {evidenceRank} from './limit-value.js';
import {BUY_MARKETS} from './opportunities.js';
import {isPartialFree,overlapsPartial,samePartialSlot,unfilteredPartial} from './partial-plan.js';
import {giftKey,supportsVenue,valueOrder} from './value-policy.js';

export const RESERVE_TARGET=10;
export const byEvidence=(a,b)=>
  Number(a.value.watch)-Number(b.value.watch)||
  evidenceRank(b.value)-evidenceRank(a.value)||
  Number(a.value.mode==='limit')-Number(b.value.mode==='limit')||valueOrder(a,b);

function affordable(row,balance){
 const {buyFee,transfer}=row.value;
 return Number.isFinite(buyFee)&&buyFee>=0&&buyFee<1&&Number.isFinite(transfer)&&transfer>=0&&
  row.ceiling*(1+Math.max(.03,buyFee))+transfer<=balance+1e-8;
}

// Never let an unusually low ceiling or an isolated cheap sale masquerade
// as a large resale opportunity. Use the existing 75% comparable-price
// boundary from limit-value's 30-day replay, unless there is repeat support.
function credibleQuote(row){
 const {value:v,ceiling}=row;
 if(!Number.isFinite(v.exit)||v.exit<=0||!Number.isFinite(v.sellFee)||v.sellFee<0||v.sellFee>=1||
    !Number.isFinite(v.net)||!Number.isFinite(v.price))return false;
 const net=v.exit*(1-v.sellFee)-v.transfer-ceiling*(1+v.buyFee);
 if(!(Math.min(net,v.net)+1e-8>=Math.max(1.5,v.minMargin??0)))return false;
 if(v.exit>v.fair+1e-8||v.exit>v.median7+1e-8)return false;
 return ceiling>=.75*v.exit||v.repeated30===true||v.entries>=2&&v.hits72>=2;
}

// Feedback is a bounded tie-breaker within comparable observed outcomes.
// It cannot rescue an ineligible route, raise a bid, or promote a watch
// candidate ahead of a model with repeated recent demand.
function rankScore({value:v,ceiling,feedback}){
 const learned=Number.isSafeInteger(feedback?.n)&&feedback.n>=3&&
  Number.isFinite(feedback.score)&&Math.abs(feedback.score)<=1
   ?2*feedback.score*feedback.n/(feedback.n+5):0;
 const reach=v.secondLowest>0?Math.min(1,ceiling/v.secondLowest):0;
 const fast=Math.min(3,v.hits24??0),paired=Math.min(4,v.hits72??0);
 const margin=v.entries>=2&&v.hits72>=2?Math.min(.10,v.net/ceiling):0;
 return 10*reach+2*fast+paired+20*margin+learned-(v.crossCheck?1:0)-(v.coverage===3?2:0);
}
const compareProposals=(a,b)=>
 Number(a.value.watch)-Number(b.value.watch)||
 evidenceRank(b.value)-evidenceRank(a.value)||
 Math.min(2,b.value.entries??0)-Math.min(2,a.value.entries??0)||
 rankScore(b)-rankScore(a)||byEvidence(a,b);

export function selectWithReserves(run){
 const active=run.slots.filter(s=>s.portalsAutobuy===true);
 const space=run.slots.filter(s=>isPartialFree(s)&&(!run.automatic||run.autoFree?.includes(s._id))).length;
 const bounded=run.maxPerCollection===3;
 const occupied=new Map();
 const used=name=>occupied.get(name)??0;
 const count=name=>occupied.set(name,used(name)+1);
 for(const s of active)count(s.collectionName);
 const additions=[],matched=[],reserves=[],seen=new Set();
 const available=Math.min(run.balance,run.reviewBalance??run.balance);
 const ranked=run.qualified.filter(r=>r?.value&&!r.paperOnly&&!r.value.paperOnly&&
   r.backdrop==='Black'&&supportsVenue(r.value.market)&&Number.isFinite(r.ceiling)&&
   r.ceiling>0&&r.ceiling<=r.value.price&&affordable(r,available)&&credibleQuote(r)).sort(compareProposals);
 for(const r of ranked){
  const key=giftKey(r);
  if(seen.has(key))continue;
  seen.add(key);
  const conflicts=active.filter(s=>overlapsPartial(s,r));
  if(conflicts.length){
   const [s]=conflicts;
   if(conflicts.length===1&&unfilteredPartial(s)&&matchesPlan(s,r)&&s[BUY_MARKETS[r.value.market]]===true)
    matched.push(r);
   continue;
  }
  if((bounded||r.collection==='Chill Flame')&&used(r.collection)>=3)continue;
  if(additions.length<space){
   additions.push(r);
   count(r.collection);
  }else if(reserves.length<RESERVE_TARGET){
   reserves.push(r);
   // Pre-cap plans counted Chill Flame backups as occupied. Preserve
   // that policy only for previously launched analyses.
   if(!bounded&&r.collection==='Chill Flame')count(r.collection);
  }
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
