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

export function selectWithReserves(run){
 const active=run.slots.filter(s=>s.portalsAutobuy===true);
 const space=run.slots.filter(isPartialFree).length;
 let chill=active.filter(s=>s.collectionName==='Chill Flame').length;
 const additions=[],matched=[],reserves=[],seen=new Set();
 const available=Math.min(run.balance,run.reviewBalance??run.balance);
 const ranked=run.qualified.filter(r=>r?.value&&!r.paperOnly&&!r.value.paperOnly&&
   r.backdrop==='Black'&&supportsVenue(r.value.market)&&Number.isFinite(r.ceiling)&&
   r.ceiling>0&&r.ceiling<=r.value.price&&affordable(r,available)).sort(byEvidence);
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
  if(r.collection==='Chill Flame'&&chill>=3)continue;
  if(additions.length<space)additions.push(r);
  else if(reserves.length<RESERVE_TARGET)reserves.push(r);
  else continue;
  if(r.collection==='Chill Flame')chill++;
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
