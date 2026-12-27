// Diagnostic counts for the owner's existing private dashboard. No names,
// model identifiers, orders, balances, prices, user IDs or realized P&L.
import {isPartialFree,samePartialSlot} from './partial-plan.js';
import {sameGift} from './apply-status.js';
const count=n=>Number.isSafeInteger(n)&&n>=0?n:null;
const allowedErrors=new Set(['PAGE_LIMIT_REACHED','INVALID_CATALOG','CATALOG_CHANGED','READ_FAILED','READ_TIMEOUT','INVALID_ATTRIBUTES','INVALID_HISTORY','UNSORTED_HISTORY','MISSING_SALE_ID','READ_HTTP_401','READ_HTTP_403','READ_HTTP_404','READ_HTTP_429','READ_HTTP_500','READ_HTTP_502','READ_HTTP_503','READ_HTTP_504']);
export function auditVacancies(run,plan){
 const result={};
 const rules=new Map((plan?.rows??[]).map(r=>[r.subscriptionId,r]));
 for(const s of run.slots??[]){
  if(s.portalsAutobuy!==false)continue;
  const r=rules.get(s._id);
  const key=!isPartialFree(s)?'filtered':!r?'unmapped':!r.partialSkipped?'noDisable':
   r.vacant?(samePartialSlot(s,r.vacant)?'exact':'changed'):
   samePartialSlot(s,r.replaces)?'untouched':!r.partialPrice?'noPrice':
   !sameGift(s,r)?'otherGift':s.portalsAutobuyQuantity!==0?'quantity':
   [s.autobuyMrkt,s.autobuyTg,s.autobuyPortals].some(f=>f!==false)?'venue':
   Number(s.portalsAutobuyMaxPrice)===r.partialPrice?'legacy':
   s.portalsAutobuyMaxPrice===0?'zeroCap':s.portalsAutobuyMaxPrice==null?'emptyCap':'otherCap';
  result[key]=(result[key]??0)+1;
 }
 return result;
}
const counters=b=>b?{
 opened:count(b.open?.length),closed:count(b.closed),
 trades:count(b.observations?.sales),inRange:count(b.observations?.inLimit),
 repriced:count(b.observations?.cuts),crossed:count(b.observations?.cutEntries)
}:null;

export async function inspectBackground(store,run,now=Date.now(),log=console.info){
 if(!store.getPaper||!run?.automatic||!run?.finishedAt)return;
 try{
  const [paper,job,plan]=await Promise.all([store.getPaper(),store.getPaperJob?.(),store.getActiveResearchPlan?.()]);
  const rows=run.coverage??[];
  const unsettled=rows.filter(c=>!c.complete&&!c.excludedBlack);
  const recent=paper&&paper.lastAt>=run.finishedAt;
  const stats={
   catalog:[count(rows.length),count(unsettled.length)],limited:unsettled.filter(c=>c.error==='PAGE_LIMIT_REACHED').length,
   excluded:rows.filter(c=>c.excludedBlack).length,attributes:unsettled.slice(0,4).map(c=>[count(c.dictionary),c.hasExactBlack===true?1:c.hasExactBlack===false?0:null]),
   pages:unsettled.slice(0,4).map(c=>count(c.pages)),groups:rows.filter(c=>c.partitionModels).map(c=>count(c.partitionModels)).slice(0,4),
   gaps:unsettled.slice(0,5).map(c=>allowedErrors.has(c.error)||/^READ_HTTP_\d{3}$/.test(c.error)?c.error:'other'),vacancies:auditVacancies(run,plan),
   paperTotal:count(paper?.universe?.total),paperComplete:count(paper?.universe?.complete),
   examined:count(run.candidates?.length),screened:count(run.screened),eligible:count(run.qualified?.length),
   noEntry:count(run.demandStats?.noEntry),poorExit:count(run.demandStats?.poorExit),noPair:count(run.demandStats?.noPair),
   rechecked:count(run.repriced),free:count(run.autoFree?.length),
   paper:{rounds:count(paper?.iterations),ageMinutes:count(Math.floor((now-paper?.lastAt)/60000)),
    recent:!!recent,running:!!job&&!job.failed,failed:!!job?.failed,complete:count(paper?.coverage?.checked),
    total:count(paper?.coverage?.total),lower:count(paper?.comparison?.lower),partial:count(paper?.comparison?.partial),
    current:counters(paper?.baseline),experiment:counters(paper?.proposed)}
  };
  log('Black review '+JSON.stringify(stats));
 }catch{ /* Diagnostic availability never gates the dashboard or a bid. */ }
}

export function recordDemand(run){
 const stats={noEntry:0,poorExit:0,noPair:0,other:0};
 for(const r of run.qualified){
  if(r.weekly?.confirmed)continue;
  const reason=r.weekly?.reason;
  if(['noEntry','poorExit','noPair'].includes(reason))stats[reason]++;
  else stats.other++;
 }
 run.demandStats=stats;
}

export function demandText(run){
 const s=run.demandStats;
 if(!s||!run.screened||run.qualified?.length)return null;
 return [s.noEntry?'Без входа в лимите '+s.noEntry:null,
   s.poorExit?'Слабый спрос по цели '+s.poorExit:null,s.noPair?'Без последующей продажи '+s.noPair:null]
  .filter(Boolean).join(' · ')||null;
}
