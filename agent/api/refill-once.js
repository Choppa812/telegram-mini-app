import {send as enqueue} from '@vercel/queue';
import {runtime,sameSecret} from '../runtime.js';
import {reviewOnce} from '../refill.js';
export default async function handler(req,res){
 if(req.method!=='GET')return res.status(405).end();
 if(!process.env.CRON_SECRET||!sameSecret(req.headers.authorization,'Bearer '+process.env.CRON_SECRET))
  return res.status(401).end();
 try{
  const result=await reviewOnce({...runtime(),enqueue,key:process.env.GIFT_SATELLITE_API_KEY});
  console.info('Black extra review',result.status);
  return res.status(result.retryable?503:200).json({status:result.status});
 }catch{return res.status(503).json({ok:false});}
}
