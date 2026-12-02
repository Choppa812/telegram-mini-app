import { dailyReport } from '../control.js';
import { runtime, sameSecret } from '../runtime.js';
import { applyPortfolio, applyBasePortfolio } from '../portfolio.js';
export function createDailyHandler({ notifyOnError = false } = {}) { return async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).end();
  if (!process.env.CRON_SECRET || !sameSecret(req.headers.authorization, `Bearer ${process.env.CRON_SECRET}`)) return res.status(401).end();
  let context, lease;
  try {
    context=runtime();
    lease=await context.store.acquireBidLease();
    if(!lease)return res.status(503).json({ok:false,status:'bid_update_in_progress'});
    const result = await dailyReport({ ...context, notifyOnError, run: process.env.GIFT_SATELLITE_API_KEY ? async ({beforeWrite,onProgress}) => {
      const key=process.env.GIFT_SATELLITE_API_KEY;
      const canonical=await context.store.getActiveResearchPlan();
      if(canonical){
        if(canonical.status==='blocked')return {status:'blocked',checked:0,changed:0,skipped:0,
          details:['Прежний план остановлен. Новый подбор доступен через /researchstatus. Повторное применение прежнего плана заблокировано.']};
        if(canonical.status!=='completed')throw Error('INITIAL_APPLY_RUNNING');
        return {status:'completed',...await applyPortfolio(key,{portfolio:canonical.rows,beforeWrite,onProgress,continueOnMarketError:true})};
      }
      const existing=await applyBasePortfolio(key,{beforeWrite,onProgress});
      if(!await context.store.isPortfolioEnabled())return {status:'completed',...existing};
      const additions=await applyPortfolio(key,{beforeWrite,onProgress:progress=>onProgress({checked:existing.checked+progress.checked,changed:existing.changed+progress.changed,skipped:existing.skipped+progress.skipped,details:[...existing.details,...progress.details]})});
      return {status:'completed',checked:existing.checked+additions.checked,
        changed:existing.changed+additions.changed,skipped:existing.skipped+additions.skipped,
        details:[...existing.details,...additions.details]};
    } : undefined });
    return res.status(result.status === 'error' ? 503 : 200).json({ ok: result.status !== 'error', status: result.status, duplicate: Boolean(result.duplicate), retryable: Boolean(result.retryable) });
  } catch {
    return res.status(503).json({ ok: false });
  } finally {
    if(lease)await context.store.releaseBidLease(lease).catch(()=>{});
  }
}; }
export default createDailyHandler();
