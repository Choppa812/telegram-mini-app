import { readSatellite } from './satellite.js';
import { subscriptionBody, writeSubscription } from './trading.js';

const same = (left,right) => JSON.stringify(left)===JSON.stringify(right);
const label = (collection,model) => `${collection} / ${model} / Black`;
const money = value => value.toFixed(2).replace('.',',');

export async function lowerCap({store,key,collection,model,limit,reader=readSatellite,write=writeSubscription,fetcher=fetch}) {
  if(!(limit>0)||!Number.isFinite(limit)||!key)throw Error('INVALID_CAP');
  const bidLease=await store.acquireBidLease();
  if(!bidLease)return 'Идёт пересчёт ставок. Повторите команду после его завершения.';
  let catalogLease;
  try {
    for(let i=0;i<20&&!catalogLease;i++){
      catalogLease=await store.acquireCatalogLease();
      if(!catalogLease)await new Promise(resolve=>setTimeout(resolve,300));
    }
    if(!catalogLease)return 'Портфель занят. Повторите команду через минуту.';
    if(await store.isPaused())return 'Автонастройка на паузе. Ставка не изменена.';
    const plan=await store.getActiveResearchPlan();
    if(plan?.status!=='completed')return 'Сначала должно завершиться применение утверждённого плана.';
    const targets=plan.rows.filter(row=>row.collection===collection&&row.model===model&&row.backdrop==='Black');
    if(targets.length!==1||!targets[0].subscriptionId)return 'В утверждённом плане не найден один точный слот Black для этой модели.';
    const target=targets[0];
    const ceiling=Math.min(target.ceiling,limit);
    if(!Number.isFinite(ceiling)||ceiling<=0)throw Error('INVALID_CAP');
    const matches=slot=>slot?.collectionName===collection&&same(slot.modelNames,[model])&&same(slot.backdropNames,['Black']);
    const readTarget=async()=>{
      const result=await reader('/user/subscriptions',{},key,'token',fetcher);
      if(!result.ok||!Array.isArray(result.data))throw Error('ACCOUNT_READ_FAILED');
      const slot=result.data.find(row=>row._id===target.subscriptionId);
      if(!matches(slot))throw Error('SLOT_CHANGED');
      return slot;
    };
    const initial=await readTarget();
    if(await store.isPaused())return 'Автонастройка на паузе. Ставка не изменена.';
    if(ceiling<target.ceiling){
      await store.saveActiveResearchPlan({...plan,rows:plan.rows.map(row=>row===target?{...row,ceiling}:row)});
    }
    const confirm=`${label(collection,model)}. Потолок в плане ${money(ceiling)} TON.`;
    try{
      const slot=await readTarget();
      const price=Number(slot.portalsAutobuyMaxPrice);
      if(!Number.isFinite(price)||price<=0){
        if(slot.portalsAutobuy===false)return `${confirm} Автобай выключен, потолок сохранён для будущего пересчёта.`;
        throw Error('INVALID_SLOT_PRICE');
      }
      if(price<=ceiling)return `${confirm} Gift Satellite подтверждает ставку ${money(price)} TON.`;
      if(slot.portalsAutobuy!==initial.portalsAutobuy||slot.portalsAutobuyQuantity!==initial.portalsAutobuyQuantity)throw Error('SLOT_CHANGED');
      const body=subscriptionBody(slot,{models:[model]},ceiling);
      if(await store.isPaused())return `${confirm} Запись в Gift Satellite отложена из-за паузы.`;
      await write(slot._id,body,key,fetcher);
      const verified=await readTarget();
      if(Number(verified.portalsAutobuyMaxPrice)!==ceiling)throw Error('PRICE_NOT_VERIFIED');
      return `${confirm} Gift Satellite подтверждает ставку ${money(ceiling)} TON.`;
    }catch{
      return `${confirm} Фактическую ставку подтвердить не удалось. /positions показывает текущие настройки.`;
    }
  }finally{
    if(catalogLease)await store.releaseCatalogLease(catalogLease).catch(()=>{});
    await store.releaseBidLease(bidLease).catch(()=>{});
  }
}

export async function handleLowerCap(update,context) {
  const message=update?.message;
  if(message?.chat?.type!=='private'||String(message.chat.id)!==context.ownerId||String(message.from?.id)!==context.ownerId)return false;
  const action=/^\/lowercap(?:@GiftPriceControl812_bot)?\s+([^|\r\n]{1,80})\|([^|\r\n]{1,80})\|\s*(\d{1,7}(?:[.,]\d{1,2})?)\s*$/i.exec(message.text??'');
  if(!action)return false;
  const [collection,model]=action.slice(1,3).map(text=>text.trim());
  let reply;
  try {reply=await lowerCap({...context,collection,model,limit:Number(action[3].replace(',','.'))});}
  catch {reply='Не удалось выполнить снижение ставки. Сверьте фактическую цену через /positions.';}
  await context.send(reply);
  return true;
}
