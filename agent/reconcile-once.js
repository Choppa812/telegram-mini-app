// Temporary, authenticated recovery for the single already approved legacy
// checkpoint. No request parameters, new plans, or other failures are eligible.
import {createHash,verify} from 'node:crypto';
import {sameSecret,runtime} from './runtime.js';
import {researchToken} from './research-confirmation.js';
import {resumeVerifiedPlan} from './research-recovery.js';

const checkpointScope='76748a6ab570d54b5d386a9a4188aa0632639f67cc2f9625630e83d51933c3d9';
export function eligibleCheckpoint(run,plan,now,scope=checkpointScope){
 if(!run?.id||plan?.id!==run.id||plan.status!=='blocked'||plan.failureStage!=='write'||
   plan.failureCode!=='PORTFOLIO_WRITE_NOT_VERIFIED'||plan.partial!==true||
   plan.approvalToken!==undefined||plan.index!==0||plan.inFlight!==0||plan.results?.length!==0||
   !Array.isArray(plan.additions)||plan.rows?.length!==run.slotTarget||
   !Number.isFinite(run.finishedAt)||now<run.finishedAt||now-run.finishedAt>=3*3600000)return false;
 const identity=[run.startedAt,run.finishedAt,run.slotTarget,plan.additions.length,plan.retained,plan.failedSlot];
 return createHash('sha256').update(JSON.stringify(identity)).digest('hex')===scope;
}

// The deployment operator's one-use public verification key is bound to
// this exact job. The private key is ephemeral and never sent to Vercel.
export function signedContinuation(req,now){
 const until=1798270875602;
 const host='gift-price-controller.vercel.app',path='/api/competitive-once';
 if(req.method!=='POST'||req.headers.host!==host||req.url!==path||now>=until||now<until-480000)return false;
 const match=/^Signature (\d{13})\.([a-zA-Z0-9_-]{86})$/.exec(req.headers.authorization??'');
 if(!match||Math.abs(now-Number(match[1]))>30000)return false;
 const key={key:Buffer.from('MCowBQYDK2VwAyEAq7aKXRkKWboZVrtmFn+j6QjSXMCbRaJm/A+9b0wFW8U=','base64'),format:'der',type:'spki'};
 const payload=Buffer.from(JSON.stringify(['POST','https://'+host+path,checkpointScope,Number(match[1])]));
 return verify(null,payload,key,Buffer.from(match[2],'base64url'));
}
export default async function reconcileOnce(req,res){
 if(!['POST','GET'].includes(req.method))return res.status(405).end();
 if(process.env.VERCEL_ENV!=='production'||!process.env.CRON_SECRET)return res.status(401).end();
 if(req.method==='GET'?!sameSecret(req.headers.authorization,'Bearer '+process.env.CRON_SECRET):
   !signedContinuation(req,Date.now()))return res.status(401).end();
 try{
  const context=runtime(),{store}=context,key=process.env.GIFT_SATELLITE_API_KEY;
  if(!key||await store.isPaused())return res.status(200).json({status:'inactive'});
  const [run,plan]=await Promise.all([store.getResearchRun(),store.getActiveResearchPlan()]);
  if(!eligibleCheckpoint(run,plan,Date.now()))return res.status(200).json({status:'not_applicable'});
  // The legacy plan was published by the owner's confirmation. Require
  // the exact same research, checkpoint and still-unchanged inventory
  // under the leases; never call startResearchApply or repeat a PUT.
  const {send:enqueue}=await import('@vercel/queue');
  const notice=await resumeVerifiedPlan({...context,key,enqueue,confirmation:researchToken(run),
   checkpointGuard:(fresh,active)=>eligibleCheckpoint(fresh,active,Date.now())});
  if(!await store.isPaused())await context.send(notice);
  return res.status(200).json({status:'checked'});
 }catch{return res.status(503).json({status:'unavailable'});}
}
