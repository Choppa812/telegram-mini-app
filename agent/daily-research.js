import { researchText, startResearch } from './portfolio-research.js';
import {pendingReserves} from './automatic.js';

const moscowDay = date => new Intl.DateTimeFormat('en-CA',{
 timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit',
}).format(date);

export async function dailyResearchStatus(store, now = new Date()) {
 const day = moscowDay(now);
 const [run, paused, daily, active] = await Promise.all([
  store.getResearchRun(), store.isPaused(), store.getDayReport(day), store.getActiveResearchPlan(),
 ]);
 const lines = [researchText(run,{offerConfirmation:!paused&&(!active?.id||active.id!==run?.id)})];
 if(paused) lines.push('Автонастройка на паузе. Плановый поиск приостановлен.');
 else if(active?.status === 'blocked') lines.push('Прежнее применение остановлено. Новый анализ доступен. Для замены нужен код свежего плана. /positions — фактические слоты.');
 else if(active?.status === 'applying') lines.push('Идёт применение подтверждённого плана. /applystatus — состояние.');
 else if(run?.scheduledDay !== day && daily?.status !== 'completed') {
  lines.push('Сегодняшний поиск ждёт успешной штатной проверки Vercel.');
 }
 if(run?.progressAt && ['running','discovering'].includes(run.status)) {
  lines.push(`Последний сохранённый шаг: ${new Date(run.progressAt).toISOString()}.`);
 }
 return lines.join('\n');
}

// Wait for the previous plan's live reserve queue to settle before taking
// the inventory snapshot. Only the scheduled policy may publish afterwards.
export async function dailyResearch({store,key,send,enqueue,now=new Date(),start=startResearch}){
 if(await store.isPaused())return {status:'paused'};
 if(!key)throw Error('SATELLITE_CONFIGURATION_MISSING');
 const day=moscowDay(now);
 const daily=await store.getDayReport(day);
 if(daily?.status!=='completed' && (await store.getActiveResearchPlan())?.status!=='blocked') {
  return {status:'waiting_for_daily_check'};
 }
 const current=await store.getActiveResearchPlan?.();
 if(pendingReserves(current,now.getTime())||current?.status==='applying'){
  if(enqueue)await enqueue('catalog-scan',{kind:'after-daily-research',day},
   {delaySeconds:300,retentionSeconds:21600,idempotencyKey:'wait-research:'+day+':'+Math.floor(now.getTime()/300000)});
  return {status:'waiting_for_orders'};
 }
 const result=await start({store,key,send,enqueue,all:true,scheduledDay:day});
 return typeof result==='string'?{status:'running'}:result;
}
