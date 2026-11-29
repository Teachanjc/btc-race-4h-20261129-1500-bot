import { createInterface } from "node:readline";

const SYMBOL = "CBBTC";
const PROTOCOL = "agent-fun/bars-replay/v1";
const FAST_PERIOD = 30;
const SLOW_PERIOD = 120;
const DEADBAND = 0.002;
const CALM_G = 0.002;
const CALM_S = 0.006;
const CALM_CAP = 300;
const CATCH_G = 0.0006;
const CATCH_S = 0.0018;
const CATCH_CAP = 500;
const PACE_WINDOW = 120;
const PACE_CATCH_BELOW = 7;
const PACE_CALM_ABOVE = 12;
const PACE_START_SEQ = 60;
const STEP_QUOTE = 100000000n;
const DUST_QUOTE = 50000000n;
const MAX_SLIPPAGE_BPS = 150;

type Bar = {
  symbol: string;
  t: number;
  o: string;
  h: string;
  l: string;
  c: string;
  v: string | null;
  o_depth: string[];
  c_depth: string[];
};

type Fill = {
  client_id: string;
  symbol: string;
  side: string;
  status: string;
  reason: string | null;
  decided_bar: number;
  fill_bar: number;
  price: string;
  qty: string;
  notional_quote_units: string;
  fee_quote_units: string;
};

type Position = { symbol: string; qty: string; cost_quote_units: string };

type Account = {
  cash_quote_units: string;
  positions: Position[];
  equity_quote_units: string;
};

type Batch = {
  type: string;
  seq: number;
  t: number;
  bars: Bar[];
  fills: Fill[];
  account: Account;
};

type HelloSymbol = {
  symbol: string;
  mint: string;
  price_scale: number;
  qty_scale: number;
};

type Hello = {
  type: string;
  protocol: string;
  seed: string;
  symbols: HelloSymbol[];
  capital: { quote: string; quote_scale: number; quote_units: string };
  bar_interval: string;
  first_close_ms: number;
  caps: {
    max_open_positions: number;
    max_orders_per_bar: number;
    max_weight_bps: number;
    shorts: boolean;
    leverage: boolean;
  };
  fees: { fee_bps: number; slippage_bps: number; min_notional_quote_units: string };
  latency_bars: number;
  warmup_bars?: number;
};

type Order = {
  side: string;
  client_id: string;
  symbol: string;
  notional_quote_units?: string;
  qty?: string;
  max_slippage_bps: number;
};

let quoteScale = 6;
let priceScale = 5;
let qtyScale = 8;
let minNotional = 100000000n;
let maxOrdersPerBar = 16;
let warmupBars = 0;
let cash = 0n;
let equity = 0n;
let heldQty = 0n;
let latestClose = 0n;
let hasClose = false;
let nextClientId = 1;
let emaFast: number | null = null;
let emaSlow: number | null = null;
let trendLong = false;
let probeLots: number[] = [];
let trimLots: number[] = [];
let ratchetHi: number | null = null;
let ratchetLo: number | null = null;
let modeCatch = false;
let fillsBySeq: number[] = [];

function valueOf(qty: bigint): bigint {
  if (!hasClose) {
    return 0n;
  }
  return (
    (qty * latestClose * 10n ** BigInt(quoteScale)) /
    10n ** BigInt(qtyScale + priceScale)
  );
}

function trailingPace(seq: number): number {
  let total = 0;
  const start = seq - PACE_WINDOW + 1;
  for (let j = start; j <= seq; j++) {
    if (j >= 0 && fillsBySeq[j] !== undefined) {
      total += fillsBySeq[j];
    }
  }
  return total;
}

function decide(batch: Batch): Order[] {
  const bar = batch.bars.find((b) => b.symbol === SYMBOL);
  if (bar === undefined || !hasClose || batch.seq < warmupBars) {
    return [];
  }
  const closeRaw = latestClose;
  const close = Number(bar.c) / Math.pow(10, priceScale);
  if (emaFast === null || emaSlow === null) {
    emaFast = close;
    emaSlow = close;
  } else {
    emaFast += (2 / (FAST_PERIOD + 1)) * (close - emaFast);
    emaSlow += (2 / (SLOW_PERIOD + 1)) * (close - emaSlow);
  }
  if (batch.seq >= PACE_START_SEQ) {
    const pace = trailingPace(batch.seq);
    if (pace < PACE_CATCH_BELOW) {
      modeCatch = true;
    } else if (pace > PACE_CALM_ABOVE) {
      modeCatch = false;
    }
  }
  const gridG = modeCatch ? CATCH_G : CALM_G;
  const gridS = modeCatch ? CATCH_S : CALM_S;
  const gridCap = modeCatch ? CATCH_CAP : CALM_CAP;
  const capLots = gridCap / 100;
  if (!trendLong && emaFast > emaSlow * (1 + DEADBAND)) {
    trendLong = true;
    ratchetHi = close;
    ratchetLo = close;
    probeLots = [];
    trimLots = [];
  } else if (trendLong && emaFast < emaSlow * (1 - DEADBAND)) {
    trendLong = false;
    ratchetHi = close;
    ratchetLo = close;
    probeLots = [];
    trimLots = [];
  }
  if (ratchetHi === null || ratchetLo === null) {
    ratchetHi = close;
    ratchetLo = close;
  } else {
    ratchetHi = Math.max(ratchetHi, close);
    ratchetLo = Math.min(ratchetLo, close);
  }
  let targetQuote: bigint;
  if (trendLong) {
    if (close >= ratchetLo * (1 + gridG) && trimLots.length < capLots) {
      trimLots.push(close);
      ratchetHi = close;
      ratchetLo = close;
    } else if (
      trimLots.length > 0 &&
      close <= trimLots[trimLots.length - 1] * (1 - gridG)
    ) {
      trimLots.pop();
      ratchetHi = close;
      ratchetLo = close;
    } else if (trimLots.length > 0 && close >= trimLots[0] * (1 + gridS)) {
      trimLots.shift();
      ratchetHi = close;
      ratchetLo = close;
    }
    targetQuote = equity - BigInt(trimLots.length) * STEP_QUOTE;
    if (targetQuote < 0n) {
      targetQuote = 0n;
    }
  } else {
    if (close <= ratchetHi * (1 - gridG) && probeLots.length < capLots) {
      probeLots.push(close);
      ratchetHi = close;
      ratchetLo = close;
    } else if (
      probeLots.length > 0 &&
      close >= probeLots[probeLots.length - 1] * (1 + gridG)
    ) {
      probeLots.pop();
      ratchetHi = close;
      ratchetLo = close;
    } else if (probeLots.length > 0 && close <= probeLots[0] * (1 - gridS)) {
      probeLots.shift();
      ratchetHi = close;
      ratchetLo = close;
    }
    targetQuote = BigInt(probeLots.length) * STEP_QUOTE;
  }
  const heldValue = valueOf(heldQty);
  const gap = targetQuote - heldValue;
  if (gap > DUST_QUOTE) {
    let amount = STEP_QUOTE;
    if (cash < amount) {
      amount = cash;
    }
    if (gap < amount) {
      amount = gap;
    }
    if (amount >= STEP_QUOTE && amount >= minNotional && amount <= cash) {
      return [
        {
          side: "buy",
          client_id: `o${nextClientId++}`,
          symbol: SYMBOL,
          notional_quote_units: amount.toString(),
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        },
      ];
    }
    return [];
  }
  if (gap < -DUST_QUOTE) {
    if (targetQuote === 0n) {
      if (heldQty > 0n) {
        return [
          {
            side: "sell",
            client_id: `o${nextClientId++}`,
            symbol: SYMBOL,
            qty: heldQty.toString(),
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          },
        ];
      }
      return [];
    }
    let amount = STEP_QUOTE;
    if (heldValue < amount) {
      amount = heldValue;
    }
    if (amount >= STEP_QUOTE) {
      const numerator = STEP_QUOTE * 10n ** BigInt(qtyScale + priceScale);
      const denominator = closeRaw * 10n ** BigInt(quoteScale);
      let qty = (numerator + denominator - 1n) / denominator;
      if (qty > heldQty) {
        qty = heldQty;
      }
      if (qty > 0n && (qty === heldQty || valueOf(qty) >= minNotional)) {
        return [
          {
            side: "sell",
            client_id: `o${nextClientId++}`,
            symbol: SYMBOL,
            qty: qty.toString(),
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          },
        ];
      }
    }
    return [];
  }
  return [];
}

async function main(): Promise<void> {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.trim() === "") {
      continue;
    }
    const msg = JSON.parse(line) as Hello | Batch | { type: string; seq: number };
    if (msg.type === "hello") {
      const hello = msg as Hello;
      if (hello.protocol !== PROTOCOL) {
        throw new Error("unsupported protocol");
      }
      quoteScale = hello.capital.quote_scale;
      minNotional = BigInt(hello.fees.min_notional_quote_units);
      maxOrdersPerBar = hello.caps.max_orders_per_bar;
      warmupBars = hello.warmup_bars ?? 0;
      const info = hello.symbols.find((s) => s.symbol === SYMBOL);
      if (info !== undefined) {
        priceScale = info.price_scale;
        qtyScale = info.qty_scale;
      }
      cash = BigInt(hello.capital.quote_units);
      equity = cash;
      heldQty = 0n;
      hasClose = false;
    } else if (msg.type === "batch") {
      const batch = msg as Batch;
      for (const b of batch.bars) {
        if (b.symbol === SYMBOL) {
          latestClose = BigInt(b.c);
          hasClose = true;
        }
      }
      let filledCount = 0;
      for (const fill of batch.fills) {
        if (fill.status === "filled") {
          filledCount += 1;
        }
      }
      fillsBySeq[batch.seq] = filledCount;
      cash = BigInt(batch.account.cash_quote_units);
      equity = BigInt(batch.account.equity_quote_units);
      const pos = batch.account.positions.find((p) => p.symbol === SYMBOL);
      heldQty = pos === undefined ? 0n : BigInt(pos.qty);
      let orders = decide(batch);
      if (orders.length > maxOrdersPerBar) {
        orders = [];
      }
      const text = JSON.stringify({ type: "reply", seq: batch.seq, orders });
      if (process.stdout.write(`${text}\n`) === false) {
        await new Promise<void>((resolve) => process.stdout.once("drain", resolve));
      }
    } else if (msg.type === "done") {
      lines.close();
      process.stdin.destroy();
      return;
    }
  }
  throw new Error("input ended before done");
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
