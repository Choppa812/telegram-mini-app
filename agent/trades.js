import { createHash, randomBytes } from 'node:crypto';
import { readSatellite } from './satellite.js';
import { readCrossMarket, isRetiredMarket } from './cross.js';
import { readVariantSales } from './variants.js';
import { marketName, weeklySales } from './opportunities.js';
import { menuCommand } from './bot-menu.js';
import { supportsVenue, venueCosts, venueLabel } from './value-policy.js';

const DAY = 86400000;
const NANO = 1e9;
const BOT = 'giftpricecontrol812_bot';
const WALLET = new Intl.NumberFormat('ru-RU',{maximumFractionDigits:9});
const money = nano => `${WALLET.format(nano/NANO)} TON`;
const validId = '[a-f0-9]{20}';
const salePrompt = [
  'Сколько TON вы получили после всех расходов на продажу? Отправьте одно число, например 36,8.',
  'Если перевод оплачен отдельно, укажите зачисление после комиссии и расход на перевод через пробел, например 36,8 0,25.',
  'Покупку бот вычтет сам. Перед сохранением вы увидите расчёт.',
].join('\n');

function saleDetails(trade){
  const {proceeds,extras,cost,profit}=trade;
  return [
    `Зачислено ${money(proceeds)}. Отдельные расходы ${money(extras)}.`,
    `После расходов ${money(proceeds-extras)}. Себестоимость ${cost===null?'неизвестна':money(cost)}.`,
    profit===null?'Для расчёта результата нужна комиссия покупки.':`Чистый результат ${money(profit)}.`,
    extras>=proceeds?'Проверьте суммы. Расходы не меньше зачисления.':null,
  ].filter(Boolean).join('\n');
}

function askSale(trade,send,warning){
  const heading=trade.soldAt?'Исправление':'Продажа';
  return send([`${heading} · ${trade.id} · ${trade.version}`,trade.slug,
    trade.soldAt?'Сейчас в журнале\n'+saleDetails(trade):null,warning,salePrompt].filter(Boolean).join('\n'),
    {reply_markup:{force_reply:true,input_field_placeholder:'Например 36,8 или 36,8 0,25'}});
}

function nano(value) {
  if(typeof value==='number'){
    const scaled=Math.round(value*NANO);
    return value>=0&&Number.isSafeInteger(scaled)?scaled:null;
  }
  if (typeof value !== 'string') return null;
  if (!/^\d+(?:[.,]\d{1,9})?$/.test(String(value))) return null;
  const [whole,fraction=''] = String(value).split(/[.,]/);
  const scaled = Number(whole)*NANO+Number(fraction.padEnd(9,'0'));
  return Number.isSafeInteger(scaled)?scaled:null;
}

function toTrade(row, notifySince) {
  const purchasedAt = Date.parse(row.timestamp);
  const price = nano(row.price), fee = nano(row.feeSum), cashback = nano(row.cashback??0);
  if (!row._id || !row.slug || row.currency!=='ton' || !(price>0) || !Number.isFinite(purchasedAt)) return null;
  const cost = Number.isSafeInteger(fee)&&Number.isSafeInteger(cashback)&&Number.isSafeInteger(price+fee)&&cashback<=price+fee
    ? price+fee-cashback : null;
  const id = createHash('sha256').update(String(row._id)).digest('hex').slice(0,20);
  return {id,slug:row.slug,collection:row.collectionName,model:row.modelName,backdrop:row.backdropName,
    market:marketName(String(row.market??'').toLowerCase()),purchasedAt,price,fee,cashback,cost,version:0,
    notify:purchasedAt>=notifySince,supplierSale:Number(row.sellPrice)>0};
}

export async function estimateResale(trade,key,{now=Date.now(),readSales=readVariantSales,readMarket=readCrossMarket}={}) {
  if (!trade.collection||!trade.model||!trade.backdrop||isRetiredMarket(trade.market)) return null;
  const history=await readSales(trade.collection,trade.model,trade.backdrop,key,{now,maxPages:12});
  if (!history.ok||!history.complete) return null;
  const byMarket=new Map();
  for(const sale of weeklySales(history.sales,now)){
    const venue=marketName(String(sale.market).toLowerCase());
    if(isRetiredMarket(venue))continue;
    if(!byMarket.has(venue))byMarket.set(venue,[]);
    byMarket.get(venue).push(sale.price);
  }
  if(![...byMarket.values()].some(prices=>prices.length>=3))return null;
  const market=await readMarket(trade.collection,key,undefined,undefined,trade.backdrop,trade.model);
  const candidates=(market.rows??[]).flatMap(row=>{
    if(row.error||!(row.floor>0))return [];
    const venue=marketName(row.market);
    const prices=byMarket.get(venue)?.sort((a,b)=>a-b)??[];
    const middle=prices[Math.floor((prices.length-1)/2)];
    const comparable=prices.filter(price=>price>=middle*.5);
    if(comparable.length<3)return [];
    const nearby=comparable[Math.floor((comparable.length-1)/4)];
    const estimate=Math.floor((Math.min(nearby,row.floor-.01)+1e-9)*100)/100;
    return estimate>0?[{price:nano(estimate),market:venue,count:comparable.length}]:[];
  });
  return candidates.find(row=>row.market===trade.market)??candidates.sort((a,b)=>b.count-a.count)[0]??null;
}

const venueName=market=>market==='onchain'?'Onchain':supportsVenue(market)?venueLabel(market):market;

// Estimates never enter the trade ledger. Use the actual cost (including
// cashback) once, then round the break-even ask UP to a 0.01 TON price tick.
function exitEstimate(trade,ask,config){
  if(!Number.isSafeInteger(trade.cost)||trade.cost<0||!supportsVenue(trade.market))return null;
  let terms;
  try{terms=venueCosts(config)[trade.market]??{};}catch{return null;}
  if(terms.blocked)return null;
  const rate=terms.sellFee??.02,extra=nano(terms.transfer??0);
  if(extra===null||!Number.isSafeInteger(trade.cost+extra))return null;
  const keep=BigInt(NANO-Math.ceil(rate*NANO));
  if(keep<=0n)return null;
  const cost=BigInt(trade.cost+extra);
  const minimum=Number((cost*100n+keep-1n)/keep*10_000_000n);
  if(!Number.isSafeInteger(minimum))return null;
  const net=ask==null?null:Number(BigInt(ask)*keep/BigInt(NANO)-cost);
  const pct=WALLET.format(rate*100);
  const fees=[`${terms.sellFee===undefined?'Оценочная комиссия продажи':'Комиссия продажи по настройкам'} ${pct}%`,
    extra?`прочие расходы ${money(extra)}`:terms.transfer===undefined?'без перевода':null];
  return {minimum,net,note:fees.filter(Boolean).join(' · ')};
}

export function purchaseSummary(trade,recommendation,header='Покупка подтверждена',config){
  const quote=recommendation&&Number.isSafeInteger(recommendation.price)&&recommendation.price>0&&
    Number.isSafeInteger(recommendation.count)&&recommendation.count>=3&&recommendation.market?recommendation:null;
  const same=quote&&quote.market===trade.market;
  const estimate=exitEstimate(trade,same?quote.price:null,config);
  const details=[`Покупка ${money(trade.price)}`,trade.fee==null?null:`комиссия ${money(trade.fee)}`,
    trade.cashback>0?`кэшбэк ${money(trade.cashback)}`:null];
  const summary=[
    [header,venueName(trade.market)].filter(Boolean).join(' · '),
    [trade.slug,[trade.model,trade.backdrop].filter(Boolean).join(' / ')].filter(Boolean).join(' · '),
    details.filter(Boolean).join(' · '),
    trade.cost==null?'Для себестоимости нужно уточнить расходы покупки.':`Себестоимость ${money(trade.cost)}`,
  ];
  const outlook=[
    quote?`Ориентир на ${venueName(quote.market)} — ${money(quote.price)} до комиссии · сделок за 7 дней — ${quote.count}`:
      'Для оценки цены продажи мало данных по сделкам или предложениям.',
    quote&&!same?'Доступность и стоимость перевода нужно проверить.':null,
    estimate?`Безубыток на ${venueName(trade.market)} от ${money(estimate.minimum)}`:null,
    estimate?.net!=null?`Расчётный результат ${estimate.net>0?'+':''}${money(estimate.net)}${estimate.net<0?' · ниже безубыточности':''}`:null,
    estimate?.note,
    trade.supplierSale?'В Gift Satellite есть цена продажи. Запишите фактическое зачисление в журнале.':null,
    trade.listedAt?'Отмечен как выставленный.':null,
  ];
  return [summary.join('\n'),outlook.filter(Boolean).join('\n')].join('\n\n');
}

async function purchaseCard(trade,{send,key,estimate=estimateResale},header='Покупка подтверждена') {
  const recommendation=await estimate(trade,key).catch(()=>null);
  const buttons = [{text:'Продан',callback_data:`trade:s:${trade.id}`}];
  if(!trade.listedAt)buttons.unshift({text:'Выставлен',callback_data:`trade:l:${trade.id}`});
  await send(purchaseSummary(trade,recommendation,header),{reply_markup:{inline_keyboard:[buttons]}});
}

export async function ensureTradeButtons(telegram,env=process.env) {
  const info=await telegram('getWebhookInfo');
  const types=info.allowed_updates;
  if(!Array.isArray(types)||!types.length||types.includes('callback_query')) return;
  const expected = `https://${env.VERCEL_PROJECT_PRODUCTION_URL||'gift-price-controller.vercel.app'}/api/telegram`;
  if(info.url!==expected||!env.TELEGRAM_WEBHOOK_SECRET)throw Error('TRADE_WEBHOOK_MISMATCH');
  const changed=await telegram('setWebhook',{url:info.url,secret_token:env.TELEGRAM_WEBHOOK_SECRET,
    allowed_updates:[...types,'callback_query'],max_connections:info.max_connections??40});
  if(changed!==true)throw Error('TRADE_WEBHOOK_FAILED');
}

export async function syncPurchases({store,key,send,telegram,reader=readSatellite,estimate,now=Date.now(),manual=false}) {
  const lease=await store.acquireTradeScan();
  if(!lease)return {status:'busy'};
  try {
    if(!manual&&await store.isPaused())return {status:'paused'};
    const saved=await store.getPurchaseCursor();
    const seenSince=saved?.startedAt??now;
    const since=saved?.checkedAt ? saved.checkedAt-600000 : now-30*DAY;
    const startDate=new Date(since).toISOString();
    if(!saved)await store.savePurchaseCursor({startedAt:seenSince});
    for(let page=0; ;page++){
      if(page>=20)throw Error('PURCHASE_HISTORY_INCOMPLETE');
      const response=await reader('/user/purchases',{page,startDate,endDate:new Date(now).toISOString()},key,'token');
      if(!response.ok||!Array.isArray(response.data?.purchases))throw Error('PURCHASE_HISTORY_UNAVAILABLE');
      for(const row of response.data.purchases){
        const trade=toTrade(row,seenSince);
        if(trade&&trade.purchasedAt>=since&&trade.purchasedAt<=now&&(!trade.supplierSale||trade.notify))await store.addTrade(trade);
      }
      if(response.data.purchases.length<30||page+1>=response.data.totalPages)break;
    }
    await store.savePurchaseCursor({startedAt:seenSince,checkedAt:now});
    const trades=await store.getTrades();
    const open=trades.filter(row=>!row.soldAt).sort((a,b)=>a.purchasedAt-b.purchasedAt);
    const sent=new Set();
    if(manual||open.some(trade=>trade.notify))await ensureTradeButtons(telegram);
    for(const trade of open){
      if(!trade.notify||await store.purchaseNotified(trade.id))continue;
      if(!manual&&await store.isPaused())break;
      await purchaseCard(trade,{send,key,estimate});
      await store.markPurchaseNotified(trade.id);
      sent.add(trade.id);
      if(sent.size===5)break;
    }
    if(manual){
      const closed=trades.filter(row=>row.soldAt);
      const known=closed.filter(row=>row.profit!==null);
      const total=known.reduce((sum,row)=>sum+row.profit,0);
      const recent=closed.sort((a,b)=>b.soldAt-a.soldAt).slice(0,3);
      const keyboard=recent.map(row=>[{text:`Исправить ${row.slug}`,callback_data:`trade:e:${row.id}:${row.version}`}]);
      await send([`Журнал сделок\nОткрыто ${open.length}. Отмечено продаж ${closed.length}. ${known.length?`В расчёте ${known.length} из ${closed.length}. Чистый результат ${money(total)}.`:'Для расчёта результата нужны данные о продажах.'}`,
        ...recent.map(row=>`${row.slug}\n${saleDetails(row)}`)].join('\n\n'),
        keyboard.length?{reply_markup:{inline_keyboard:keyboard}}:{});
      for(const trade of open.filter(row=>!sent.has(row.id)).reverse().slice(0,3))await purchaseCard(trade,{send,key,estimate},'Открытая сделка');
      if(open.length-sent.size>3)await send('Показаны 3 последние открытые сделки. Кнопки в прежних уведомлениях действуют для каждой покупки.');
    }
    return {status:'checked',notified:sent.size};
  }finally{await store.releaseTradeScan(lease);}
}

export async function handleTradeUpdate(update,{ownerId,store,send,telegram,key}) {
  const callback=update?.callback_query;
  const message=callback?.message??update?.message;
  if (String(message?.chat?.id)!==ownerId||message?.chat?.type!=='private'||
      String((callback?.from??message.from)?.id)!==ownerId)return false;
  const button=new RegExp(`^trade:([lsec]):(${validId})(?::([a-f0-9]+))?$`).exec(callback?.data??'');
  const reply=message.reply_to_message;
  const prompt=!callback&&new RegExp(`^(Продажа|Исправление) · (${validId})(?: · (\\d+))?\\n`).exec(reply?.text??'');
  if(!callback&&/^\/trades(?:@GiftPriceControl812_bot)?$/i.test(menuCommand(message.text?.trim()??''))){
    try {if((await syncPurchases({store,send,telegram,key,manual:true})).status==='busy')await send('Журнал сейчас обновляется. Повторите /trades через минуту.');}
    catch {await send('Не удалось обновить журнал покупок. Повторите /trades позже.');}
    return true;
  }
  if(!button&&!(prompt&&reply.from?.is_bot&&reply.from?.username?.toLowerCase()===BOT))return false;
  if(button)await telegram('answerCallbackQuery',{callback_query_id:callback.id}).catch(()=>{});
  const trade=await store.getTrade(button?.[2]??prompt[2]);
  if(!trade){await send('Сделка недоступна.');return true;}
  const outdated='Расчёт устарел или сделка уже изменилась. Откройте /trades.';
  if(button?.[1]==='c'){
    const draft=await store.getSaleDraft(trade.id);
    if(!draft||!button[3]||draft.token!==button[3]||draft.version!==trade.version){
      await send(outdated);return true;
    }
    const {proceeds,extras,profit}=draft;
    const saved=await store.updateTrade(trade.id,trade.version,{
      soldAt:trade.soldAt??Date.now(),proceeds,extras,profit,...(trade.soldAt?{correctedAt:Date.now()}:{}),
    },draft.token);
    await send(saved?`${trade.slug} · ${trade.soldAt?'запись исправлена':'продажа записана'}.\n${saleDetails({...trade,...draft})}`:outdated);
    return true;
  }
  const editing=button?.[1]==='e'||prompt?.[1]==='Исправление';
  if(trade.soldAt&&!editing){await send(`${trade.slug} · продажа уже сохранена. Открыть журнал /trades.`);return true;}
  const version=button?.[3]??prompt?.[3];
  if((editing&&!trade.soldAt)||((editing||version!==undefined)&&String(trade.version)!==version)){
    await send(outdated);return true;
  }
  if(button?.[1]==='s'||button?.[1]==='e'){await askSale(trade,send);return true;}
  if(button?.[1]==='l'){
    if(trade.listedAt){await send(`${trade.slug} уже отмечен как выставленный.`);return true;}
    const saved=await store.updateTrade(trade.id,trade.version,{listedAt:Date.now()});
    await send(saved?`${trade.slug} отмечен как выставленный.`:'Сделка только что обновилась. Проверьте /trades.');
    return true;
  }
  const inputs=(message.text??'').trim().split(/\s+/).map(nano);
  const [proceeds,extras=0]=inputs;
  if(inputs.length>2||inputs.includes(null)||!(proceeds>extras)){
    await askSale(trade,send,'Проверьте ввод. Зачисление должно быть больше отдельных расходов.');
    return true;
  }
  const net=proceeds-extras, profit=trade.cost===null?null:net-trade.cost;
  if(!Number.isSafeInteger(net)||(profit!==null&&!Number.isSafeInteger(profit))){await send('Суммы слишком велики для расчёта. Ответьте на сообщение о продаже ещё раз.');return true;}
  const draft={version:trade.version,proceeds,extras,profit,token:randomBytes(12).toString('hex')};
  await store.saveSaleDraft(trade.id,draft);
  await send([`${trade.slug} · проверьте расчёт`,saleDetails({...trade,...draft}),
    'Изменится только журнал. Кнопка действует 30 минут. Чтобы изменить сумму, ответьте на вопрос ещё раз.'].join('\n'),
    {reply_markup:{inline_keyboard:[[{text:'Сохранить',callback_data:`trade:c:${trade.id}:${draft.token}`}]]}});
  return true;
}
