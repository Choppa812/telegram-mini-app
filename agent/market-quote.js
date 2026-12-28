// Calculate from sales first. No existing subscription price or historical
// fill at our bid is an input to the market price or the ranking.
import {allMarketCosts,readBooks,depth} from './limit-value.js';
import {venueCosts} from './value-policy.js';
import {weeklyLimit} from './weekly-pricing.js';
import {historyDepthEvidence} from './history-depth.js';
import {itemPriceForLimit,liquidReturn} from './pool-evidence.js';

const hour=3600000;
const down=x=>Math.floor((x+1e-10)*100)/100;
const median=rows=>{
 const sorted=rows.map(s=>s.price).sort((a,b)=>a-b);
 const i=Math.floor(sorted.length/2);
 return sorted.length%2?sorted[i]:(sorted[i-1]+sorted[i])/2;
};
const day=t=>Math.floor((t+3*hour)/(24*hour));
const positive=x=>Number.isFinite(x)&&x>0;

export function marketQuote(target,history,market,{now=Date.now(),marketNow=Date.now(),balance,venue,
  fees=venueCosts(),executionCap=Infinity,allMarkets=false}={}){
 if(!positive(balance)||!positive(now)||!positive(marketNow)||target?.paperOnly||target?.value?.paperOnly||target?.backdrop!=='Black'||
    [history?.model,history?.modelName].some(x=>x!=null&&x!==target.model)||
    [history?.backdrop,history?.backdropName].some(x=>x!=null&&x!=='Black')||
    !(executionCap===Infinity||positive(executionCap)))return {reason:'INVALID_VALUE_TARGET'};
 const pooled=allMarkets===true;
 const rule=weeklyLimit(target,history,market,marketNow,pooled);
 if(rule.error)return {reason:rule.error};
 const week=rule.sales,dayCount=week.filter(s=>now-s.time<=24*hour).length;
 const routes=[];
 if(pooled){
  const cost=allMarketCosts(fees);
  if(!cost)return {reason:'UNKNOWN_ROUTE_COSTS'};
  if(rule.competition<2)return {reason:'NO_VERIFIED_VENUE'};
  routes.push({name:'all4',cost,competition:rule.competition,local:week});
 }else{
  const books=readBooks(target,market,fees,null);
  if(!books)return {reason:'EXACT_MARKET_UNAVAILABLE'};
  for(const book of books){
   if(venue&&venue!==book.name||!depth(book,books,null))continue;
   routes.push({name:book.name,cost:book.cost,competition:book.asks.size,local:week.filter(s=>s.market===book.name)});
  }
 }
 const offers=[];
 for(const {name,cost,competition,local} of routes){
  const recent=local.filter(s=>s.time>=now-72*hour);
  if(local.length<2||!recent.length)continue;
  const days=new Set(local.map(s=>day(s.time))).size;
  if(days<2)continue;
  const median7=median(local),recentMedian=median(recent);
  if(recent.length>=2&&recentMedian<.90*median7)continue;
  const fair=Math.min(rule.median,median7,recentMedian,rule.floor-.01);
  if(!positive(fair)||fair<.85*median7||fair<.80*rule.median)continue;
  // The chosen scope must have two sales on separate occasions and
  // a recent buyer. A high isolated trade cannot set the exit.
  const comparable=local.filter(s=>s.price>=fair*.92&&s.price<=fair*1.15);
  const levels=[down(fair),...new Set(comparable.map(s=>down(s.price)).filter(p=>p<fair).sort((a,b)=>b-a))];
  let exit,exits;
  for(const price of levels){
   const paid=comparable.filter(s=>s.price>=price&&s.price<=price*1.15);
   if(paid.length>=2&&paid.at(-1).time-paid[0].time>=18*hour&&now-paid.at(-1).time<=72*hour){
    exit=price;exits=paid;break;
   }
  }
  if(!exit)continue;
  const recentExits=exits.filter(s=>s.time>=now-72*hour).length;
  const deep=historyDepthEvidence(target,history,{now,venue:name,exit});
  if(deep&&deep.decline>.10)continue;
  // A thin local sample needs independent corroboration on the same
  // combination, never an additional listing or another print of the same ID.
  if(local.length===2&&!week.some(s=>s.market!==name&&s.price>=exit*.90&&s.price<=exit*1.15))continue;
  const requiredReturn=liquidReturn(rule.discount,week.length,local.length,days,recentExits);
  const buyFee=Math.max(.03,cost.buyFee);
  const proceeds=exit*(1-cost.sellFee),minMargin=1.5;
  // The four-market subscription accepts the total payable, including
  // service and delivery. Convert to an item price only for entry evidence.
  // Legacy single-market plans still specify an item price.
  const maxCost=Math.min(balance,proceeds/(1+requiredReturn),proceeds-minMargin);
  const maxPrice=pooled?maxCost:(maxCost-cost.transfer)/(1+buyFee);
  const price=down(Math.min(executionCap,rule.cap,rule.floor-.5,maxPrice));
  const itemPrice=pooled?itemPriceForLimit(price,cost):price;
  const total=pooled?price:price*(1+buyFee)+cost.transfer,net=proceeds-total;
  if(!positive(itemPrice)||itemPrice<.75*fair||total>balance+1e-8||net+1e-8<Math.max(minMargin,total*requiredReturn))continue;
  const score=Math.log2(1+local.length)*4+2*days+recentExits*2+Math.min(exits.length,8)-
    rule.spread*8+(deep?.score??0);
  const proof={kind:'liquid',confirmed:true,market:name,price,exit,volume:week.length,days,
   median:rule.median,weekExits:exits.length,recentExits,requiredReturn};
  const value={mode:'limit',watch:true,...cost,buyFee,market:name,price,exit,net,minMargin,
   fair,median7,historyDays:history.historyDays,day:dayCount,week:week.length,routeWeek:local.length,
   demand:exits.length,score,spread:rule.spread,competition,crossCheck:competition<2,
   ...(pooled?{allIn:true,itemPrice,askCount:rule.askCount,askMedian:rule.askMedian,askQ1:rule.askQ1,askSpread:rule.askSpread}:{}),
   entries:local.filter(s=>s.price<=itemPrice).length,requiredReturn,roi:net/total,coverage:4,
   ...(deep?{depthScore:deep.score,median14:deep.median14,median30:deep.median30}:{})};
  const weekly={discount:rule.discount,median:rule.median,cap:rule.cap,floor:rule.floor,confirmed:true,proof};
  offers.push({ceiling:price,value,weekly});
 }
 return offers.sort((a,b)=>b.value.score-a.value.score||a.value.price-b.value.price)[0]??{reason:'NO_VERIFIED_VENUE'};
}
