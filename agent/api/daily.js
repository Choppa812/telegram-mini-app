import { send as enqueue } from '@vercel/queue';
import { checkDailySlots } from '../daily-slots.js';
import { runtime, sameSecret } from '../runtime.js';

export function createDailyHandler({notifyOnError=false}={}) {
  return async function handler(req,res) {
    if(req.method!=='GET')return res.status(405).end();
    if(!process.env.CRON_SECRET || !sameSecret(req.headers.authorization,'Bearer '+process.env.CRON_SECRET))return res.status(401).end();
    try {
      const result=await checkDailySlots({...runtime(),enqueue,key:process.env.GIFT_SATELLITE_API_KEY,notifyOnError});
      return res.status(result.retryable?503:200).json({ok:!result.retryable,status:result.status,duplicate:Boolean(result.duplicate)});
    } catch {
      return res.status(503).json({ok:false});
    }
  };
}
export default createDailyHandler();
