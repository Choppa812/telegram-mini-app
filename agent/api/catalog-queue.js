import { processResearchApply } from '../research-apply.js';
import {processReserve} from '../reserve-apply.js';
import { processBuyChances } from '../buy-chances.js';
import { checkDailySlots } from '../daily-slots.js';
import { dailyResearch } from '../daily-research.js';
import { processResearchStep } from '../portfolio-research.js';
import { QueueClient,send as enqueue } from '@vercel/queue';
import { runtime } from '../runtime.js';
import {reviewContext} from '../refill.js';
import { processCatalogStep } from '../catalog-step.js';
import { startPaper, processPaperStep } from '../paper-runner.js';
const queue=new QueueClient();
export default queue.handleNodeCallback(async message=>{
 const deps=reviewContext({...runtime(),enqueue,key:process.env.GIFT_SATELLITE_API_KEY},message);
 if(!deps)return;
 if(message.reviewTag&&(await deps.store.isPaused()||!await deps.store.isAutopilotEnabled()))return;
 if(message.kind==='after-daily-research'){
  const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  if(day===message.day)await dailyResearch(deps);
  return;
 }
 if(message.kind==='daily-slots'){
  const result=await checkDailySlots({message,...deps,notifyOnError:message.notifyOnError});
  if((result.status==='completed'||result.duplicate)&&(message.reviewTag||new Date().getUTCHours()>=16)){
   await deps.enqueue('catalog-scan',{kind:'after-daily-research',day:message.day},{idempotencyKey:'after-daily:'+message.day,retentionSeconds:86400});
  }
  if(result.retryable && !message.notifyOnError)throw Error('DAILY_CHECK_RETRY');
  return;
 }
 if(message.kind==='buy-chances'){
  await processBuyChances(message,{...runtime(),enqueue,key:process.env.GIFT_SATELLITE_API_KEY});
  return;
 }
 if(message.kind==='reserve-check')return processReserve(message,deps);
 if(message.kind==='paper')return processPaperStep(message,deps);
 if(message.kind==='research'){
  const status=await processResearchStep(message,deps);
  if(['completed','insufficient'].includes(status)){
   // A narrow repair is not another full scan.
   try{
    const completed=await deps.store.getResearchRun();
    if(completed?.id===message.run&&!completed.retryIndices)await startPaper({...deps,source:'research'});
   }catch{console.warn('Paper comparison deferred after research');}
  }
  return;
 }
 await (message.kind==='research-apply'?processResearchApply:processCatalogStep)(message,deps);
},{visibilityTimeoutSeconds:330});
