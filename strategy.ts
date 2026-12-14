// Sprint Sifter — a selective fresh-launch scalper for a six-hour
// pump.fun paper replay.
//
// The economics are unforgiving: curve fees take roughly 1.25% on the
// way in and again on the way out, every order pays a fixed priority
// fee, and a finish at or below idle cash collects nothing. So this
// bot trades rarely, small, and only in the first slots of a coin's
// life, when a clean launch silhouette still means something: the
// creator's own opening buy was modest, hardly anyone beat us in,
// the creator has not sold, inflow still dominates outflow, and the
// real reserve is deep enough that the one-percent order ceiling
// allows a ticket worth its fees.
//
// Exits are mechanical and quick — a fixed take-profit, a tighter
// stop, a trailing stop once a trade has proven itself, an instant
// exit if the creator sells, and a hard time stop. One visit per
// mint, at most five seats, at most two admissions per batch: enough
// rotation to clear the twenty-coin round-trip guardrail without
// letting fees sand the edge away.
//
// Everything is deterministic: no clock, no randomness, no I/O. The
// same batches always produce the same orders.

import type { Batch, Bot, BotState, OrderInput } from './vendor/makefun-bot.ts';

const LAMPORTS = 1_000_000_000;

// Admission window and silhouette. Two dev-window experiments
// settled this shape: chasing confirmed momentum (price already
// up double digits, a crowd already in) lost eight times faster,
// because by then we are the exit liquidity; letting winners run
// to +18% also lost more than harvesting early. What survives is
// the original pristine-newborn silhouette, with a deeper reserve
// floor so each ticket is bigger and the fixed priority fee is a
// smaller share of it.
const MAX_AGE_SLOTS = 4; // only newborns
const MAX_CREATOR_BUY_SOL = 0.8; // a greedy dev buy poisons the float
const MIN_EARLY_BUYERS = 0;
const MAX_EARLY_BUYERS = 2; // strangers who beat us in
const MIN_REAL_RESERVE_SOL = 3.0; // so the 1% cap permits >= 0.03 SOL
const MAX_SELL_SHARE = 0.25; // outflow vs inflow while young
const MIN_RUNUP = 0.85; // price vs the opening print
const MAX_RUNUP = 1.8; // already pumped: the tail is behind us

// Ticket sizing.
const TICKET_SOL = 0.03;
const MIN_TICKET_SOL = 0.02; // below this, fees own the trade
const MAX_ADMISSIONS_PER_BATCH = 2;

// Exit rules, as fractions of the entry price. The dev window
// tested the alternatives: a far-out +18% take-profit and a
// momentum-chasing admission both lost more than this quick
// harvest, so exits stay tight and mechanical.
const TAKE_PROFIT = 0.07;
const STOP_LOSS = -0.035;
const TRAIL_ARM = 0.035; // peak gain that arms the trailing stop
const TRAIL_GAP = 0.025; // exit this far under the peak
const MAX_HOLD_SLOTS = 14;

const BUY_SLIPPAGE_BPS = 600;
const SELL_SLIPPAGE_BPS = 900;

interface Launch {
  createdSlot: number;
  creator: string;
  creatorBuySol: number;
  creatorSold: boolean;
  earlyBuyers: Set<string>;
  buySol: number;
  sellSol: number;
  openPrice: number;
}

interface Seat {
  entryPrice: number;
  peakPrice: number;
  boughtSlot: number;
  sellSent: boolean;
}

function spotPrice(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  // Scale before dividing so bigint precision survives the float cast.
  return Number((virtualQuote * 1_000_000_000_000n) / virtualToken) / 1e12;
}

export function createStrategy(): Bot {
  const launches = new Map<string, Launch>();
  const seats = new Map<string, Seat>();
  const visited = new Set<string>();
  const buyPending = new Set<string>();
  // Mints created in the last few slots, oldest first. Admission
  // only ever looks at newborns, so scanning this short queue —
  // never the whole launch history — keeps each batch cheap even
  // when a replay carries hundreds of thousands of slots.
  const young: { mint: string; createdSlot: number }[] = [];
  let youngHead = 0;

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const orders: OrderInput[] = [];

      // Fold this batch's events into the launch silhouettes first,
      // so admission and creator-sale exits see the freshest facts.
      const creatorSoldNow = new Set<string>();
      for (const event of batch.events) {
        if (event.event === 'CreateEvent') {
          launches.set(event.mint, {
            createdSlot: event.slot,
            creator: event.creator,
            creatorBuySol: 0,
            creatorSold: false,
            earlyBuyers: new Set(),
            buySol: 0,
            sellSol: 0,
            openPrice: spotPrice(
              BigInt(event.virtual_quote_reserves),
              BigInt(event.virtual_token_reserves),
            ),
          });
          young.push({ mint: event.mint, createdSlot: event.slot });
        } else if (event.event === 'TradeEvent') {
          const launch = launches.get(event.mint);
          if (!launch) continue;
          const sol = Number(BigInt(event.sol_amount)) / LAMPORTS;
          if (event.is_buy) {
            launch.buySol += sol;
            if (event.user === launch.creator) launch.creatorBuySol += sol;
            else if (event.slot - launch.createdSlot <= MAX_AGE_SLOTS) {
              launch.earlyBuyers.add(event.user);
            }
          } else {
            launch.sellSol += sol;
            if (event.user === launch.creator) {
              launch.creatorSold = true;
              creatorSoldNow.add(event.mint);
            }
          }
        }
      }

      // Reconcile seats with reality: a pending buy that filled
      // becomes a seat (entry price approximated at decision time,
      // already recorded), a seat whose tokens are gone is dropped.
      for (const fill of batch.fills) {
        if (fill.side === 'buy') buyPending.delete(fill.mint);
        if (fill.status !== 'filled' && fill.side === 'buy') {
          seats.delete(fill.mint);
        }
        if (fill.status !== 'filled' && fill.side === 'sell') {
          // A refused or failed exit must not lock the seat for
          // the rest of the replay: re-arm it for the next batch.
          const seat = seats.get(fill.mint);
          if (seat) seat.sellSent = false;
        }
      }
      for (const mint of [...seats.keys()]) {
        if (!state.positions.has(mint) && !buyPending.has(mint)) {
          seats.delete(mint);
        }
      }

      // Exits before admissions, so a freed seat can be reused in
      // the same batch only next slot — deliberately conservative.
      for (const [mint, seat] of seats) {
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        const holding = state.positions.get(mint);
        if (!holding || seat.sellSent) continue;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete) continue;
        const price = spotPrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (price <= 0 || seat.entryPrice <= 0) continue;
        if (price > seat.peakPrice) seat.peakPrice = price;
        const gain = price / seat.entryPrice - 1;
        const peakGain = seat.peakPrice / seat.entryPrice - 1;
        const held = batch.slot - seat.boughtSlot;
        const shouldSell =
          gain >= TAKE_PROFIT ||
          gain <= STOP_LOSS ||
          (peakGain >= TRAIL_ARM && gain <= peakGain - TRAIL_GAP) ||
          creatorSoldNow.has(mint) ||
          (launches.get(mint)?.creatorSold ?? false) ||
          held >= MAX_HOLD_SLOTS;
        if (shouldSell) {
          seat.sellSent = true;
          orders.push({
            side: 'sell',
            mint,
            token_amount: holding.token_amount,
            max_slippage_bps: SELL_SLIPPAGE_BPS,
          });
        }
      }

      // Admissions: scan young launches, best reserve first, mint
      // address as the deterministic tie-break.
      const seatsTaken = state.committedPositionCount();
      const room = state.hello.caps.max_open_positions - seatsTaken;
      if (room > 0 && orders.length < state.hello.caps.max_orders_per_batch) {
        const candidates: { mint: string; reserveSol: number; price: number }[] = [];
        while (
          youngHead < young.length &&
          batch.slot - young[youngHead].createdSlot > MAX_AGE_SLOTS
        ) {
          youngHead += 1;
        }
        for (let i = youngHead; i < young.length; i += 1) {
          const mint = young[i].mint;
          const launch = launches.get(mint);
          if (!launch) continue;
          if (visited.has(mint) || seats.has(mint)) continue;
          const age = batch.slot - launch.createdSlot;
          if (age < 0 || age > MAX_AGE_SLOTS) continue;
          if (launch.creatorSold) continue;
          if (launch.creatorBuySol > MAX_CREATOR_BUY_SOL) continue;
          if (launch.earlyBuyers.size < MIN_EARLY_BUYERS) continue;
          if (launch.earlyBuyers.size > MAX_EARLY_BUYERS) continue;
          if (launch.buySol <= 0) continue;
          if (launch.sellSol > launch.buySol * MAX_SELL_SHARE) continue;
          const curve = state.curves.get(mint);
          if (!curve || curve.complete) continue;
          const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS;
          if (reserveSol < MIN_REAL_RESERVE_SOL) continue;
          const price = spotPrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
          if (price <= 0 || launch.openPrice <= 0) continue;
          const runup = price / launch.openPrice;
          if (runup < MIN_RUNUP || runup > MAX_RUNUP) continue;
          candidates.push({ mint, reserveSol, price });
        }
        candidates.sort(
          (a, b) => b.reserveSol - a.reserveSol || (a.mint < b.mint ? -1 : 1),
        );

        let admitted = 0;
        for (const candidate of candidates) {
          if (admitted >= Math.min(room, MAX_ADMISSIONS_PER_BATCH)) break;
          if (orders.length >= state.hello.caps.max_orders_per_batch) break;
          const capLamports = state.maxBuyLamports(candidate.mint);
          const ticketLamports = BigInt(Math.round(TICKET_SOL * LAMPORTS));
          const spend = ticketLamports < capLamports ? ticketLamports : capLamports;
          if (spend < BigInt(Math.round(MIN_TICKET_SOL * LAMPORTS))) continue;
          if (spend + state.txFeeLamports() > state.freeCashLamports()) break;
          visited.add(candidate.mint);
          buyPending.add(candidate.mint);
          seats.set(candidate.mint, {
            entryPrice: candidate.price,
            peakPrice: candidate.price,
            boughtSlot: batch.slot,
            sellSent: false,
          });
          orders.push({
            side: 'buy',
            mint: candidate.mint,
            quote_lamports: spend,
            max_slippage_bps: BUY_SLIPPAGE_BPS,
          });
          admitted += 1;
        }
      }

      // Prune silhouettes that can never be admitted again and are
      // not held, so a long replay stays lean. A held mint keeps
      // its silhouette only for the creator-sale exit, which the
      // batch scan above already recorded before pruning.
      if (youngHead > 4096) {
        young.splice(0, youngHead);
        youngHead = 0;
      }
      if (launches.size > 8000) {
        for (const [mint, launch] of launches) {
          if (batch.slot - launch.createdSlot > MAX_HOLD_SLOTS + MAX_AGE_SLOTS && !seats.has(mint)) {
            launches.delete(mint);
          }
        }
      }

      return orders;
    },
  };
}
