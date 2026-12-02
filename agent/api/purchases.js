import { runtime, sameSecret } from '../runtime.js';
import { syncPurchases } from '../trades.js';

export default async function handler(req,res) {
  if(req.method!=='GET')return res.status(405).end();
  if(!process.env.CRON_SECRET||!sameSecret(req.headers.authorization,`Bearer ${process.env.CRON_SECRET}`))return res.status(401).end();
  try {
    const result=await syncPurchases({...runtime(),key:process.env.GIFT_SATELLITE_API_KEY});
    return res.status(200).json({ok:true,...result});
  } catch(error) {
    console.warn('Purchase journal sync failed', /^[A-Z_]{3,48}$/.test(error?.message??'')?error.message:'UNEXPECTED_ERROR');
    return res.status(503).json({ok:false});
  }
}
