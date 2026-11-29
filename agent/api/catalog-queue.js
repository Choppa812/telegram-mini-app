import { processResearchApply } from '../research-apply.js';
import { processBuyChances } from '../buy-chances.js';
import { processResearchStep } from '../portfolio-research.js';
import { QueueClient,send as enqueue } from '@vercel/queue';
import { runtime } from '../runtime.js';
import { processCatalogStep } from '../catalog-step.js';
const queue=new QueueClient();
export default queue.handleNodeCallback(async message=>{
 if(message.kind==='buy-chances'){
  await processBuyChances(message,{...runtime(),enqueue,key:process.env.GIFT_SATELLITE_API_KEY});
  return;
 }
 await (message.kind==='research-apply'?processResearchApply:message.kind==='research'?processResearchStep:processCatalogStep)(message,{...runtime(),enqueue,key:process.env.GIFT_SATELLITE_API_KEY});
},{visibilityTimeoutSeconds:330});
