import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import handler,{eligibleCheckpoint,signedContinuation} from './reconcile-once.js';

test('one-shot resume accepts only one exact blocked legacy checkpoint within its time window',()=>{
 const run={id:'a',startedAt:1,finishedAt:5,slotTarget:4};
 const plan={id:'a',status:'blocked',failureStage:'write',failureCode:'PORTFOLIO_WRITE_NOT_VERIFIED',
   rows:[1,2,3,4],additions:[1,3],retained:2,failedSlot:1,partial:true,results:[],index:0,inFlight:0};
 const scope=createHash('sha256').update(JSON.stringify([1,5,4,2,2,1])).digest('hex');
 assert.equal(eligibleCheckpoint(run,plan,9),false);
 assert.equal(eligibleCheckpoint(run,plan,9,scope),true);
 assert.equal(eligibleCheckpoint(run,plan,5+3*3600000,scope),false);
 assert.equal(eligibleCheckpoint({...run,startedAt:2},plan,9,scope),false);
 for(const change of [{index:1},{results:[{}]},{inFlight:1},{id:'b'},{approvalToken:'other'},
   {status:'completed'},{failedSlot:3},{retained:1},{additions:[1]},{partial:false},{failureStage:'read'}]){
   assert.equal(eligibleCheckpoint(run,{...plan,...change},9,scope),false);
 }
});
test('HTTP requests without valid cron authorization cannot run the job',async()=>{
 const res={status(n){this.code=n;return this;},end(){}};
 await handler({method:'GET',headers:{}},res);
 assert.equal(res.code,401);
 await handler({method:'POST',headers:{}},res);
 assert.equal(res.code,401);
 await handler({method:'PUT',headers:{}},res);
 assert.equal(res.code,405);
});
test('signed one-off rejects an invalid or expired signature',()=>{
 const req={method:'POST',url:'/api/competitive-once',headers:{host:'gift-price-controller.vercel.app',
  authorization:'Signature 1798270660000.'+'A'.repeat(86)}};
 assert.equal(signedContinuation(req,1798270660000),false);
 assert.equal(signedContinuation(req,1798270880000),false);
});
