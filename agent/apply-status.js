import {readSatellite} from './satellite.js';
import { buyVenueStatus,matchesVenue,venueLabel,sameBuySwitches } from './value-policy.js';

const reasons = {
 TEMPORARY_MARKET_UNAVAILABLE:'временная ошибка площадки',MARKET_ACCESS_DENIED:'нет доступа к площадке',
 NO_VERIFIED_VENUE:'рыночные данные не подтверждают условия ставки',
 INSUFFICIENT_UNIQUE_SALES:'недостаточно продаж разных экземпляров',UNKNOWN_ROUTE_COSTS:'не удалось учесть расходы на всех площадках',
 INSUFFICIENT_EXACT_SALES:'недостаточно продаж',BALANCE_INSUFFICIENT_FOR_SINGLE_PURCHASE:'недостаточно баланса',
 AWAITING_MANUAL_ACTIVATION:'ожидает применения',EXACT_MARKET_UNAVAILABLE:'нет полных данных площадок',
 EXACT_MARKET_EMPTY:'нет предложений',EXACT_SALES_UNAVAILABLE:'нет полной истории продаж',
 ACCOUNT_READ_FAILED:'не удалось прочитать данные аккаунта',ACCOUNT_REREAD_FAILED:'повторное чтение аккаунта не удалось',
 GLOBAL_AUTOBUY_DISABLED:'общая автопокупка выключена',SLOT_CHANGED:'состав слота изменился',
 SLOT_ALREADY_ACTIVE:'в слоте уже действует другая ставка',ACTIVE_MODELS_CHANGED:'активные модели изменились',
 SLOT_QUANTITY_CHANGED:'изменилось количество покупок',SLOT_CHANGED_DURING_ANALYSIS:'настройки изменились во время проверки',
 INVALID_BALANCE:'нет корректного баланса',INVALID_PRICE:'не удалось рассчитать цену',
 PORTFOLIO_WRITE_NOT_VERIFIED:'API не подтвердил новую ставку',DISABLE_NOT_VERIFIED:'API не подтвердил отключение',
 INTERRUPTED:'проверка записи прервалась',UNKNOWN:'причину установить не удалось',
};

export function failureCode(error){
 const message=error?.message;
 if(Object.hasOwn(reasons,message))return message;
 return /^UPDATE_\d{3}(?:_|$)/.test(message)?message.slice(0,10):'UNKNOWN';
}
export function blockedNotice(plan){
 const code=plan.failureCode;
 const cause=!code?'причина не была сохранена':/^UPDATE_\d{3}$/.test(code)?'ответ API '+code.slice(7):reasons[code]||reasons.UNKNOWN;
 if(plan.partial&&code==='PORTFOLIO_WRITE_NOT_VERIFIED'&&plan.failureStage==='write')
  return `Проверка остановилась на слоте №${plan.failedSlot}. Первое чтение API не подтвердило ставку. Повторная запись заблокирована. /checkrecovery — проверить возможность продолжения без повторного выставления.`;
 const stage=plan.failureStage==='read'?'До записи дело не дошло.':'Результат попытки нужно сверить через /applystatus.';
 return `Этот план остановлен на слоте №${plan.failedSlot??'?'} — ${cause}. ${stage} Повторная запись заблокирована. Для замены нужен новый анализ и ваше подтверждение.`;
}
export function sameGift(s,r){
 return s?.collectionName===r.collection&&Array.isArray(s?.modelNames)&&s.modelNames.length===1&&s.modelNames[0]===r.model&&
  Array.isArray(s.backdropNames)&&s.backdropNames.length===1&&s.backdropNames[0]===r.backdrop;
}
export function matchesPlan(s,r){
 const price=Number(s?.portalsAutobuyMaxPrice);
 return s?.portalsAutobuy===true&&s.portalsAutobuyQuantity===1&&sameGift(s,r)&&(!r.venue||matchesVenue(s,r.venue))&&
  (!r.partial||((s.symbolNames==null||Array.isArray(s.symbolNames)&&!s.symbolNames.length)&&
    (s.numberPattern==null||s.numberPattern==='')&&(!r.partialFlags||sameBuySwitches(s,r.partialFlags))&&
    (r.partialPrice===undefined||price===r.partialPrice)))&&
  Number.isFinite(price)&&price>0&&(r.ceiling===undefined||price<=r.ceiling);
}
export async function applyStatus({store,key,reader=readSatellite}){
 const plan=await store.getActiveResearchPlan?.();
 if(!plan)return null;
 let response;
 try{response=await reader('/user/subscriptions',{},key,'token');}catch{response=null;}
 if(!response?.ok||!Array.isArray(response.data)){
  if(plan.status==='applying'&&Number.isSafeInteger(plan.index)){
   const total=plan.partial?plan.additions.length:plan.rows.length;
   return `По журналу контроллера обработано ${plan.index} из ${total}. Свежие данные Gift Satellite недоступны, число активных слотов пока не подтверждено. Повторно запускать план не нужно. /applystatus — сверить позже.`;
  }
  throw Error('ACCOUNT_READ_FAILED');
 }
 const actual=new Map(response.data.map(s=>[s._id,s])),results=new Map((plan.results||[]).map(r=>[r.slot,r]));
 let active=0,chill=0;const lines=[],different=[],off=[];
 const planned={all:0,all4:0},verified={all:0,all4:0};
 const enabledSlots=response.data.filter(s=>s.portalsAutobuy===true);
 const fourEnabled=enabledSlots.filter(s=>s.portalsAutobuyQuantity===1&&Number.isFinite(Number(s.portalsAutobuyMaxPrice))&&
  Number(s.portalsAutobuyMaxPrice)>0&&matchesVenue(s,'all4')).length;
 const plannedIds=new Set(plan.rows.map(r=>r.subscriptionId));
 for(const r of plan.rows){
  const s=actual.get(r.subscriptionId),enabled=matchesPlan(s,r);
  if(r.venue==='all'||r.venue==='all4'){
   planned[r.venue]++;
   if(enabled)verified[r.venue]++;
  }
  if(enabled){active++;if(r.collection==='Chill Flame')chill++;}
  else if(s?.portalsAutobuy===true)different.push(r.slot);
  else if(s?.portalsAutobuy===false)off.push(r.slot);
  const result=results.get(r.slot);
  const price=Number(s?.portalsAutobuyMaxPrice);
  const amount=Number.isFinite(price)&&price>0?`${price.toFixed(2)} TON × ${s?.portalsAutobuyQuantity??'?'}`:'цена не подтверждена';
  const detail=!s?'слот отсутствует в API':enabled?amount:s.portalsAutobuy===true
   ?`отличается от плана. Включено ${s.collectionName} / ${s.modelNames?.join(', ')||'любая модель'} / ${s.backdropNames?.join(', ')||'любой фон'}, ${amount}${sameGift(s,r)&&price>r.ceiling?' (выше потолка '+r.ceiling+' TON)':''}`
   :reasons[result?.reason]||'не включён';
  const label=r.venue==='all4'?'все четыре площадки':r.venue==='all'?'три площадки':venueLabel(r.venue);
  const expected=r.venue?' · '+(enabled?'':'план — ')+label:'';
  const observed=!enabled&&s?.portalsAutobuy===true&&r.venue?' · площадки по API — '+buyVenueStatus(s).summary:'';
  lines.push(`${r.slot}. ${r.collection} / ${r.model}${expected} — ${detail}${observed}`);
 }
 const extra=response.data.filter(s=>!plannedIds.has(s._id));
 const policy=plan.reservePolicy;
 const counts=new Map();
 for(const s of enabledSlots)if(s.collectionName)counts.set(s.collectionName,(counts.get(s.collectionName)??0)+1);
 const excess=[...counts].filter(([,n])=>n>3);
 const status={blocked:'остановлено',applying:'в процессе',completed:'завершено'}[plan.status]||'нет данных';
 return [plan.partial?`Применение частичного плана ${status}. Обработано новых ставок ${plan.index}/${plan.additions.length}. Сохранено прежних в плане — ${plan.retained}.`:
  `Применение плана ${status}. Обработано ${plan.index}/${plan.rows.length}.`,
  `Всего включено по API ${enabledSlots.length}/${response.data.length}. По плану в пределах потолков активных ${active}/${plan.rows.length}, Chill Flame ${chill}.`,
  ...(enabledSlots.length&&extra.length&&(fourEnabled||planned.all4)?
   [`По всему аккаунту на всех четырёх площадках включено ${fourEnabled}/${enabledSlots.length} ставок с количеством 1.`]:[]),
  ...(planned.all4?[`Единый лимит для ${venueLabel('all4')} — API подтвердил ${verified.all4}/${planned.all4} ставок.`,
   'На каждый такой слот предусмотрена одна покупка. Лимит включает комиссию покупки и доставку.']:[]),
  ...(planned.all?[`Прежний план на три площадки (${venueLabel('all')}) — API подтвердил ${verified.all}/${planned.all} ставок.`]:[]),
  ...(excess.length?['Свыше трёх моделей · '+excess.map(([name,n])=>name+' '+n).join(', ')]:[]),
  ...(policy?[`Запасных в плане — ${policy.terms.publicReserves??policy.terms.candidates.length}. Использовано — ${policy.used.length}.`,
   ...(policy.hold?[`Слот №${policy.hold.slot} требует сверки. Повторная запись заблокирована.`]:
    Date.now()>=policy.terms.expiresAt?['Срок автоматических замен истёк.'] :
    policy.pending.length?[`В очереди на проверку — №${policy.pending.map(j=>j.slot).join(', ')}.`]:[])]:[]),
  ...(enabledSlots.some(s=>s.autobuyTonnel===true)?['Устаревший флаг Tonnel не учитывается.']:[]),
  ...(different.length?[`Включены с другими настройками — №${different.join(', ')}.`]:[]),
  ...(off.length?[`Выключены — №${off.join(', ')}.`]:[]),
  ...(plan.partial&&plan.status==='completed'&&plan.rows.some(r=>r.partialSkipped&&off.includes(r.slot))?
   [`Повторная проверка пропущенного слота без записи — /checkslot ${plan.rows.find(r=>r.partialSkipped&&off.includes(r.slot)).slot}`]:[]),
  ...(extra.length?[`Вне плана ещё ${extra.length} слотов, включено ${extra.filter(s=>s.portalsAutobuy===true).length}.`]:[]),
  ...(plan.status==='blocked'?[blockedNotice(plan)]:[]),
  ...lines,'Чтение без изменений.'].join('\n');
}
