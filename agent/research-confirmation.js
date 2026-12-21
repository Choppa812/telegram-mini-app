import {createHash} from 'node:crypto';
import {menuKeyboard} from './bot-menu.js';

export const slotTarget = run => run?.slotTarget ?? 28;
export const researchPageCount = run => Math.ceil((run?.selected?.length||0)/7);

export function sameResearchSlots(run, slots) {
 if(run?.slotTarget===undefined)return slots.length===slotTarget(run);
 const expected = new Set(run.slots.map(slot=>slot._id));
 return slots.length===slotTarget(run)&&expected.size===slots.length&&
  new Set(slots.map(slot=>slot._id)).size===slots.length&&slots.every(slot=>expected.has(slot._id));
}

export function researchToken(run){
 return createHash('sha256').update(JSON.stringify({id:run.id,scope:run.scope,
  caps:run.collectionCaps,selected:run.selected.map(r=>[r.collection,r.model,r.backdrop,r.ceiling,
   ...(r.value?[r.value.market,r.value.watch,r.value.buyFee,r.value.sellFee,r.value.transfer,r.value.delayHours]:[])]),
  ...(run.slotTarget!==undefined?{slots:run.slots.map(slot=>slot._id).sort()}:{}),
 })).digest('hex').slice(0,16);
}
export function confirmationText(run,now=Date.now()){
 if(!run||run.status!=='completed'||run.selected?.length!==slotTarget(run))return 'Подбор ещё не готов: /researchstatus — состояние.';
 if(!Number.isFinite(run.finishedAt)||now-run.finishedAt>86400000||run.finishedAt>now)return 'Подбор устарел. Дождитесь нового ежедневного анализа. Слоты не менялись.';
 const reserves=run.selected.filter(row=>row.value?.watch||row.evidence?.tier===0).length;
 if(run.selected.some(r=>r.value))return [
  `Проверить расчёты можно кнопками «Основания». С повторным спросом ${run.selected.length-reserves}, в резерве ${reserves}.`,
  reserves?'Подтверждение включает и резерв. В нём есть спрос на модель, но мало повторных примеров выгодной покупки с последующей продажей.':null,
  'Кнопка «Подтвердить этот план» разрешает реальные покупки только на указанных площадках до указанных потолков. Перед записью проверю продажи, предложения и баланс.',
  `/confirmplan ${researchToken(run)}`,
 ].filter(Boolean).join('\n');
 const legacyNote=run.fullCatalog?'Этот план рассчитан по прежним правилам. В нём нет ограничения покупки одной площадкой. Для нового расчёта нажмите «Запустить анализ» или дождитесь вечернего подбора.\n':'';
 const reserveNote=reserves===run.selected.length&&reserves>0?
  `Все позиции в резерве (${reserves} из ${reserves}). За неделю ни у одной модели не подтвердились и покупка по ставке, и подходящие продажи на той же площадке. Подтверждение разрешит автопокупку и для этих позиций.\n`:
  reserves?`В плане резервных позиций ${reserves}. Для них не подтверждена покупка и перепродажа на одной площадке по расчётной ставке.\n`:'';
 return `${legacyNote}Проверить основания: /researchdetails 0–${researchPageCount(run)-1}.\n${reserveNote}Подтвердить этот план и выставить автобай:\n/confirmplan ${researchToken(run)}\nПеред применением рынок и баланс проверяются заново. Цены могут быть ниже указанных потолков; слабые сочетания не включаются.`;
}
export function confirmationKeyboard(run){
 return menuKeyboard(researchToken(run),researchPageCount(run));
}
