// An extra authenticated review must not consume the scheduled evening run.
// Only daily progress and its success marker have a separate namespace.
// Trading locks, pause, live orders and all confirmed plans remain shared.
import {pendingReserves} from './automatic.js';
import {checkDailySlots} from './daily-slots.js';
const tag='all-markets-20261228';
const start=Date.parse('2026-12-28T05:00:00Z');
const hour=3600000;
const scopedKinds=['daily-slots','after-daily-research','research'];
export function reviewContext(context,message,now=Date.now()){
 if(!message.reviewTag)return context;
 if(message.reviewTag!==tag||!scopedKinds.includes(message.kind)||now<start||now>=start+4*hour)return null;
 const store={...context.store,reviewTag:tag};
 for(const fn of ['claimDay','releaseDay','finishDay','getDailySlots','saveDailySlots','getDayReport','saveDayReport']){
  store[fn]=(day,...args)=>context.store[fn](tag+':'+day,...args);
 }
 const enqueue=(topic,m,opts)=>scopedKinds.includes(m.kind)?
  context.enqueue(topic,{...m,reviewTag:tag},{...opts,idempotencyKey:tag+':'+opts.idempotencyKey}):
  context.enqueue(topic,m,opts);
 return {...context,store,enqueue};
}
export async function reviewOnce(context,now=Date.now(),run=checkDailySlots){
 if(now<start||now>=start+hour)return {status:'outside_window'};
 const {store,key}=context;
 if(!key||!store.allMarkets||!store.marketBased||await store.isPaused()||!await store.isAutopilotEnabled())return {status:'inactive'};
 const [plan,prior]=await Promise.all([store.getActiveResearchPlan(),store.getResearchRun()]);
 if(!plan?.partial||plan.status!=='completed'||plan.inFlight!=null||plan.reservePolicy?.hold||
    plan.rows?.some(r=>r.pendingMarketPrice!=null||r.pendingVenue!=null)||
    plan.reservePolicy?.pendingWrite||pendingReserves(plan,now)||['running','discovering'].includes(prior?.status))
  return {status:'busy'};
 const deps=reviewContext(context,{kind:'daily-slots',reviewTag:tag},now);
 if(await deps.store.getDayReport('2026-12-28'))return {status:'already_completed'};
 return run({...deps,now:new Date(now)});
}
