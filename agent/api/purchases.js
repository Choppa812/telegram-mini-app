import { runtime, sameSecret } from '../runtime.js';
import { syncPurchases } from '../trades.js';
import { send as enqueue } from '@vercel/queue';
import { startPaper } from '../paper-runner.js';

export default async function handler(req,res) {
  if(req.method!=='GET')return res.status(405).end();
  if(!process.env.CRON_SECRET||!sameSecret(req.headers.authorization,`Bearer ${process.env.CRON_SECRET}`))return res.status(401).end();
  try {
    const deps={...runtime(),key:process.env.GIFT_SATELLITE_API_KEY};
    const [journal]=await Promise.allSettled([
      syncPurchases(deps),
      startPaper({...deps,enqueue,source:'timer'}).catch(()=>console.warn('Paper comparison deferred on timer')),
    ]);
    if(journal.status==='rejected')throw journal.reason;
    const result=journal.value;
    return res.status(200).json({ok:true,...result});
  } catch(error) {
    console.warn('Purchase journal sync failed', /^[A-Z_]{3,48}$/.test(error?.message??'')?error.message:'UNEXPECTED_ERROR');
    return res.status(503).json({ok:false});
  }
}
