import {resumeVerifiedPlan} from './research-recovery.js';
import {researchToken} from './research-confirmation.js';

// Only the owner can request a check. A successful check alone is not
// permission to submit pending bids. Bind continuation to this exact plan.
export async function handleRecovery(update,context){
 const message=update?.message,owner=context.ownerId;
 if(!owner||!Number.isSafeInteger(update.update_id)||message?.chat?.type!=='private'||
   String(message.chat.id)!==String(owner)||String(message.from?.id)!==String(owner))return false;
 const match=/^\/(checkrecovery|continueplan)(?: ([a-f0-9]{16}))?$/.exec(message.text?.trim?.()??'');
 if(!match)return false;
 const dryRun=match[1]==='checkrecovery';
 if(!dryRun&&!match[2]){
  await context.send('Сначала запросите /checkrecovery для сверки остановленной записи.');
  return true;
 }
 let result;
 try{
  const run=dryRun?await context.store.getResearchRun():null;
  const confirmation=dryRun&&run?.partialPreview?.additions?.length?researchToken(run):match[2];
  result=await resumeVerifiedPlan({...context,confirmation,dryRun});
  if(dryRun&&confirmation&&result.includes('подтверждён двумя чтениями API')){
   result+=`\nТолько для продолжения уже одобренных реальных ставок с повторной проверкой рынка и баланса отправьте полную команду\n/continueplan ${confirmation}`;
  }
 }catch{result='Не удалось завершить сверку. Проверьте /applystatus перед следующими действиями.';}
 await context.send(result);
 return true;
}
