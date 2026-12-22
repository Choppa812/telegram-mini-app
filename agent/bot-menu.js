const buttons = {
 status:'Статус и баланс',
 start:'Запустить анализ',
 plan:'Посмотреть план',
 chances:'Шансы покупки',
 trades:'Журнал сделок',
 paper:'Виртуальная торговля',
 paperPlan:'Виртуальные ставки',
 slots:'Сверить слоты',
 confirm:'Подтвердить этот план',
 pause:'Пауза',
 resume:'Продолжить',
};

export function menuKeyboard(token, pageCount=token?4:0) {
 const keyboard = [[buttons.status,buttons.start],[buttons.plan,buttons.chances],[buttons.trades,buttons.slots],[buttons.paper,buttons.paperPlan],[buttons.pause,buttons.resume]];
 if(token || pageCount) {
  const pages=Array.from({length:Math.min(pageCount,12)},(_,index)=>`Основания ${index+1}`);
  const rows=[];
  for(let index=0;index<pages.length;index+=4)rows.push(pages.slice(index,index+4));
  keyboard.splice(2,0,...rows,...(token?[[`${buttons.confirm} · ${token}`]]:[]));
 }
 return {keyboard:keyboard.map(row=>row.map(text=>({text}))),resize_keyboard:true,is_persistent:true};
}

export function menuCommand(text) {
 const commands = {
  [buttons.status]:'/dashboard', [buttons.start]:'/researchall', [buttons.plan]:'/plan', [buttons.chances]:'/buychances', [buttons.trades]:'/trades',
  [buttons.slots]:'/applystatus', [buttons.paper]:'/paper', [buttons.paperPlan]:'/paperplan', [buttons.pause]:'/pause', [buttons.resume]:'/resume',
 };
 if(Object.hasOwn(commands,text)) return commands[text];
 const page = /^Основания ([1-9]\d*)$/.exec(text);
 if(page) return `/researchdetails ${Number(page[1])-1}`;
 const confirmation = /^Подтвердить этот план · ([a-f0-9]{16})$/.exec(text);
 return confirmation ? `/confirmplan ${confirmation[1]}` : text;
}
