import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewSkipped,handleSlotReview} from './slot-review.js';
import {venueFlags} from './value-policy.js';

function fixture(){
 const replaces={_id:'a',portalsAutobuy:false,...venueFlags(null)};
 const row={slot:4,subscriptionId:'a',replaces,collection:'Toy',model:'Frost',backdrop:'Black',venue:'mrkt',
   ceiling:41,limitMode:true,partialSkipped:true,pricing:'value',minWeek:3,partial:true};
 const plan={status:'completed',rows:[row],partial:true,additions:['a']},now=Date.now();
 const reads=[],sent=[];
 return {row,plan,reads,sent,ctx:{now,ownerId:'5',key:'test',store:{getActiveResearchPlan:async()=>plan},
  send:async text=>sent.push(text),reader:async path=>{
   reads.push(path);return {ok:true,data:path==='/user/me'?{tonBalance:100}:[structuredClone(replaces)]};
  },
  historyReader:async()=>({ok:true,complete:true,day:{count:0},week:{count:3,q1:50},historyDays:7,
   valueSales:[80,100,140].map(h=>({slug:'Toy-'+h,normalizedPrice:50,soldAt:new Date(now-h*3600000).toISOString(),market:'mrkt'}))}),
  marketReader:async()=>({ok:true,rows:['tg','mrkt','portals','onchain'].map(market=>market==='mrkt'?
    {market,floor:50,listings:[{number:8,price:50},{number:9,price:51}]}:{market,listings:[]})}),
 }};
}

test('diagnostic distinguishes absence of recent demand without queuing an order',async()=>{
 const f=fixture(),before=structuredClone(f.plan);
 const text=await reviewSkipped(4,f.ctx);
 assert.match(text,/за неделю — 3, за 72 часа — 0/);
 assert.match(text,/одну за последние 72 часа/);
 assert.deepEqual(f.reads,['/user/me','/user/subscriptions']);
 assert.deepEqual(f.plan,before);
});
test('private review respects identity, slot state and the original minimum sales',async()=>{
 const f=fixture();
 const input={update_id:9,message:{chat:{id:5,type:'private'},from:{id:7},text:'/checkslot 4'}};
 assert.equal(await handleSlotReview(input,f.ctx),false);
 assert.equal(f.reads.length,0);
 input.message.from.id=5;
 f.row.partialSkipped=false;
 assert.equal(await handleSlotReview(input,f.ctx),true);
 assert.equal(f.reads.length,0);
 f.row.partialSkipped=true;
 Object.assign(f.row,{minWeek:8,minDay:2,limitMode:false});
 await handleSlotReview(input,f.ctx);
 assert.match(f.sent[1],/минимум 2 и 8/);
});
