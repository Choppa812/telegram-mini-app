import { readSatellite } from './satellite.js';
import { readPositions } from './planning.js';
import { assignResearchSlots } from './research-apply.js';
import { blockedNotice } from './apply-status.js';
import {venueLabel} from './value-policy.js';
import { checkedPartial, confirmationKeyboard, confirmationText, mayConfirm, partialError, researchOptions, sameResearchSlots, slotTarget, summarizePartial } from './research-confirmation.js';
import {isPartialResearch} from './partial-plan.js';
import {verifiedWhileBlocked} from './daily-slots.js';
import { evidenceLabel, researchText, researchDetails } from './portfolio-research.js';

const money = value => value != null && Number.isFinite(Number(value))
 ? `${Number(value).toFixed(2)} TON` : '—';
const dateText = value => new Intl.DateTimeFormat('ru-RU',{
 dateStyle:'short',timeStyle:'short',timeZone:'Europe/Moscow',
}).format(new Date(value))+' МСК';

export async function dashboard({store,key}) {
 const [positions,paused,report,lastSuccess,run,plan] = await Promise.all([
  readPositions(key),store.isPaused(),store.getReport(),store.getLastSuccessfulReport(),
  store.getResearchRun(),store.getActiveResearchPlan(),
 ]);
 const successful = report?.status==='completed' ? report : lastSuccess;
 const research = run?.finishedAt ? `Завершён ${dateText(run.finishedAt)}, ${run.limitSearch&&run.partialPreview?.additions?
  'новых ставок предложено '+run.partialPreview.additions.length:'подобрано '+run.selected.length+'/'+slotTarget(run)}.`
  : run?.limitSearch&&run.status==='discovering'?`Обработано коллекций ${run.coverage.length}/${run.discoveryTotal??'?'}. К проверке — ${run.candidates.length}.`
  : run ? `В работе, проверено ${run.index}/${run.candidates.length} сочетаний.` : 'Данных о запуске нет.';
 return [
  paused ? 'Автонастройка на паузе.' : 'Автонастройка разрешена.',
  positions.ok ? `Баланс ${money(positions.balance)}. Ставки включены в ${positions.rows.filter(row=>row.active).length} из ${positions.rows.length} слотов.` : 'Баланс и слоты сейчас недоступны.',
  positions.ok ? `Глобальная автопокупка Gift Satellite ${positions.autobuyEnabled===true?'включена':positions.autobuyEnabled===false?'выключена':'не определена'}.` : null,
  successful?.date ? `Последний успешный пересчёт: ${dateText(successful.date)}.` : 'Данных о последнем успешном пересчёте нет.',
  !paused&&plan?.status==='completed'?'Ежедневный пересчёт разрешён для подтверждённого плана.':null,
  !paused&&plan?.status==='blocked'&&plan.partial?`Пока применение остановлено, к ежедневной проверке допущены только подтверждённые ставки — ${verifiedWhileBlocked(plan).length}.`:null,
  report?.status==='error' ? `Последний сбой пересчёта: ${report.reason||'причина неизвестна'}.` : null,
  report?.status==='in_progress' ? `Идёт вечерняя проверка. Обработано слотов: ${report.checked}.` : null,
  plan?.status==='blocked' ? blockedNotice(plan) : null,
  `Анализ Black. ${research}`,
 ].filter(Boolean).join('\n');
}

// Only retry reads. An uncertain Telegram send or subscription update must
// never be retried by this view. A saved report alone cannot authorize a bid.
async function loadViewState(store){
 const read=()=>Promise.all([store.getResearchRun(),store.getActiveResearchPlan?.(),store.isPaused?.()]);
 try{return await read();}
 catch{
  await new Promise(resolve=>setTimeout(resolve,300));
  return read();
 }
}
async function planInventory(reader,key){
 // readSatellite already retries transport failures and transient HTTP codes.
 try{
  const result=await reader('/user/subscriptions',{},key,'token');
  if(result?.ok&&Array.isArray(result.data))return result.data;
 }catch{}
 return null;
}
export async function planView({store,key,page,reader=readSatellite,now=Date.now()}) {
 const [run,active,paused] = await loadViewState(store);
 if(active?.id&&active.id===run?.id){
  const notice=active.status==='blocked'?blockedNotice(active):active.status==='applying'?
   'Этот план уже применяется. Проверить ход выполнения можно в /applystatus.':
   'Этот план уже обработан. Проверить фактические ставки можно в /applystatus.';
  return {text:[notice,active.status==='blocked'?'Нажмите «Запустить анализ», чтобы собрать новую подборку.':null,
   page===undefined?researchText(run,{offerConfirmation:false}):researchDetails(run,page)].filter(Boolean).join('\n'),options:{}};
 }
 if(paused)return {text:['Автонастройка на паузе. Подтверждение отключено.',
  page===undefined?researchText(run,{offerConfirmation:false}):researchDetails(run,page)].join('\n'),options:{}};
 if(isPartialResearch(run)){
  const body=page===undefined?researchText(run,{offerConfirmation:false}):researchDetails(run,page);
  if(!run.partialPreview||run.partialPreview.error)return {text:[body,confirmationText(run,now)].join('\n'),options:{}};
  const current=await planInventory(reader,key);
  if(!current)return {text:body+'\nЭто сохранённый результат. Не удалось сверить слоты с Gift Satellite. Подтверждение недоступно. Повторите «Посмотреть план».',options:{}};
  try{
   const summary=summarizePartial(checkedPartial(run,current,active,now));
   if(JSON.stringify(summary)!==JSON.stringify(run.partialPreview))throw Error('PARTIAL_SLOTS_CHANGED');
   if(run.limitSearch&&page===undefined)return {text:researchText(run),options:researchOptions(run,now)};
   return {text:[body,confirmationText(run,now)].join('\n'),options:researchOptions(run,now)};
  }catch(error){return {text:partialError(error),options:{}};}
 }
 const canConfirm = run?.scope==='Black' && mayConfirm(run,now);
 const options = canConfirm ? {reply_markup:confirmationKeyboard(run)} : {};
 if(page!==undefined&&!canConfirm)return {text:researchDetails(run,page),options:{}};
 if(!canConfirm) return {text:researchText(run,{offerConfirmation:false})+(run?.status==='completed'?'\nПодбор устарел. Запустите анализ заново.':''),options};
 const current=await planInventory(reader,key);
 if(!current) {
  const saved=page===undefined?researchText(run,{offerConfirmation:false}):researchDetails(run,page);
  return {text:saved+'\nЭто сохранённый результат. Не удалось сверить слоты с Gift Satellite. Подтверждение недоступно. Повторите «Посмотреть план».',options:{}};
 }
 if(!sameResearchSlots(run,current))return {text:'Состав слотов изменился. Нажмите «Запустить анализ», чтобы подобрать подарки на все текущие слоты.',options:{}};
 if(page!==undefined)return {text:researchDetails(run,page),options};
 const rows = assignResearchSlots(run.selected,current);
 const selectedByGift = new Map(run.selected.map(row=>[JSON.stringify([row.collection,row.model,row.backdrop]),row]));
 const lines = rows.map(row=>{
  const slot = current[row.slot-1];
  const before = slot.collectionName ? `${slot.collectionName} / ${slot.modelNames?.join(', ')||'любая модель'} / ${slot.backdropNames?.join(', ')||'любой фон'}` : 'пустой слот';
  const after = `${row.collection} / ${row.model} / ${row.backdrop}${row.venue?' · '+venueLabel(row.venue)+(row.allowWatch?' · резерв':''):''}`;
  const previous = slot.portalsAutobuy ? money(slot.portalsAutobuyMaxPrice) : 'выкл.';
  const evidence = selectedByGift.get(JSON.stringify([row.collection,row.model,row.backdrop]))?.evidence;
  return `${row.slot}. ${before===after?after:`${before} → ${after}`}. ${previous} → потолок ${money(row.ceiling)}${evidence?` · ${evidenceLabel(evidence.tier)}`:''}.`;
 });
 const date = dateText(run.finishedAt);
 return {text:[`План Black на ${rows.length} слотов. Анализ завершён ${date}.`,...lines,confirmationText(run,now)].join('\n'),options};
}
