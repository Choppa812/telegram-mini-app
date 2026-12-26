// Only new supplemental proposals and their explicitly approved rows opt in.
// Keep missing venues visible; a failed book is never a successful empty one.
import {LISTING_MARKETS,deniedBook,isTransientBookError} from './cross.js';
import {marketName} from './opportunities.js';
import {supportsVenue} from './value-policy.js';
import {limitPick} from './limit-value.js';

const fresh=(at,now,window)=>Number.isFinite(at)&&at>0&&at<=now&&now-at<=window;
const amount=n=>Number.isFinite(n)&&n>0;
const identity=(s,t)=>s?.collection===t.collection&&s?.model===t.model&&s?.backdrop==='Black'&&t.backdrop==='Black';
const unavailable={reason:'EXACT_MARKET_UNAVAILABLE'};
const temporary={reason:'TEMPORARY_MARKET_UNAVAILABLE'};
const bookTTL=120000,snapshotTTL=900000;

function coverage(target,market,prior,now){
 if(deniedBook(market))return {reason:'MARKET_ACCESS_DENIED'};
 if(!Array.isArray(market?.rows)||market.rows.length!==LISTING_MARKETS.length||
    !LISTING_MARKETS.every(name=>market.rows.some(row=>marketName(row?.market)===marketName(name))))return unavailable;
 const failed=market.rows.filter(row=>row.error),live=market.rows.filter(row=>!row.error);
 if(failed.some(row=>!isTransientBookError(row.error)))return unavailable;
 if(failed.length>1)return temporary;
 if(market.ok!==(failed.length===0))return unavailable;
 const floors=live.filter(row=>amount(row.floor)).map(row=>row.floor);
 const observedAt=Math.min(...live.map(row=>row.observedAt));
 const recent=live.every(row=>fresh(row.observedAt,now,bookTTL));
 if(!failed.length){
  // Old test fixtures or older sources without timestamps are usable only
  // for the original complete-book calculation; never cache them.
  const cached=recent&&identity(market,target)&&floors.length&&live.every(r=>Number.isSafeInteger(r.count))?
   {collection:target.collection,model:target.model,backdrop:'Black',observedAt,floor:Math.min(...floors)}:undefined;
  return {count:4,snapshot:cached};
 }
 if(!identity(market,target)||!recent||!identity(prior,target)||!fresh(prior.observedAt,now,snapshotTTL)||
    prior.observedAt>observedAt||!amount(prior.floor))return temporary;
 if(live.some(r=>!Number.isSafeInteger(r.count)||r.count<0||(r.count===0?r.floor!==null:!amount(r.floor))))return unavailable;
 return {count:3,missing:marketName(failed[0].market),snapshot:prior};
}

// Revalidate the summary stored without raw listings for the confirmation.
// Every actual write independently evaluates the fresh, unabridged books.
export function validPartialCoverage(row){
 const v=row?.value;
 if(row?.fallbackAllowed!==true||v?.mode!=='limit'||v.coverage!==3||!supportsVenue(v.market)||
    v.estimatedFees!==false||!(v.minMargin>=Math.max(1.5,v.exit*.07))||!Number.isFinite(row.checkedAt))return false;
 const data=coverage(row,row.market,row.fallbackSnapshot,row.checkedAt);
 if(data.count!==3||data.missing!==v.missingMarket||data.missing===v.market)return false;
 const live=row.market.rows.filter(r=>!r.error&&r.count>0);
 const primary=live.find(r=>marketName(r.market)===v.market);
 return primary?.count>=2&&v.competition>=2&&live.some(r=>r!==primary&&supportsVenue(marketName(r.market)))&&
   row.ceiling<=Math.min(data.snapshot.floor,...live.map(r=>r.floor))-.50+1e-8;
}

export function fallbackPick(target,history,market,options={}){
 const now=options.now??Date.now();
 const data=coverage(target,market,options.snapshot??target?.fallbackSnapshot,options.marketNow??now);
 if(data.reason)return data;
 if(options.paperStudy===true)data.paperOnly=true;
 const partial=data.count===3;
 if(partial&&data.missing===options.venue)return temporary;
 const cap=partial&&amount(target.partialPrice)?Math.min(options.cap,target.partialPrice):options.cap;
 const pick=limitPick(target,history,market,{...options,now,cap,fallback:data});
 if(!pick.value){
  // Missing support for a partial quote calls for a new read. Never treat
  // that uncertainty as proof that an active order should be disabled.
  if(partial&&pick.reason==='NO_VERIFIED_VENUE')return temporary;
  return pick;
 }
 return {...pick,...(data.paperOnly?{paperOnly:true}:{}),...(data.snapshot?{snapshot:data.snapshot}:{})};
}
