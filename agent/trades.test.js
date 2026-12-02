import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateResale, handleTradeUpdate, syncPurchases } from './trades.js';

const day=86400000;
const now=Date.parse('2026-12-02T18:00:00Z');
const row=(id,time)=>({_id:id,slug:`Gift-${id}`,timestamp:new Date(time).toISOString(),currency:'ton',price:20,feeSum:.75,cashback:.1});

test('purchase scans import open history, catch up from a cursor and send each new confirmed purchase once',async()=>{
  const rows=new Map(),notified=new Set(),messages=[];
  let cursor;
  const store={acquireTradeScan:async()=>'lease',releaseTradeScan:async()=>{},isPaused:async()=>false,
    getPurchaseCursor:async()=>cursor,savePurchaseCursor:async data=>{cursor=data;},getTrades:async()=>[...rows.values()],
    addTrade:async trade=>{if(!rows.has(trade.id))rows.set(trade.id,trade);},
    purchaseNotified:async id=>notified.has(id),markPurchaseNotified:async id=>notified.add(id)};
  const telegram=async()=>({allowed_updates:['message','callback_query']});
  const data=[row('old',now-day)];
  const deps={store,telegram,key:'test',estimate:async()=>({market:'mrkt',count:5,price:25e9}),
    reader:async(path,params)=>{
      assert.equal(path,'/user/purchases');
      return {ok:true,data:{purchases:data.filter(r=>r.timestamp>=params.startDate&&r.timestamp<=params.endDate)}};
    },send:async(text,options)=>messages.push({text,options})};
  assert.equal((await syncPurchases({...deps,now})).notified,0);
  data.push(row('new',now+1000));
  assert.equal((await syncPurchases({...deps,now:now+2000})).notified,1);
  assert.equal((await syncPurchases({...deps,now:now+3000})).notified,0);
  assert.equal(rows.size,2);
  assert.equal(messages.length,1);
  assert.match(messages[0].text,/Себестоимость 20,65 TON/);
  assert.match(messages[0].text,/25 TON/);
  assert.deepEqual(messages[0].options.reply_markup.inline_keyboard[0].map(button=>button.text),['Выставлен','Продан']);
});

test('only the owner can record a sale and repeated replies cannot overwrite its profit',async()=>{
  const id='bc'.repeat(10),chat={type:'private',id:10},messages=[];
  const trade={id,slug:'Gift-1',version:0,cost:20_650_000_000};
  const store={getTrade:async token=>{assert.equal(token,id);return {...trade};},updateTrade:async(_,version,fields)=>{
    if(trade.version!==version)return false;
    Object.assign(trade,fields,{version:version+1});return true;
  }};
  const deps={ownerId:'10',store,send:async(text,options)=>messages.push({text,options}),telegram:async()=>true};
  const action=(code,actor=10)=>({callback_query:{id:'click',data:`trade:${code}:${id}`,from:{id:actor},message:{chat}}});
  await handleTradeUpdate(action('l'),deps);
  assert.ok(trade.listedAt);
  await handleTradeUpdate(action('s'),deps);
  assert.equal(messages.at(-1).options.reply_markup.force_reply,true);
  const message={chat,from:{id:10},text:'24,99 0,25',reply_to_message:{text:messages.at(-1).text,from:{username:'GiftPriceControl812_bot',is_bot:true}}};
  assert.equal(await handleTradeUpdate(action('s',999),deps),false);
  assert.equal(await handleTradeUpdate({message},deps),true);
  assert.equal(trade.profit,4_090_000_000);
  await handleTradeUpdate({message:{...message,text:'100 0'}},deps);
  assert.equal(trade.profit,4_090_000_000);
  assert.match(messages.at(-1).text,/уже сохранена/);
});

test('resale advice compares same-market confirmed sales with the current exact floor',async()=>{
  const trade={collection:'Gift',model:'Model',backdrop:'Black',market:'portals'};
  const sales=[12,15,16,.22,31].map((normalizedPrice,i)=>({_id:String(i),soldAt:new Date(now-i*1000).toISOString(),normalizedPrice,market:i===4?'mrkt':'portals'}));
  const result=await estimateResale(trade,'test',{now,readSales:async()=>({ok:true,complete:true,sales}),
    readMarket:async()=>({rows:[{market:'portals',floor:11.5},{market:'mrkt',floor:6}]})});
  assert.deepEqual(result,{price:11_490_000_000,market:'portals',count:3});
  const fallback=await estimateResale({...trade,market:'mrkt'},'test',{now,readSales:async()=>({ok:true,complete:true,sales}),
    readMarket:async()=>({rows:[{market:'portals',floor:11.5},{market:'mrkt',floor:6}]})});
  assert.deepEqual(fallback,{price:11_490_000_000,market:'portals',count:3});
});
