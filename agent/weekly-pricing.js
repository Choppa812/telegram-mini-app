// Production quotes use the lowest current ask across all four books.
// Price volatility is measured on the last week of distinct Black gifts.
import {limitSales,matchesLimitTarget,readBooks} from './limit-value.js';
import {LISTING_MARKETS} from './cross.js';
import {marketName} from './opportunities.js';
import {supportsVenue} from './value-policy.js';
const DOWN=n=>Math.floor((n+1e-10)*100)/100;
const HOUR=3600000;
const positive=n=>Number.isFinite(n)&&n>0;
const percentile=(sorted,p)=>{
 const x=(sorted.length-1)*p,i=Math.floor(x);
 return sorted[i]+(x-i)*(sorted[Math.ceil(x)]-sorted[i]);
};

// Use the cheapest simultaneous listing of each identifiable gift. The
// entire distribution informs risk, but an expensive listing can never
// replace a completed sale or lift the cap above the cheapest ask.
function combinedAsks(row,market,floor){
 const books=readBooks(row,market,{},null,true);
 if(!books)return null;
 const asks=new Map();
 for(const book of books)for(const [number,price] of book.asks)
  asks.set(number,Math.min(price,asks.get(number)??Infinity));
 const prices=[...asks.values()].sort((a,b)=>a-b);
 if(prices[0]!==floor)return null;
 const askQ1=percentile(prices,.25),askMedian=percentile(prices,.5);
 const askSpread=(percentile(prices,.75)-askQ1)/askMedian;
 const competition=prices.filter(price=>price<=floor*1.08+1e-9).length;
 return {askCount:prices.length,askMedian,askQ1,askSpread,competition};
}

export function weeklyLimit(row,history,market,now,allMarkets=false){
 if(!history?.ok||!history.complete||![7,14,30].includes(history.historyDays)||!Array.isArray(history.valueSales)||
    allMarkets===true&&!matchesLimitTarget(history,row))
  return {error:'EXACT_SALES_UNAVAILABLE'};
 if(!market?.ok||market.collection!==row.collection||market.model!==row.model||
    market.backdrop!=='Black'||row.backdrop!=='Black'||!Array.isArray(market.rows)||market.rows.length!==LISTING_MARKETS.length||
    !LISTING_MARKETS.every(name=>market.rows.some(r=>marketName(r?.market)===marketName(name)&&!r.error&&
     Number.isFinite(r.observedAt)&&now>=r.observedAt&&now-r.observedAt<=120000&&
     Number.isSafeInteger(r.count)&&(r.count>0?positive(r.floor):r.count===0&&r.floor===null))))
  return {error:'EXACT_MARKET_UNAVAILABLE'};
 const floors=market.rows.map(b=>b.floor).filter(positive);
 if(!floors.length)return {error:'EXACT_MARKET_EMPTY'};
 const floor=Math.min(...floors);
 const supply=allMarkets===true?combinedAsks(row,market,floor):null;
 if(allMarkets===true&&!supply)return {error:'EXACT_MARKET_UNAVAILABLE'};
 const sales=limitSales(row,history.valueSales,now,7,allMarkets);
 if(sales.length<3)return {error:'INSUFFICIENT_UNIQUE_SALES'};
 const prices=sales.map(s=>s.price).sort((a,b)=>a-b);
 const q1=percentile(prices,.25),median=percentile(prices,.5);
 const salesSpread=(percentile(prices,.75)-q1)/median;
 const spread=supply?Math.max(salesSpread,supply.askSpread,1-floor/supply.askMedian):salesSpread;
 const recent=sales.filter(s=>now-s.time<=72*HOUR).map(s=>s.price).sort((a,b)=>a-b);
 const recentMedian=recent.length>=2?percentile(recent,.5):median;
 const decline=Math.max(0,1-recentMedian/median);
 const discount=(spread>=.20||decline>=.10) ? .15 :
   (spread>=.08||decline>=.04||sales.length<8) ? .10 : .08;
 const anchor=discount===.15?q1:median;
 const cap=DOWN(Math.min(floor,anchor,recentMedian)*(1-discount));
 return {floor,discount,cap,q1,median,spread,sales,...supply};
}

// Require a reachable entry AND independent evidence that buyers subsequently
// paid the target. "Watch" cannot by itself authorize an order.
function demandResult(rule,value,price,now){
 if(!rule||rule.error||!positive(price)||price>rule.cap||!supportsVenue(value?.market)||
    !positive(value.exit)||value.paperOnly||!(value.net>=1.5-1e-8)||
    ![value.transfer,value.buyFee,value.sellFee,value.delayHours].every(v=>Number.isFinite(v)&&v>=0)||
    value.delayHours>=72||value.exit*(1-value.sellFee)-value.transfer-price*(1+Math.max(.03,value.buyFee))+1e-8<Math.max(1.5,value.minMargin??0))return 'invalid';
 const local=rule.sales.filter(s=>s.market===value.market);
 const entries=local.filter(s=>s.price<=price&&s.price>=.5*rule.median);
 const exits=local.filter(s=>s.price>=value.exit&&s.price<=value.exit*1.15);
 if(!entries.length)return 'noEntry';
 if(exits.length<2||exits.at(-1).time-exits[0].time<18*HOUR||now-exits.at(-1).time>72*HOUR)return 'poorExit';
 return entries.some(e=>exits.some(x=>x.time>e.time&&x.time-e.time>=value.delayHours*HOUR&&x.time-e.time<=72*HOUR))?'confirmed':'noPair';
}

export function provenDemand(rule,value,price,now){
 return demandResult(rule,value,price,now)==='confirmed';
}

export function evidenceSummary(rule,pick,now){
 if(!pick?.value||rule?.error)return null;
 const {discount,floor,median,cap}=rule;
 const reason=demandResult(rule,pick.value,pick.ceiling,now);
 return {discount,floor,median,cap,confirmed:reason==='confirmed',reason};
}
