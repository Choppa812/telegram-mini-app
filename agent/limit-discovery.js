import { BUY_FEE, BUY_MARKETS } from './opportunities.js';
import { limitSales,allMarketCosts } from './limit-value.js';

const HOUR=3600000, DAY=24*HOUR;
const positive=n=>Number.isFinite(n)&&n>0;
const validName=name=>typeof name==='string'&&name.trim()&&/^[^\p{C}\\/]{1,80}$/u.test(name);

// Keep only summaries of completed sales. A gift resold on another venue
// counts once, on its latest venue, using the same rules as final valuation.
export function limitEvidence(target,items,now,allMarkets=false){
  if(target.backdrop!=='Black'||!validName(target.collection)||!validName(target.model))return [];
  const sales=limitSales(target,items,now,7,allMarkets);
  if(sales.length<3)return [];
  return (allMarkets?['all']:Object.keys(BUY_MARKETS)).flatMap(market=>{
    const local=allMarkets?sales:sales.filter(s=>s.market===market);
    if(!local.length)return [];
    const prices=local.map(s=>s.price).sort((a,b)=>a-b);
    return [{market,week:local.length,day:local.filter(s=>s.time>=now-DAY).length,
      first:local[0].time,latest:local.at(-1).time,low:prices[0],median:prices[Math.floor((prices.length-1)/2)]}];
  });
}

function priority(evidence,balance,now,fees,allMarkets){
  if(!Array.isArray(evidence))return 0;
  const seen=new Set();
  let total=0,best=0;
  for(const s of evidence){
    if(!s||(allMarkets?s.market!=='all':!Object.hasOwn(BUY_MARKETS,s.market))||seen.has(s.market)||
      !Number.isSafeInteger(s.week)||s.week<1||!Number.isSafeInteger(s.day)||s.day<0||s.day>s.week||
      !Number.isFinite(s.first)||!Number.isFinite(s.latest)||s.first<now-7*DAY||s.latest>now||s.first>s.latest||
      !positive(s.low)||!positive(s.median)||s.low>s.median)continue;
    seen.add(s.market);
    const cost=allMarkets?allMarketCosts(fees):fees?.[s.market]??{};
    if(!cost)continue;
    const {blocked,buyFee=BUY_FEE,transfer=0,sellFee=.02,delayHours=0}=cost;
    if(blocked||![buyFee,transfer,sellFee,delayHours].every(n=>Number.isFinite(n)&&n>=0)||
      buyFee>=1||sellFee>=1||delayHours>=72)continue;
    total+=s.week;
    if(s.week<2||s.latest-s.first<18*HOUR||s.latest<now-3*DAY)continue;
    const budget=Math.floor(((balance-transfer)/(1+Math.max(BUY_FEE,buyFee))+1e-10)*100)/100;
    // Test affordability only. The exact book, net proceeds, demand and
    // a fresh balance must all be checked again before suggesting a price.
    const minimum=Math.max(.5*s.median,Math.min(s.low,.75*s.median));
    if(budget+1e-9<minimum)continue;
    const liquidity=Math.log2(1+s.week)+Math.log2(1+s.day);
    const freshness=1-(now-s.latest)/(7*DAY);
    best=Math.max(best,liquidity*freshness*Math.min(1,budget/s.median));
  }
  return total>=3?best:0;
}

// Return names for detailed research only, never a quote or a slot change.
export function limitCandidates(row,balance,now=Date.now(),fees={},allMarkets=false){
  if(row?.complete!==true||!validName(row.collection)||!Array.isArray(row.combinations)||
     !positive(balance)||!Number.isFinite(now))return [];
  const candidates=new Map();
  for(const c of row.combinations){
    if(c?.backdrop!=='Black'||!validName(c.model))continue;
    const limitPriority=priority(c.limitEvidence,balance,now,fees,allMarkets);
    if(limitPriority>(candidates.get(c.model)?.limitPriority??0))
      candidates.set(c.model,{collection:row.collection,model:c.model,backdrop:'Black',limitPriority});
  }
  return [...candidates.values()].sort((a,b)=>b.limitPriority-a.limitPriority||a.model.localeCompare(b.model));
}
