// Additional proposals for owner approval. Evaluate raw, exact observations
// again on the selected venue before applying the approved limit.
import { LISTING_MARKETS } from './cross.js';
import { BUY_FEE, marketName } from './opportunities.js';
import { costs, giftSerial, subsequentDemand } from './value-strategy.js';
import { ALL_BUY_MARKETS, supportsVenue, venueCosts } from './value-policy.js';

const HOUR=3600000, DAY=24*HOUR;
const observedMarkets=new Set(LISTING_MARKETS.map(marketName));
const positive=n=>Number.isFinite(n)&&n>0;
const down=n=>Math.floor((n+1e-10)*100)/100;
const collectionKey=s=>typeof s==='string'?s.normalize('NFKC').toLowerCase().replace(/[\s\p{Pd}'’]/gu,''):'';
const validTarget=t=>t?.backdrop==='Black'&&[t.collection,t.model].every(s=>typeof s==='string'&&s.trim());
export const matchesLimitTarget=(row,target)=>
  (row.collection==null||collectionKey(row.collection)===collectionKey(target.collection))&&
  (row.collectionName==null||collectionKey(row.collectionName)===collectionKey(target.collection))&&
  (row.model==null||row.model===target.model)&&(row.modelName==null||row.modelName===target.model)&&
  (row.backdrop==null||row.backdrop==='Black')&&(row.backdropName==null||row.backdropName==='Black');

// Count identified physical instances, not transactions. Reconcile e.g.
// Gift-00042 and giftNumber 42 even across different venues.
function serial(row){
 const suffix=/(?:-|^serial:)(\d+)$/.exec(giftSerial(row));
 const fallback=row?.slug?giftSerial({...row,slug:null}):null;
 const explicit=fallback&&Number(fallback.slice('serial:'.length));
 const number=Number(suffix?.[1]??explicit);
 if(explicit&&number!==explicit)return null;
 return Number.isSafeInteger(number)&&number>0?number:null;
}

export function limitSales(target,sales,now,days=7,allMarkets=false){
 if(!validTarget(target)||!Array.isArray(sales)||!positive(now)||!positive(days))return [];
 const rows=[],start=now-Math.min(30,days)*DAY;
 for(const row of sales){
  const market=marketName(row?.market),time=Date.parse(row?.soldAt),price=Number(row?.normalizedPrice);
  if(!Number.isFinite(time)||time<start||time>now||!positive(price)||
     !(allMarkets===true?observedMarkets.has(market):supportsVenue(market))||
     row.currency&&!['ton','gram'].includes(String(row.currency).toLowerCase())||!matchesLimitTarget(row,target))continue;
  const id=serial(row);
  if(id)rows.push({id,event:row._id,market,time,price});
 }
 // Reconcile simultaneous or overlapping feeds independently of their order.
 // For conflicting copies at the same timestamp prefer the lower price.
 if(allMarkets===true)rows.sort((a,b)=>b.time-a.time||a.price-b.price||a.id-b.id||a.market.localeCompare(b.market));
 const latest=new Map(),seen=new Set();
 for(const {id,event,market,time,price} of rows){
  if(event&&seen.has(event))continue;
  if(event)seen.add(event);
  if(!latest.has(id)||latest.get(id).time<time)latest.set(id,{market,time,price});
 }
 return [...latest.values()].sort((a,b)=>a.time-b.time);
}

const median=values=>[...values].sort((a,b)=>a-b)[Math.floor((values.length-1)/2)];
const anchor=rows=>median(rows.map(r=>r.price));
const near=(a,b,ratio)=>Math.max(a,b)<=Math.min(a,b)*ratio+1e-9;
const qualified=times=>times.length>=2&&times.at(-1)-times[0]>=18*HOUR;

// Use older trades for ordering only. An earlier low price followed by no
// demand at today's intended exit does not demonstrate a viable opportunity.
// Require a comparable price, and never match an entry with an earlier sale,
// another venue, or a previously consumed observation.
function replay(local,historyDays,price,exit,fair,delayHours){
 if(historyDays!==30)return {};
 const entries=local.filter(s=>s.price>=fair*.75&&s.price<=price);
 const exits=local.filter(s=>s.price>=exit&&s.price<=fair*1.15);
 const matches=subsequentDemand(entries,exits,delayHours,72);
 return {entries30:entries.length,hits30:matches.length,repeated30:qualified(matches)};
}

export function evidenceRank(v){
 if(v.hits72>=2)return 5;
 if(v.hits72>0)return 4;
 if(v.repeated30)return 3;
 if(v.entries>0)return 2;
 if(v.hits30>0)return 1;
 return 0;
}

// Every enabled switch can fill the bid, including venues with empty books.
// Reserve the largest cost for each leg, even when they occur on different
// venues. A blocked or invalid route cannot be silently omitted.
export function allMarketCosts(fees=venueCosts()){
 if(!fees||typeof fees!=='object'||Array.isArray(fees))return null;
 const routes=Object.keys(ALL_BUY_MARKETS).map(name=>costs(name==='telegram'&&fees[name]===undefined?fees.tg:fees[name]));
 if(routes.some(cost=>!cost))return null;
 const maximum=field=>Math.max(...routes.map(cost=>cost[field]));
 return {buyFee:Math.max(BUY_FEE,maximum('buyFee')),sellFee:maximum('sellFee'),
  transfer:maximum('transfer'),delayHours:maximum('delayHours'),estimatedFees:routes.some(cost=>cost.estimatedFees)};
}

export function readBooks(target,market,fees,partial,allListings=false){
 if(market?.ok!==!partial||!matchesLimitTarget(market,target)||!Array.isArray(market.rows)||
    market.rows.length!==LISTING_MARKETS.length)return null;
 const required=new Set(LISTING_MARKETS.map(marketName)),books=[];
 for(const row of market.rows){
  const name=marketName(row?.market);
  if(!row||!required.delete(name)||!matchesLimitTarget(row,target))return null;
  if(row.error){
   if(partial?.missing!==name)return null;
   continue;
  }
  if(partial&&!Array.isArray(row.listings))return null;
  const listings=row.listings??[],floor=row.floor;
  if(!Array.isArray(listings)||row.count!=null&&row.count!==listings.length)return null;
  if(!listings.length){if(floor!=null)return null;continue;}
  if(!positive(floor)||listings.some(item=>!positive(item?.price)||!matchesLimitTarget(item,target)||
     allListings&&item.currency&&!['ton','gram'].includes(String(item.currency).toLowerCase()))||
     floor!==Math.min(...listings.map(item=>item.price)))return null;
  const asks=new Map();
  for(const item of listings){
   const number=serial(item);
   if(number&&(allListings||item.price<=floor*1.08+1e-9))asks.set(number,Math.min(item.price,asks.get(number)??Infinity));
  }
  const cost=supportsVenue(name)?costs(fees?.[name]??fees?.[row.market]):null;
  books.push({name,floor,asks,cost,knownFloor:[...asks.values()].includes(floor)});
 }
 return books;
}

// Two distinct gifts must corroborate the ask. A second venue may confirm
// supply, but never substitutes for sales on the chosen venue. Lower asks
// everywhere, including Onchain, constrain the exit without raising it.
export function depth(book,books,partial){
 if(!book.cost||!book.knownFloor)return false;
 if(!partial&&book.asks.size>=2)return true;
 if(partial&&book.asks.size<2)return false;
 return books.some(other=>other!==book&&other.cost&&other.knownFloor&&
   near(book.floor,other.floor,1.15)&&
   [...other.asks].some(([id,price])=>!book.asks.has(id)&&near(price,book.floor,1.15)));
}

function route(book,rows,week,{now,balance,cap,historyDays,context,floor,explain,fallback,partial}){
 const market=book.name,cost=book.cost;
 const local=rows.filter(s=>s.market===market),recent=week.filter(s=>s.market===market);
 const last=recent.filter(s=>s.time>=now-3*DAY);
 if(recent.length<2||!last.length){explain?.('RECENT_SALES');return;}
 // Lower medians avoid using an isolated premium as a resale target.
 // Older observations test stability and cannot raise the weekly anchor.
 const median7=anchor(recent),prior=local.filter(s=>s.time<now-7*DAY);
 const fortnight=prior.filter(s=>s.time>=now-14*DAY);
 const median14=historyDays>=14&&fortnight.length>=3?anchor([...fortnight,...recent]):null;
 const median30=historyDays===30&&prior.length>=3?anchor(local):null;
 const fair=Math.min(median7,anchor(last));
 const references=[median7,median14,median30,fortnight.length>=3&&anchor(fortnight),prior.length>=3&&anchor(prior)].filter(positive);
 if(fair<Math.max(...references)*.92||floor<fair*.85){explain?.('PRICE_DROP');return;}
 const base=down(Math.min(fair,floor-.01));
 const levels=[base];
 if(fallback){
  // Only test lower prices at which distinct instances actually changed
  // hands on this venue. Do not relax recency, separation or spread.
  const lower=recent.map(s=>down(s.price)).filter(p=>p<base&&p>=base*.92);
  levels.push(...[...new Set(lower)].sort((a,b)=>b-a));
 }
 let exit,exits;
 for(const candidate of levels){
  const demand=recent.filter(s=>s.price>=candidate&&s.price<=fair*1.15);
  if(qualified(demand.map(s=>s.time))&&demand.at(-1).time>=now-3*DAY){
   exit=candidate;exits=demand;break;
  }
 }
 if(!exits){explain?.('EXIT_DEMAND');return;}
 const lowerExit=exit<base;
 if((partial||lowerExit)&&cost.estimatedFees&&fallback?.paperOnly!==true){explain?.('UNKNOWN_ROUTE_COSTS');return;}

 // Increase the reserve on sparse books. Always size for one purchase,
 // including the configured costs and at least the existing 3% reserve.
 const crossCheck=book.asks.size<2;
 const minMargin=Math.max(1.5,exit*(partial ? .07 : lowerExit||crossCheck||exits.length<3 ? .05 : .04));
 const reserve=Math.max(BUY_FEE,cost.buyFee);
 const proceeds=exit*(1-cost.sellFee)-cost.transfer;
 const price=down(Math.min(cap,(balance-cost.transfer)/(1+reserve),floor-.5,
   (proceeds-minMargin)/(1+reserve)));
 const net=proceeds-price*(1+cost.buyFee);
 if(!positive(price)||price>cap||net+1e-9<minMargin||price*(1+reserve)+cost.transfer>balance+1e-9){explain?.('NET_MARGIN');return;}
 const entries=recent.filter(s=>s.price<=price);
 if(price<median7*(entries.length ? .5 : .75)){explain?.('LOW_CAP');return;}
 const pairs=hours=>subsequentDemand(entries,exits,cost.delayHours,hours);
 const hits24=pairs(24).length,matched=pairs(72),hits72=matched.length;
 const watch=!qualified(matched)||matched.at(-1)<now-3*DAY;
 const prices=recent.map(s=>s.price).sort((a,b)=>a-b);
 const secondLowest=prices[1];
 const spread=Math.max(...references)/fair-1;
 const peers=Array.isArray(context?.peerMedians)?context.peerMedians.filter(positive):[];
 const premium=peers.length>=2?anchor(week)/median(peers)-1:null;
 // Reward reachable entries and observed later demand. A large nominal
 // margin caused by an unreachable budget or cap earns no extra points.
 const score=down(10*Math.log2(1+hits72)+5*Math.log2(1+hits24)+
   3*Math.min(2,entries.length)+10*Math.min(1,price/secondLowest)-10+
   Math.min(exits.length,8)+Math.min(last.length,3)+2/book.asks.size-
   (crossCheck?2:0)-10*spread);
 return {mode:'limit',market,price,exit,net,...cost,minMargin,score,watch,crossCheck,
   ...(fallback?.paperOnly===true?{paperOnly:true}:{}),
   ...(fallback?{coverage:fallback.count,...(partial?{missingMarket:partial.missing}:{}),
     ...(partial||lowerExit?{fallbackMode:partial?(lowerExit?'partial-lower':'partial'):'lower',baseExit:base}:{})}:{}),
   ...replay(local,historyDays,price,exit,fair,cost.delayHours),
   fair,median7,median14,median30,spread,secondLowest,competition:book.asks.size,
   day:week.filter(s=>s.time>=now-DAY).length,week:week.length,routeWeek:recent.length,
   historyDays,month:historyDays===30?rows.length:null,entries:entries.length,demand:exits.length,hits24,hits72,
   modelSupply:context?.modelSupply??null,premium};
}

export function limitPick(target,history,market,{now=Date.now(),balance,cap,venue,allowWatch=true,fees=venueCosts(),context={},explain,fallback}={}){
 if(!validTarget(target)||target.paperOnly||target.value?.paperOnly)return {reason:'INVALID_VARIANT'};
 if(!positive(now)||!positive(balance)||!positive(cap)&&cap!==Infinity)return {reason:'INVALID_PRICE'};
 if(history?.ok!==true||history.complete!==true||!matchesLimitTarget(history,target)||!Array.isArray(history.valueSales)||
    ![7,14,30].includes(history.historyDays))return {reason:'EXACT_SALES_UNAVAILABLE'};
 const partial=fallback?.count===3?fallback:null;
 const books=readBooks(target,market,fees,partial);
 if(!books)return {reason:'EXACT_MARKET_UNAVAILABLE'};
 const historyDays=history.historyDays;
 const rows=limitSales(target,history.valueSales,now,historyDays);
 const week=rows.filter(s=>s.time>=now-7*DAY);
 if(week.length<3)return {reason:'INSUFFICIENT_UNIQUE_SALES'};
 const typical=anchor(week);
 if(week.filter(s=>s.price>=typical*.5&&s.price<=typical*1.5).length<3)return {reason:'INSUFFICIENT_UNIQUE_SALES'};
 const floor=Math.min(partial?partial.snapshot.floor:Infinity,...books.map(book=>book.floor));
 const options={now,balance,cap,historyDays,context,floor,explain,fallback,partial};
 const available=books.filter(book=>(venue===undefined||venue===book.name)&&depth(book,books,partial));
 if(!available.length)explain?.('DEPTH');
 const choices=available
   .map(book=>route(book,rows,week,options)).filter(Boolean)
   .sort((a,b)=>Number(a.watch)-Number(b.watch)||evidenceRank(b)-evidenceRank(a)||b.score-a.score||a.market.localeCompare(b.market));
 const value=choices[0];
 if(!value)return {reason:'NO_VERIFIED_VENUE'};
 if(value.watch&&allowWatch!==true)return {reason:'NO_REPEATED_FOLLOW_THROUGH'};
 return {ceiling:value.price,value};
}
