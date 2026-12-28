// Read-only tie-breaker. Current resale demand and prior price stability are
// independent of our bid, the former slot cap, and competing auto-buyers.
// Never use this score as authorization, a price, or a probability of sale.
import {limitSales} from './limit-value.js';
import {supportsVenue} from './value-policy.js';
import {marketName} from './opportunities.js';

const HOUR=3600000,DAY=24*HOUR;
const prices=rows=>rows.map(s=>s.price).sort((a,b)=>a-b);
const quantile=(sorted,p)=>{
 const x=(sorted.length-1)*p,i=Math.floor(x);
 return sorted[i]+(x-i)*(sorted[Math.ceil(x)]-sorted[i]);
};
const median=rows=>quantile(prices(rows),.5);
const key=s=>typeof s==='string'?s.normalize('NFKC').toLowerCase().replace(/[\s\p{Pd}'’]/gu,''):'';

// Count independent 24-hour periods, not midnight boundaries or bursts
// of listings for the same collectible.
function independentDays(rows){
 let next=-Infinity,days=0;
 for(const {time} of rows)if(time>=next){days++;next=time+DAY;}
 return days;
}

export function historyDepthEvidence(target,history,{now=Date.now(),venue,exit}={}){
 const market=marketName(venue),historyDays=history?.historyDays;
 const allMarkets=market==='all4';
 if(target?.backdrop!=='Black'||!key(target.collection)||typeof target.model!=='string'||!target.model.trim()||
    !allMarkets&&(!supportsVenue(market)||target.venue!=null&&marketName(target.venue)!==market)||
    !Number.isSafeInteger(now)||now<=0||!Number.isFinite(exit)||exit<=0||
    !history?.ok||!history.complete||![14,30].includes(historyDays)||!Array.isArray(history.valueSales)||
    [history.collection,history.collectionName].some(n=>n!=null&&key(n)!==key(target.collection))||
    [history.model,history.modelName].some(n=>n!=null&&n!==target.model)||
    [history.backdrop,history.backdropName].some(n=>n!=null&&n!=='Black'))return null;

 // A request-level exact filter may supply absent attributes. Explicitly
 // conflicting sales are removed by limitSales before serial de-duplication.
 const source=history.valueSales.filter(s=>s&&
  (s.collectionName??s.collection??history.collection??history.collectionName)!=null&&
  (s.modelName??s.model??history.model??history.modelName)!=null&&
  (s.backdropName??s.backdrop??history.backdrop??history.backdropName)!=null);
 const sales=limitSales(target,source,now,historyDays,allMarkets);
 const local=allMarkets?sales:sales.filter(s=>s.market===market);
 const fortnight=local.filter(s=>s.time>=now-14*DAY);
 const week=fortnight.filter(s=>s.time>=now-7*DAY);
 const recent=week.filter(s=>s.time>=now-3*DAY);
 const previous=fortnight.filter(s=>s.time<now-7*DAY);
 if(local.length<8||previous.length<3||week.length<2||!recent.length)return null;

 const older=local.filter(s=>s.time<now-14*DAY);
 const median14=median(fortnight),median30=historyDays===30?median(local):null;
 const weekMedian=median(week),recentMedian=median(recent);
 // Check the earlier periods separately so a recent drop cannot disappear
 // into a pooled median. Include prior premiums in the decline check.
 const reference=Math.max(median(previous),weekMedian,median14,median30??0,older.length>=3?median(older):0);
 const decline=Math.max(0,1-Math.min(weekMedian,recentMedian)/reference);
 const sorted=prices(local);
 const spread=(quantile(sorted,.75)-quantile(sorted,.25))/quantile(sorted,.5);
 const stable=decline<=.08+1e-10&&spread<.20;
 const exits=local.filter(s=>s.price>=exit&&s.price<=1.15*exit);
 const current=exits.filter(s=>s.time>=now-7*DAY);
 const weekExits=current.length,recentExits=current.filter(s=>s.time>=now-3*DAY).length;
 const demandDays=independentDays(exits);
 const recurring=weekExits>=2&&recentExits>0&&current.at(-1).time-current[0].time>=18*HOUR;
 // Use fractions of days and actual sales with a small-sample penalty.
 // Extra history cannot turn stale or weak current demand into a bonus.
 const support=(demandDays/historyDays+weekExits/(week.length+2)+recentExits/(recent.length+2))/3;
 const score=!stable?-Math.min(1,Math.max(decline,spread)):recurring?support/(1+spread):0;
 return {historyDays,market,count14:fortnight.length,count30:historyDays===30?local.length:null,
  median14,median30,weekSales:week.length,weekMedian,recentSales:recent.length,recentMedian,
  weekExits,recentExits,demandDays,spread,decline,stable,score};
}
