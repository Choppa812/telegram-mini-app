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
  let draft;
  const store={saveSaleDraft:async(_,data)=>{draft=data;},getSaleDraft:async()=>draft,
    getTrade:async token=>{assert.equal(token,id);return {...trade};},updateTrade:async(_,version,fields)=>{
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
  assert.equal(trade.profit,undefined);
  assert.match(messages.at(-1).text,/4,09 TON/);
  const data=messages.at(-1).options.reply_markup.inline_keyboard[0][0].callback_data;
  assert.ok(Buffer.byteLength(data)<=64);
  await handleTradeUpdate({callback_query:{...action('c').callback_query,data}},deps);
  assert.equal(trade.profit,4_090_000_000);
  await handleTradeUpdate({message:{...message,text:'100 0'}},deps);
  assert.equal(trade.profit,4_090_000_000);
  assert.match(messages.at(-1).text,/уже сохранена/);
});

test('the owner can correct a sale with a single net payout, without changing its cost or sale date',async()=>{
  const id='aa'.repeat(10),chat={type:'private',id:10},messages=[];
  const trade={id,slug:'Gift-1',version:2,cost:51.4e9,soldAt:now,profit:-58.8e9,proceeds:51.4e9,extras:58.8e9};
  let draft,updates=0;
  const store={getTrade:async()=>({...trade}),getTrades:async()=>[trade],saveSaleDraft:async(_,row)=>{draft=row;},
    getSaleDraft:async()=>draft,updateTrade:async(_,version,fields,token)=>{
      assert.equal(version,trade.version);assert.equal(token,draft.token);updates++;
      Object.assign(trade,fields,{version:version+1});return true;
    },acquireTradeScan:async()=>'lease',releaseTradeScan:async()=>{},getPurchaseCursor:async()=>({startedAt:now}),savePurchaseCursor:async()=>{}};
  const deps={ownerId:'10',store,send:async(text,options)=>messages.push({text,options}),telegram:async()=>({})};
  const click=(data,actor=10)=>handleTradeUpdate({callback_query:{id:'click',data,from:{id:actor},message:{chat}}},deps);
  const button=()=>messages.at(-1).options.reply_markup.inline_keyboard[0][0].callback_data;
  await syncPurchases({...deps,manual:true,now,reader:async()=>({ok:true,data:{purchases:[]}})});
  assert.match(messages.at(-1).text,/Расходы не меньше/);
  const edit=button();
  await click(edit);
  const reply_to_message={text:messages.at(-1).text,from:{username:'GiftPriceControl812_bot',is_bot:true}};
  const reply=text=>handleTradeUpdate({message:{chat,from:{id:10},text,reply_to_message}},deps);
  await reply('51,4 58,8');
  assert.equal(draft,undefined);
  assert.equal(messages.at(-1).options.reply_markup.force_reply,true);
  await reply('48');
  assert.equal(draft.profit,-3.4e9);
  const older=button();
  await reply('58,8');
  assert.match(messages.at(-1).text,/Чистый результат 7,4 TON/);
  const save=button();
  await click(older);
  assert.equal(await click(save,11),false);
  assert.equal(updates,0);
  await click(save);await click(save);await click(edit);
  assert.equal(updates,1);
  assert.deepEqual([trade.cost,trade.proceeds,trade.extras,trade.profit,trade.soldAt],[51.4e9,58.8e9,0,7.4e9,now]);
  assert.match(messages.at(-1).text,/устарел/);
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
