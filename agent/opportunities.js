import { competitivePrice } from './competitive.js';
import { LISTING_MARKETS } from './cross.js';

export const BUY_FEE = 0.03;
const SELL_RESERVE = 0.02;
export const BUY_MARKETS = {telegram:'autobuyTg',portals:'autobuyPortals',mrkt:'autobuyMrkt'};
export const marketName = name => {
  const normalized=typeof name==='string'?name.toLowerCase():name;
  return normalized==='tg'?'telegram':normalized;
};
const roundDown = value => Math.floor((value + 1e-9) * 100) / 100;
const quantile = (values, q) => [...values].sort((a,b)=>a-b)[Math.floor((values.length-1)*q)];

export function weeklySales(sales, now) {
  const seen = new Set();
  return sales.flatMap(row => {
    const time = Date.parse(row.soldAt), price = Number(row.normalizedPrice);
    if (!Number.isFinite(time) || time > now || time < now - 7 * 86400000 || !Number.isFinite(price) || price <= 0) return [];
    const market = marketName(row.market);
    const id = row._id || (row.slug && JSON.stringify([market, row.slug, time, price]));
    if (id && seen.has(id)) return [];
    if (id) seen.add(id);
    return [{market, price, time, ...(row.slug ? {slug:row.slug} : {})}];
  });
}

// The scenario table and the ranking must use the same set of comparable gifts.
// Retain the latest sale of each serial and keep raw turnover separate.
export function comparableSales(sales,now) {
  const all=weeklySales(sales,now).sort((a,b)=>b.time-a.time);
  const seen=new Set(),known=[],repeated=[];
  for(const row of all){
    const key=row.slug||`${row.market}:${row.time}:${row.price}`;
    if(seen.has(key))repeated.push(row);
    else {seen.add(key);known.push(row);}
  }
  const prices=known.map(row=>row.price);
  const q1=quantile(prices,.25),q3=quantile(prices,.75);
  const minimum=Math.max(quantile(prices,.5)*.5,Math.min(q1*.85,q1-2*(q3-q1)));
  return {all,repeated,comparable:known.filter(row=>row.price>=minimum),outliers:known.filter(row=>row.price<minimum)};
}

export function compareBids(sales, {now, markets, balance, current, cap, history, market}) {
  const {all,repeated,comparable,outliers}=comparableSales(sales,now);
  const buy = comparable.filter(row => markets.includes(row.market));
  const suspicious = outliers.filter(row => markets.includes(row.market)).length;
  const counts = limit => ({day:buy.filter(row => row.price <= limit && row.time >= now - 86400000).length,
    week:buy.filter(row => row.price <= limit).length});
  const result = {current:counts(Math.min(current ?? 0, balance / (1 + BUY_FEE))),
    standard:counts(cap), suspicious, repeated:repeated.filter(row=>markets.includes(row.market)).length, scenarios:[]};
  if (!(cap > 0)) return result;
  const floors = (market?.rows || []).filter(row => !row.error && Number.isFinite(row.floor) && row.floor > 0);
  const floor = Math.min(...floors.map(row => row.floor));
  const exit = Math.min(floor, history.day.q1, history.week.q1);
  const baseline = current ?? cap;
  const prices = [...new Set([roundDown(Math.min(baseline, cap) * .95), roundDown((Math.min(baseline, cap) + cap) / 2), cap])];
  const scenario = price => ({price, ...counts(price), net:exit * (1 - SELL_RESERVE) - price * (1 + BUY_FEE)});
  result.scenarios = prices.filter(price => price > 0).map(scenario);
  const medians = Object.keys(BUY_MARKETS).flatMap(name => {
    const prices = buy.filter(row => row.market === name).map(row => row.price);
    return prices.length >= 3 ? [quantile(prices, .5)] : [];
  });
  const pricesWithDepth = floors.filter(row => markets.includes(marketName(row.market)) && row.distinctNearFloor >= 2);
  const upperQuartile = quantile(comparable.map(row => row.price), .75);
  const lowerQuartile = quantile(comparable.map(row => row.price), .25);
  const spread = medians.length >= 2 ? Math.max(...medians) / Math.min(...medians) - 1 : Infinity;
  if (market?.ok && market.rows.length === LISTING_MARKETS.length && pricesWithDepth.length >= 2 && spread <= .08 &&
      Math.max(...pricesWithDepth.map(row => row.floor)) / floor <= 1.08 &&
      upperQuartile <= lowerQuartile * 1.12 && history.day.count >= 2 && comparable.length >= 8 &&
      all.length - comparable.length <= 1 && history.day.q1 >= history.week.q1 * .92) {
    const minProfit = Math.max(1, exit * .035);
    const price = competitivePrice({ceiling:balance / (1 + BUY_FEE), day:history.day.q1,
      week:history.week.q1, floor, minProfit});
    if (minProfit < 1.5 && price > Math.max(cap, current ?? 0)) {
      const trial = scenario(price);
      if (trial.week - Math.max(result.standard.week, result.current.week) >= 2) result.trial = {...trial, spread};
    }
  }
  return result;
}
