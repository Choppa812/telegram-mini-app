// Pure selection for the virtual book. Never return an actionable real bid.
import { BUY_FEE, marketName } from './opportunities.js';
import { giftSerial } from './value-strategy.js';
import { giftKey, supportsVenue, valueOrder, valuePick, venueCosts } from './value-policy.js';

const HOUR=3600000, DAY=24*HOUR;
const down=n=>Math.floor((n+1e-10)*100)/100;
const positive=n=>Number.isFinite(n)&&n>0;
const exact=row=>row?.backdrop==='Black'&&[row.collection,row.model].every(v=>typeof v==='string'&&v.trim());
const collectionKey=s=>typeof s==='string'?s.normalize('NFKC').toLowerCase().replace(/[\s\p{Pd}'’]/gu,''):'';
const serial=row=>giftSerial(row)?.replace(/^(?:.*-|serial:)0*(\d+)$/,'serial:$1');
const lowerMedian=rows=>rows.map(r=>r.price).sort((a,b)=>a-b)[Math.floor((rows.length-1)/2)];

// Keep the last sale of each gift, even when it moved between venues.
// The same rules apply to the early catalog ordering and the final reserve.
function observations(target,sales,now,days){
 const expected=collectionKey(target.collection),latest=new Map(),seen=new Set();
 for(const row of sales){
  const time=Date.parse(row?.soldAt),price=Number(row?.normalizedPrice),market=marketName(row?.market);
  if(!Number.isFinite(time)||time>now||time<now-days*DAY||!positive(price)||!supportsVenue(market)||
     row.currency&&!['ton','gram'].includes(String(row.currency).toLowerCase())||
     row.collectionName!=null&&collectionKey(row.collectionName)!==expected||
     row.modelName!=null&&row.modelName!==target.model||row.backdropName!=null&&row.backdropName!=='Black')continue;
  const id=serial(row);
  if(!id||row._id&&seen.has(row._id))continue;
  if(row._id)seen.add(row._id);
  if(!latest.has(id)||latest.get(id).time<time)latest.set(id,{market,time,price});
 }
 return [...latest.values()].sort((a,b)=>a.time-b.time);
}

// A priority is not a bid. No assumed listing prices or hypothetical trades
// enter the detailed valuation; the whole ordered pool may be evaluated.
export function paperPriority(row,balance,now=Date.now()){
 if(!exact(row)||!Array.isArray(row.sales)||!positive(balance)||!positive(now))return 0;
 const week=observations(row,row.sales,now,7);
 let best=0;
 for(const venue of new Set(week.map(s=>s.market))){
  const local=week.filter(s=>s.market===venue);
  if(local.length<2||local.at(-1).time<now-3*DAY)continue;
  const span=local.at(-1).time-local[0].time;
  // Both strategies need demand at least 18 hours apart. Even the lowest
  // observed price cannot justify a bid below half of that price.
  const low=Math.min(...local.map(s=>s.price));
  if(span<18*HOUR||down(balance/(1+BUY_FEE))<low*.5)continue;
  const recent=local.filter(s=>s.time>=now-DAY).length;
  const affordability=Math.min(1,balance/((1+BUY_FEE)*lowerMedian(local)));
  best=Math.max(best,(Math.log2(1+local.length)+Math.log2(1+recent))*affordability);
 }
 return best;
}

// A single ask cannot establish depth. For a virtual reserve only, accept
// another identified gift on a second venue within 15% of the local floor.
function depth(book,books,fees){
 const venue=marketName(book.market);
 if(!positive(book.floor)||!supportsVenue(venue)||fees[venue]?.blocked)return null;
 if(book.distinctNearFloor>=2&&(book.count==null||book.count>=2))return {floor:book.floor,local:true};
 const near=(other,ratio=1.08)=>(other.listings??[]).filter(item=>positive(item?.price)&&
  Math.max(book.floor,item.price)<=ratio*Math.min(book.floor,item.price)+1e-9&&serial(item));
 const ids=new Set(near(book).map(serial));
 if(ids.size>=2)return {floor:book.floor,local:true};
 if(!ids.size)return null;
 let confirmation=Infinity;
 for(const other of books){
  const name=marketName(other.market);
  if(name===venue||!supportsVenue(name)||fees[name]?.blocked||!positive(other.floor)||
     Math.max(book.floor,other.floor)>1.15*Math.min(book.floor,other.floor)+1e-9)continue;
  if(near(other,1.15).some(item=>!ids.has(serial(item))))confirmation=Math.min(confirmation,other.floor);
 }
 return Number.isFinite(confirmation)?{floor:Math.min(book.floor,confirmation),local:false}:null;
}

function reserveValue(book,support,rows,historyDays,now,capital,fees){
 const market=marketName(book.market);
 const {buyFee=BUY_FEE,sellFee=.02,delayHours=0,transfer=0,blocked}=fees[market]??fees[book.market]??{};
 if(blocked||![buyFee,sellFee,delayHours,transfer].every(n=>Number.isFinite(n)&&n>=0)||
    buyFee>=1||sellFee>=1||delayHours>=72)return null;
 const local=rows.filter(s=>s.market===market),week=local.filter(s=>s.time>=now-7*DAY);
 if(week.length<2)return null;
 const fair=lowerMedian(week);
 const prior=local.filter(s=>s.time<now-7*DAY);
 const recent=week.filter(s=>s.time>=now-3*DAY);
 if(!recent.length||lowerMedian(recent)<fair*.92||prior.length>=3&&fair<lowerMedian(prior)*.92)return null;
 const exit=down(Math.min(fair,lowerMedian(recent),support.floor-.01));
 const demand=week.filter(s=>s.price>=exit&&s.price<=1.5*fair);
 if(demand.length<2||demand.at(-1).time<now-3*DAY||demand.at(-1).time-demand[0].time<18*HOUR)return null;
 const proceeds=exit*(1-sellFee)-transfer;
 const price=down(Math.min((capital-transfer)/(1+Math.max(BUY_FEE,buyFee)),support.floor-.5,
   (proceeds-1.5)/(1+buyFee)));
 const net=proceeds-price*(1+buyFee);
 if(!positive(price)||price<fair*.5||net<1.5-1e-9||price*(1+buyFee)+transfer>capital+1e-9)return null;
 const entries=week.filter(s=>s.price<=price).length;
 // This tier does not claim paired entry/exit evidence. Reward independent
 // demand and plausible entry prices, never large margins from a low budget.
 const score=down(10*Math.log2(1+demand.length)+5*price/fair+Math.min(entries,2)+(support.local?2:0));
 return {market,price,exit,score,net,watch:true,paperOnly:true,tier:'reserve',historyDays,
   buyFee,sellFee,delayHours,transfer,routeWeek:week.length,entries,demand:demand.length,
   crossCheck:!support.local,week:rows.filter(s=>s.time>=now-7*DAY).length,day:rows.filter(s=>s.time>=now-DAY).length};
}

export function paperPick(target,history,market,{now=Date.now(),capital,fees=venueCosts(),context={}}={}){
 if(!exact(target))return {reason:'INVALID_VARIANT'};
 const {collection,model,backdrop}=target;
 const shape={collection,model,backdrop};
 if(!positive(capital)||!positive(now))return {reason:'INVALID_PRICE'};
 if(!history?.ok||!history.complete||!Array.isArray(history.valueSales)||![7,14,30].includes(history.historyDays)||
    history.collection!=null&&collectionKey(history.collection)!==collectionKey(collection)||
    history.model!=null&&history.model!==model||history.backdrop!=null&&history.backdrop!==backdrop)
   return {reason:'EXACT_SALES_UNAVAILABLE'};
 if(!market?.ok||!Array.isArray(market.rows)||market.rows.some(row=>!row||row.error))
   return {reason:'EXACT_MARKET_UNAVAILABLE'};
 const supports=market.rows.map(book=>depth(book,market.rows,fees));
 // Preserve the full market coverage check in valuePick/evaluateValue, but
 // do not let an isolated ask qualify for the standard or extended tier.
 const books=market.rows.map((book,i)=>supports[i]?.local?book:{...book,floor:null});
 const pick=valuePick(shape,history,{...market,rows:books},{now,balance:capital,cap:capital,fees,context,paperStudy:true});
 if(pick.value){
  const tier=pick.value.paperOnly?'extended':'standard';
  return {candidate:{...shape,ceiling:pick.ceiling,value:{...pick.value,tier,paperOnly:true}}};
 }
 if(!['INSUFFICIENT_UNIQUE_SALES','MISSING_SERIALS','NO_SUPPORTED_VENUE'].includes(pick.reason))return pick;
 const rows=observations(shape,history.valueSales,now,history.historyDays);
 if(rows.length<3)return pick;
 const choices=market.rows.map((book,i)=>supports[i]&&reserveValue(book,supports[i],rows,history.historyDays,now,capital,fees))
  .filter(Boolean).sort((a,b)=>b.score-a.score||a.market.localeCompare(b.market));
 const value=choices[0];
 return value?{candidate:{...shape,ceiling:value.price,value}}:pick;
}

export function paperRank(rows,count=32){
 if(!Number.isSafeInteger(count)||count<=0)return [];
 const tiers={standard:0,extended:1,reserve:2};
 const ordered=rows.filter(r=>exact(r)&&r.value?.paperOnly===true&&supportsVenue(r.value.market)&&
  positive(r.value.price)&&positive(r.value.exit)&&Number.isFinite(r.value.score))
  .sort((a,b)=>(tiers[a.value.tier]??2)-(tiers[b.value.tier]??2)||valueOrder(a,b));
 const picked=[],seen=new Set();
 let chill=0;
 for(const row of ordered){
  const key=giftKey(row);
  if(seen.has(key)||row.collection==='Chill Flame'&&++chill>3)continue;
  seen.add(key);picked.push(row);
  if(picked.length>=count)break;
 }
 return picked;
}
