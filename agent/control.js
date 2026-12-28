import { splitTelegramText } from './portfolio-research.js';
import { menuCommand } from './bot-menu.js';
import {learningText} from './learning.js';
import {stopPendingAuto} from './automatic.js';

export const STOP_NOTICE = 'Автонастройка и ежедневные сообщения остановлены до /resume. Уже отправленный запрос может завершиться. Автопокупка в Gift Satellite продолжает работать по ранее установленным лимитам.';

function safeFailureCode(error) {
  const message = String(error?.message || 'UNEXPECTED_ERROR');
  const safe = new Set(['ACCOUNT_READ_FAILED','ACCOUNT_REREAD_FAILED','EXACT_SALES_UNAVAILABLE','EXACT_MARKET_UNAVAILABLE','EXACT_MARKET_EMPTY','BLACK_MARKET_EMPTY','INVALID_MARKET','INVALID_MARKET_BACKDROP','INVALID_HISTORY','INVALID_HISTORY_DATE','UNSORTED_HISTORY','INVALID_VARIANT_HISTORY','INVALID_VARIANT_DATE','UNSORTED_VARIANT_HISTORY','INVALID_BALANCE','INVALID_PRICE','INVALID_ACTIVE_SLOT','BALANCE_CHANGED_BEFORE_WRITE','SLOT_CHANGED','SLOT_CHANGED_DURING_ANALYSIS','SLOT_ALREADY_ACTIVE','ACTIVE_MODELS_CHANGED','SLOT_QUANTITY_CHANGED','GLOBAL_AUTOBUY_DISABLED','DISABLE_NOT_VERIFIED','PORTFOLIO_WRITE_NOT_VERIFIED','PRIVATE_PORTFOLIO_PLAN_MISSING','INVALID_PRIVATE_PORTFOLIO_PLAN','COMPETITIVE_PLAN_NOT_PUBLISHED','AUTOMATION_PAUSED','INVALID_REPORT']);
  if (safe.has(message)) return message;
  const provider = /^(MARKET|UPDATE)_(429|500|502|503|504)(?:_|$)/.exec(message);
  return provider ? `${provider[1]}_${provider[2]}` : 'UNEXPECTED_ERROR';
}

export function reportText(report) {
  if (!report) return 'Отчётов пока нет.';
  if(report.status==='completed'&&Number.isInteger(report.checked)){
    const time=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
    const at=Number.isFinite(Date.parse(report.date))?' · '+time.format(Date.parse(report.date))+' МСК':'';
      const details=(report.details??[]).filter(s=>/неподтвержд|не подтвержд|сбой|требуется|без изменений из-за|По API включено/i.test(s));
    return [`Пересчёт Black${at}`,`Проверено ${report.checked} · изменений ${report.changed??0}`,
      ...details.slice(-2),'Сверить слоты · /applystatus'].join('\n');
  }
  const states = { in_progress:'Проверка слотов продолжается', paused: 'Автонастройка на паузе', disconnected: 'API Gift Satellite ещё не подключён', blocked: 'Настройка цен заблокирована', completed: 'Настройка завершена', error: 'Проверка не завершена' };
  return [
    `Gift Satellite — ежедневный отчёт\n${report.date}`,
    states[report.status] || 'Неизвестный результат',
    Number.isInteger(report.checked) ? `Проверено слотов: ${report.checked}` : null,
    Number.isInteger(report.changed) ? `Изменено лимитов: ${report.changed}` : null,
    Number.isInteger(report.skipped) ? `Пропущено: ${report.skipped}` : null,
    Array.isArray(report.details) ? report.details.join('\n') : null,
    report.reason === 'api_authorization_failed' ? 'Gift Satellite отклонил постоянный API-ключ. Требуется документированный формат авторизации.' : null,
    report.reason === 'write_contract_unverified' ? 'Чтение API доступно; метод изменения лимитов ещё не проверен.' : null,
    report.status === 'blocked' ? 'Цены в реальном приложении не изменялись.' : null,
    report.status === 'disconnected' ? 'Цены в реальном приложении не изменялись.' : null,
    report.status === 'error' ? `Проверка прервана: ${report.reason || 'UNEXPECTED_ERROR'}. Подтверждено изменений: ${report.changed ?? 0}. ${report.retryPending ? 'Повторная проверка запланирована.' : 'Повторная проверка не удалась; требуется вмешательство.'}` : null,
    '/status — состояние · /pause — остановить · /resume — возобновить',
  ].filter(Boolean).join('\n');
}

export async function handleCommand(update, { ownerId, store, send, checkApi, marketOverview, floorOverview, highBlackFloors, inspectGift, feeOverview, turnoverOverview, blackDailySales, blackScan, positionsOverview, blackModels, modelMarkets, crossMarket, variantLeads, variantDetail, variantCross, applyBlack, apply28, applyAll, applyCompetitive, applyPrestige, cleanBlack, catalogScan, catalogAll, reviewCatalog, applyApproved, research28, researchStatus, researchDetails, applyResearch, applyStatus, dashboard, planView, buyChances }) {
  let m = update?.message;
  if (!ownerId || m?.chat?.type !== 'private' || String(m?.from?.id) !== String(ownerId) || String(m?.chat?.id) !== String(ownerId)) return false;
  m = {...m,text:menuCommand(typeof m.text==='string' ? m.text.trim() : '')};
  const command = (m.text || '').trim().split(/\s/)[0].split('@')[0].toLowerCase();
  if (!Number.isSafeInteger(update.update_id)) return false;
  if(command==='/learning'){
    await send(learningText(await store.getLearning()));return true;
  }
  if(command==='/manual'||command==='/auto'){
    const enabled=command==='/auto';
    if(enabled&&m.text.trim()!=='/auto Black'){
      await send('Авто · реальные покупки Black в пределах свободного баланса, до 3 моделей коллекции. Продажи вручную. Для включения отправьте /auto Black.');
      return true;
    }
    const saved=await store.setAutopilot(update.update_id,enabled);
    const actual=await store.isAutopilotEnabled();
    if(!actual&&!enabled)await stopPendingAuto(store);
    if(!saved)return true;
    await send(actual?'Подбор по расписанию включён. Пауза и действующие ставки сохранены.':
      'Новые ставки по согласованию. Действующие заявки сохранены. Вернуть автоподбор · /auto');
    return true;
  }
  if(command==='/buychances'){
    let report;
    try { report=await buyChances(); }
    catch { report='Не удалось запустить отчёт «Шансы покупки». Попробуйте ещё раз.'; }
    await send(report);
    return true;
  }
  if(command==='/dashboard'||command==='/plan'){
    try {
      if(command==='/dashboard') await send(await dashboard());
      else {
        const view=await planView();
        const parts=splitTelegramText(view.text);
        for(const [index,part] of parts.entries())await send(part,index===parts.length-1?view.options:undefined);
      }
    } catch { await send('Не удалось загрузить данные. Повторите запрос через меню.'); }
    return true;
  }
  if (!['/start', '/help', '/status', '/report', '/pause', '/resume', '/checkapi', '/market', '/floors', '/highfloors', '/inspect', '/fees', '/rank', '/blackday', '/blackscan', '/blackscan90', '/positions', '/models', '/marketsales', '/cross', '/variants', '/variant', '/variantcross', '/applyblack', '/apply28', '/applyall', '/applycompetitive', '/applyprestige', '/blackclean', '/catalogscan', '/catalogall', '/catalogreport', '/catalogreview', '/applyapproved', '/research28', '/researchstatus', '/applyresearch28', '/researchdiverse', '/applystatus', '/researchaudit', '/researchfill', '/researchall', '/researchdetails', '/researchretry', '/confirmplan'].includes(command)) return false;
  if(['/applyapproved','/applyblack','/apply28','/applyall','/applycompetitive','/applyprestige','/blackclean'].includes(command)&&await store.getActiveResearchPlan?.()){
    await send('Для аккаунта уже опубликован план. Старые команды отключены. Нажмите «Сверить слоты» для проверки текущих ставок.');
    return true;
  }
  if(command==='/applystatus'){
 try{for(const part of splitTelegramText(await applyStatus()||'Применение полного плана ещё не запускалось.'))await send(part);}catch{await send('Не удалось проверить фактическое состояние через API. Слоты не менялись.');}
 }else if(command==='/researchdetails'){
 const arg=(m.text||'').trim().split(/\s+/)[1];const page=Number(arg);
 if(!arg||!Number.isSafeInteger(page)||page<0)await send('Укажите номер страницы, например /researchdetails 0.');
 else try{
   const view=planView ? await planView(page) : {text:await researchDetails(page)};
   for(const part of splitTelegramText(view.text))await send(part,view.options);
 }catch{await send('Детали подбора недоступны. Слоты не менялись.');}
 }else if(command==='/applyresearch28'||command==='/confirmplan'){
 if(await store.isPaused())await send('Автонастройка на паузе.');
 else try{const token=command==='/confirmplan'?(m.text||'').trim().split(/\s+/)[1]:undefined; if(command==='/confirmplan'&&!/^[a-f0-9]{16}$/.test(token||''))await send('Откройте «Посмотреть план» и используйте кнопку подтверждения.');else await send(await applyResearch(token));}catch{await send('Не удалось подтвердить запуск. Нажмите «Сверить слоты», затем «Посмотреть план» для проверки состояния.');}
 }else if(command==='/research28'||command==='/researchstatus'||command==='/researchdiverse'||command==='/researchaudit'||command==='/researchfill'||command==='/researchall'||command==='/researchretry'){
 try{const report=command==='/researchstatus'?await researchStatus():await research28(command==='/researchdiverse',command==='/researchaudit',command==='/researchfill',command==='/researchall',command==='/researchretry');for(const part of splitTelegramText(report))await send(part);}catch(error){const code=/^(ACCOUNT_READ_FAILED|INVALID_BALANCE|RESEARCH_BUSY|STORE_UNAVAILABLE|STORE_COMMAND_FAILED|SATELLITE_CONFIGURATION_MISSING)$/.test(error.message)?error.message:'RESEARCH_UNAVAILABLE';await send('Подбор портфеля недоступен: '+code+'. Слоты не менялись.');}
 }else if(command==='/applyapproved'){
 if(await store.isPaused())await send('Автонастройка на паузе.');
 else try{const row=await applyApproved({beforeWrite:async()=>{if(await store.isPaused())throw new Error('AUTOMATION_PAUSED');}});await send('Trapped Heart / Heartworm / Desert Sand: '+(row.changed?'изменено':row.reason)+'; цена '+(row.price??'—')+' TON. Результат проверен API.');}catch(error){await send('Настройка не завершена: '+safeFailureCode(error));}
 }else if(command==='/catalogreport'||command==='/catalogreview'){
 const arg=(m.text||'').trim().split(/\s+/)[1];
 try{await send(await reviewCatalog(command==='/catalogreport'?null:Number(arg)));}catch{await send('Анализ сохранённого каталога недоступен. Слоты не менялись.');}
 } else if (command === '/catalogall') {
    try{await send(await catalogAll());}catch{await send('Полный сбор не запущен. Слоты не менялись.');}
  } else if (command === '/catalogscan') {
    const index=Number((m.text||'').trim().split(/\s+/)[1]||0);
    if(!Number.isSafeInteger(index)||index<0)await send('Укажите индекс коллекции от 0.');
    else try {await send(await catalogScan(index));}catch{await send('Сбор каталога не завершён. Слоты не менялись.');}
  } else if (command === '/applyprestige') {
    if(await store.isPaused())await send('Автонастройка на паузе. Для изменения слотов сначала /resume.');
    else try {
      const result=await applyPrestige({beforeWrite:async()=>{if(await store.isPaused())throw new Error('AUTOMATION_PAUSED');}});
      await store.saveReport({date:new Date().toISOString(),status:'completed',checked:result.checked,changed:result.changed,skipped:result.skipped,details:result.details});
      await send(`Престижные модели: изменено ${result.changed}, без изменений ${result.skipped}.\n${result.details.join('\n')}\nКаждая запись проверена повторным чтением API.`);
    } catch(error){await send(`Настройка престижных моделей прервана: ${String(error?.message||'ERROR').replace(/[^\p{L}\p{N}_ .,;:()\[\]-]/gu,'').slice(0,150)}. Проверьте /positions.`);}
  } else if (command === '/applycompetitive') {
    if(await store.isPaused())await send('Автонастройка на паузе. Для изменения слотов сначала /resume.');
    else {
      const lease=await store.claimCompetitive?.(update.update_id);
      if(store.claimCompetitive&&!lease)return true;
      try {
        const result=await applyCompetitive({beforeWrite:async()=>{if(await store.isPaused())throw new Error('AUTOMATION_PAUSED');}});
        await store.saveReport({date:new Date().toISOString(),status:'completed',checked:result.checked,changed:result.changed,skipped:result.skipped,details:result.details});
        await send(`Точные модели Black: изменено ${result.changed}, без изменений ${result.skipped}.\n${result.details.join('\n')}\nКаждая запись проверена повторным чтением API.`);
      } catch(error){await send(`Настройка точных моделей прервана: ${String(error?.message||'ERROR').replace(/[^\p{L}\p{N}_ .,;:()\[\]-]/gu,'').slice(0,150)}. Проверьте /positions.`);}
      finally {if(lease)await store.releaseCompetitive(lease);}
    }
  } else if (command === '/applyall') {
    if(await store.isPaused())await send('Автонастройка на паузе. Для изменения слотов сначала /resume.');
    else {
      const lease=await store.claimFullPortfolio?.(update.update_id);
      if(store.claimFullPortfolio&&!lease)return true;
      let progress={checked:0,changed:0,skipped:0,details:[]};
      try {
        const result=await applyAll({
          beforeWrite:async()=>{if(await store.isPaused())throw new Error('AUTOMATION_PAUSED');},
          onProgress:async state=>{progress=state;await store.saveReport({date:new Date().toISOString(),status:'in_progress',...state});},
        });
        await store.enablePortfolio();
        await store.saveReport({date:new Date().toISOString(),status:'completed',...result});
        await send(`Black — проверены все 28 слотов: изменено ${result.changed}, пропущено ${result.skipped}.\n${result.details.join('\n')}\nИзменения подтверждены повторным чтением API.`);
      } catch(error){
        const reason=safeFailureCode(error);
        await store.saveReport({date:new Date().toISOString(),status:'error',...progress,reason});
        await send(`Black — настройка 28 прервана после ${progress.checked} слотов; подтверждено изменений: ${progress.changed}. Причина: ${reason}. Проверьте /report и /positions.`);
      } finally {if(lease)await store.releaseFullPortfolio(lease);}
    }
  } else if (command === '/apply28') {
    const batch=Number((m.text||'').trim().replace(/^\S+\s*/,'').trim());
    if(!/\s+[0-6]\s*$/.test(m.text||''))await send('Укажите пакет от 0 до 6: /apply28 0');
    else if(await store.isPaused())await send('Автонастройка на паузе. Для изменения слотов сначала /resume.');
    else try {
      const result=await apply28({batch,beforeWrite:async()=>{if(await store.isPaused())throw new Error('AUTOMATION_PAUSED');}});
      await store.enablePortfolio();
      const report={date:new Date().toISOString(),status:'completed',checked:result.checked,changed:result.changed,skipped:result.skipped,details:result.details};
      await store.saveReport(report);
      await send(`Black — настройка 28 слотов: изменено ${result.changed}, пропущено ${result.skipped}.\n${result.details.join('\n')}\nКаждая запись проверена повторным чтением API.`);
    } catch(error){await send(`Black — настройка 28 прервана: ${String(error?.message||'ERROR').replace(/[^\p{L}\p{N}_ .,;:()\[\]-]/gu,'').slice(0,150)}. Проверьте /positions.`);}
  } else if (command === '/blackclean') {
    const batch=Number((m.text||'').trim().replace(/^\S+\s*/,'').trim());
    if(!Number.isInteger(batch)||batch<0||batch>10)await send('Укажите пакет: /blackclean 0');
    else if(await store.isPaused())await send('Автонастройка на паузе. Для изменения слотов сначала /resume.');
    else try {
      const result=await cleanBlack(batch,{beforeWrite:async()=>{if(await store.isPaused())throw new Error('AUTOMATION_PAUSED');}});
      await send(`Black — очистка ${batch}: ${result.details.join('; ')}. Осталось просмотреть ${result.remaining}.`);
    } catch(error){await send(`Black — очистка прервана: ${String(error?.message||'ERROR').replace(/[^\p{L}\p{N}_ .,;:()\[\]-]/gu,'').slice(0,150)}. Проверьте /positions.`);}
  } else if (command === '/applyblack') {
    if (await store.isPaused()) await send('Автонастройка на паузе. Для изменения слотов сначала /resume.');
    else try {
      const result=await applyBlack({ beforeWrite:async()=>{if(await store.isPaused())throw new Error('AUTOMATION_PAUSED');} });
      const report={date:new Date().toISOString(),status:'completed',checked:result.checked,changed:result.changed,skipped:result.skipped,details:result.details};
      await store.saveReport(report);
      await send(`Black — настройка завершена. Изменено ${result.changed}, без изменений ${result.skipped}.\n${result.details.join('\n')}\nПроверено повторным чтением API.`);
    } catch (error) { await send(`Black — настройка прервана: ${String(error?.message||'ERROR').replace(/[^\p{L}\p{N}_ .,;:()\[\]-]/gu,'').slice(0,150)}. Проверьте /positions Vice Cream и /positions Chill Flame.`); }
  } else if (command === '/positions') {
    const filter=(m.text||'').trim().replace(/^\S+\s*/,'').trim();
    try { for(const part of splitTelegramText(await positionsOverview(filter)))await send(part); }
    catch { await send('Текущие слоты не удалось прочитать.'); }
  } else if (command === '/highfloors') {
    try { await send(await highBlackFloors()); }
    catch { await send('Флоры Black от 50 TON не удалось прочитать. Слоты не менялись.'); }
  } else if (command === '/variants') {
    const collection=(m.text||'').trim().replace(/^\S+\s*/,'').trim();
    if(!collection)await send('Укажите коллекцию: /variants Pool Float');
    else try { await send(await variantLeads(collection)); }
    catch { await send('Варианты не удалось проверить. Слоты не менялись.'); }
  } else if (command === '/variant' || command === '/variantcross') {
    const [collection,model,backdrop]=(m.text||'').trim().replace(/^\S+\s*/,'').split('|').map(x=>x.trim());
    if(!collection||!model||!backdrop)await send(`Укажите коллекцию, модель и фон: ${command} Pool Float | Sebastian | Black`);
    else try { await send(await (command==='/variant'?variantDetail(collection,model,backdrop):variantCross(collection,model,backdrop))); }
    catch { await send('Сочетание модели и фона не удалось проверить. Слоты не менялись.'); }
  } else if (command === '/models') {
    const collection=(m.text||'').trim().replace(/^\S+\s*/,'').trim();
    if(!collection)await send('Укажите коллекцию: /models Vice Cream');
    else try { await send(await blackModels(collection)); }
    catch { await send('Модели Black не удалось проверить. Слоты не менялись.'); }
  } else if (command === '/cross') {
    const [collection, modelText = ''] = (m.text || '').trim().replace(/^\S+\s*/, '').split('|');
    if (!collection?.trim()) await send('Укажите коллекцию: /cross Vice Cream | Birthday,Sushi');
    else try { await send(await crossMarket(collection.trim(), modelText.split(',').map(x => x.trim()).filter(Boolean))); }
    catch { await send('Цены Black по площадкам не удалось проверить. Слоты не менялись.'); }
  } else if (command === '/marketsales') {
    const collection=(m.text||'').trim().replace(/^\S+\s*/,'').trim();
    if(!collection)await send('Укажите коллекцию: /marketsales Vice Cream');
    else try { await send(await modelMarkets(collection)); }
    catch { await send('Продажи Black по площадкам не удалось проверить. Слоты не менялись.'); }
  } else if (command === '/blackscan' || command === '/blackscan90') {
    const index = Number((m.text || '').trim().replace(/^\S+\s*/, '').trim());
    if (!Number.isInteger(index) || index < 0 || index > 30) await send('Укажите номер пакета от 0: /blackscan 0');
    else try { await send(await blackScan(index, command === '/blackscan90' ? 90 : 50)); }
    catch { await send('Сканирование Black не удалось завершить. Слоты не менялись.'); }
  } else if (command === '/blackday') {
    const collection = (m.text || '').trim().replace(/^\S+\s*/, '').trim();
    if (!collection) await send('Укажите коллекцию: /blackday Vice Cream');
    else try { await send(await blackDailySales(collection)); }
    catch { await send('Продажи Black не удалось проверить. Слоты не менялись.'); }
  } else if (command === '/rank') {
    try { await send(await turnoverOverview()); }
    catch { await send('Частоту продаж не удалось проверить. Слоты не менялись.'); }
  } else if (command === '/fees') {
    try { await send(await feeOverview()); }
    catch { await send('Комиссии не удалось проверить. Слоты не менялись.'); }
  } else if (command === '/inspect') {
    const collection = (m.text || '').trim().replace(/^\S+\s*/, '').trim();
    if (!collection) await send('Укажите коллекцию после команды: /inspect B-Day Candle');
    else try { await send(await inspectGift(collection)); }
    catch { await send('Не удалось проверить коллекцию. Укажите её точное название; слоты не менялись.'); }
  } else if (command === '/floors') {
    try { await send(await floorOverview()); }
    catch { await send('Минимальные цены не удалось получить. Слоты не менялись.'); }
  } else if (command === '/market') {
    try { await send(await marketOverview()); }
    catch { await send('Обзор рынка не завершён: ошибка соединения или ответа. Слоты не менялись.'); }
  } else if (command === '/checkapi') {
    try {
      const result = await checkApi?.();
      await send(result?.ok ? `API: чтение доступно. Слотов: ${result.slots}. Коллекций: ${result.collections?.count ?? 0} (HTTP ${result.collections?.status ?? '?'}). Офферов: ${result.offers?.count ?? 0} (HTTP ${result.offers?.status ?? '?'}). Изменения цен не выполнялись.` : `API: доступ не подтверждён. ${(result?.attempts || []).map(a=>`${a.mode}: HTTP ${a.status}`).join('; ')}. Проверены только запросы чтения, цены не менялись.`);
    } catch { await send('Проверка API не завершена: ошибка соединения или ответа. Цены не менялись.'); }
  } else if (command === '/pause' || command === '/resume') {
    const applied = await store.command(update.update_id, command === '/pause');
    const paused = await store.isPaused();
    if(applied&&!paused&&(await store.getActiveResearchPlan?.())?.status==='applying'){
      try{await applyResearch?.();}catch{await send('Не удалось продолжить применение портфеля. Повторите /applyresearch28.');}
    }
    await send(applied ? (paused ? STOP_NOTICE : 'Автонастройка разрешена. Следующая проверка — по ежедневному расписанию Vercel.') : `Повторная или устаревшая команда пропущена. Автонастройка ${paused ? 'на паузе' : 'разрешена'}.`);
  } else if (command === '/report') {
    await send((await applyStatus?.())||reportText(await store.getReport()));
  } else {
    await send(`Автонастройка: ${(await store.isPaused()) ? 'на паузе' : 'разрешена'}.\n${(await applyStatus?.())||reportText(await store.getReport())}\n/pause — остановить изменение лимитов\n/resume — разрешить ежедневную настройку\n/report — последний отчёт\n/market — обзор рынка без изменений`);
  }
  return true;
}

// Every provider write must call the pause guard immediately beforehand.
export async function dailyReport({ store, send, run, now = new Date(), notifyOnError = true, cumulative = false }) {
  // Paused cron invocations are silent and do not consume the day's run.
  if (await store.isPaused()) return { status: 'paused', silent: true };
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const lease = await store.claimDay(day);
  if (!lease) return { duplicate: true };
  try {
    const cached = await store.getDayReport(day);
    if (cached) {
      if (await store.isPaused()) return { status: 'paused', silent: true };
      await send(reportText(cached));
      await store.finishDay(day);
      return cached;
    }
    const previous = cumulative ? null : await store.getReport();
    const previousChanges = previous?.status === 'error' && Number.isFinite(Date.parse(previous.date)) && new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(previous.date))===day ? (previous.changed || 0) : 0;
    const previousDetails = previousChanges ? (previous.details || []) : [];
    const report = { date: now.toISOString(), status: 'disconnected' };
    try {
      if (await store.isPaused()) report.status = 'paused';
      else if (run) {
        const beforeWrite = async () => {
          if (await store.isPaused()) throw new Error('AUTOMATION_PAUSED');
        };
        const onProgress = progress => {
          for (const key of ['checked', 'changed', 'skipped']) {
            if (Number.isSafeInteger(progress?.[key]) && progress[key] >= 0) report[key] = key === 'changed' ? previousChanges + progress[key] : progress[key];
          }
          if (Array.isArray(progress?.details)) report.details = [...previousDetails,...progress.details].slice(-10).map(String);
        };
        const result = await run({ beforeWrite, onProgress });
        if(result.status==='in_progress'){
          onProgress(result);
          report.status='in_progress';
          await store.saveReport(report);
          return report;
        }
        for (const key of ['checked', 'changed', 'skipped']) {
          if (!Number.isSafeInteger(result?.[key]) || result[key] < 0) throw new Error('INVALID_REPORT');
          report[key] = key === 'changed' ? previousChanges + result[key] : result[key];
        }
        if (Array.isArray(result.details)) report.details = [...previousDetails,...result.details].slice(-10).map(String);
        report.status = result.status === 'blocked' ? 'blocked' : 'completed';
        if (['api_authorization_failed', 'write_contract_unverified'].includes(result.reason)) report.reason = result.reason;
      }
    } catch (error) {
      report.status = (await store.isPaused()) ? 'paused' : 'error';
      if (report.status === 'error') {
        report.reason = safeFailureCode(error);
        report.retryPending = !notifyOnError;
      }
    }
    await store.saveReport(report);
    if (await store.isPaused()) return { ...report, silent: true };
    if (report.status === 'error') {
      if (notifyOnError) await send(reportText(report));
      return { ...report, retryable: true, silent: !notifyOnError };
    }
    await store.saveDayReport(day, report);
    if(report.status==='completed' && store.saveLastSuccessfulReport) {
      try { await store.saveLastSuccessfulReport(report); } catch {}
    }
    await send(reportText(report));
    await store.finishDay(day);
    return report;
  } finally {
    await store.releaseDay(day, lease);
  }
}
