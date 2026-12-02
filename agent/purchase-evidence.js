import { BUY_FEE, BUY_MARKETS, weeklySales } from './opportunities.js';
import { competitivePrice } from './competitive.js';

const DAY = 86400000;
const SELL_RESERVE = .02;
const MIN_MARGIN = 1.5;
const MARKET_NAMES = { tg: 'telegram', telegram: 'telegram', portals: 'portals', mrkt: 'mrkt' };
const quantile = (prices, fraction) => prices[Math.floor((prices.length - 1) * fraction)];
const sellingDays = rows => new Set(rows.map(row => Math.floor(row.time / DAY))).size;
const spreadOverTime = rows => Math.max(...rows.map(row=>row.time))-Math.min(...rows.map(row=>row.time)) >= .75 * DAY;

function uniqueGifts(rows) {
  const seen = new Set();
  return rows.filter(row => {
    const key = row.slug || `${row.market}:${row.time}:${row.price}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function recommendPurchase(sales, { now, cap, market, history }) {
  const recent = weeklySales(sales, now).sort((a, b) => b.time - a.time);
  const known = uniqueGifts(recent);
  const prices = known.map(row => row.price).sort((a, b) => a - b);
  const q1 = quantile(prices, .25), q3 = quantile(prices, .75);
  const plausibleMinimum = Math.max(quantile(prices, .5) * .5, Math.min(q1 * .85, q1 - 2 * (q3 - q1)));
  const comparable = known.filter(row => row.price >= plausibleMinimum);
  const buyable = comparable.filter(row => Object.hasOwn(BUY_MARKETS, row.market));
  const routes = [];
  for (const book of market.rows) {
    const venue = MARKET_NAMES[book.market];
    if (!venue || book.error || !(book.floor > 0)) continue;
    // Demand comes from other gifts sold near the intended resale price.
    // Count below-cap trades as entries only, so they cannot validate their own exit.
    const exits = comparable.filter(row => row.market === venue && row.price > cap);
    if (exits.length < 3 || !spreadOverTime(exits) || !exits.some(row => row.time >= now - 3 * DAY)) continue;
    const exitPrices = exits.map(row => row.price).sort((a, b) => a - b);
    const observed = quantile(exitPrices, .25);
    const exit = Math.min(book.floor, observed, history.day.q1, history.week.q1);
    const limit = competitivePrice({ ceiling:cap, day:history.day.q1, week:Math.min(history.week.q1,observed), floor:book.floor });
    routes.push({ venue, exit, sales: exits.length, limit });
  }
  function evaluate(price) {
    const atPrice = buyable.filter(row => row.price <= price);
    const exits = routes.flatMap(({venue,exit,sales,limit}) => {
      if(price>limit)return [];
      const fills = atPrice.filter(row => row.market === venue);
      const net = exit * (1 - SELL_RESERVE) - price * (1 + BUY_FEE);
      return fills.length && net + 1e-9 >= MIN_MARGIN ? [{venue,exit,sales,net,fills}] : [];
    });
    const supported = uniqueGifts(exits.flatMap(route => route.fills));
    const recent = supported.filter(row => row.time >= now - 3 * DAY).length;
    const days = sellingDays(supported);
    const declining = history.day.q1 < history.week.q1 * .92;
    const tier = days >= 2 && spreadOverTime(supported) && recent > 0 && !declining ? 2 : supported.length ? 1 : 0;
    return {
      price, tier, days, week:supported.length, recent, atCap:atPrice.length, declining,
      nextPrice:buyable.reduce((lowest,row)=>row.price>price&&row.price<(lowest??Infinity)?row.price:lowest,null),
      margin:exits.length ? Math.min(...exits.map(route => route.net)) : null,
      routes:exits.map(({fills,...route}) => ({...route,purchases:fills.length})),
    };
  }
  const pricesToCheck = new Set([cap, ...routes.map(route=>route.limit).filter(price=>price>0)]);
  const [best] = [...pricesToCheck].map(evaluate).sort((a,b)=>
    b.tier-a.tier || b.days-a.days || b.recent-a.recent || b.week-a.week || b.price-a.price);
  return best;
}
