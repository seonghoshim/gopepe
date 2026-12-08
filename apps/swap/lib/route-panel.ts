import type { Address } from "viem";

import type { Token } from "@/config/tokens";
import type { FeeTier } from "@/config/uniswap-v3";

import { NATIVE_ETH_ADDRESS } from "@/config/tokens";
import { formatFeeTier } from "@/lib/quote-format";
import type { V3SwapQuote, ZeroExFill, ZeroExSwapQuote } from "@/lib/swap-quote";
import type { RouteSource } from "@/lib/swap-route";

// 경로 패널(route-panel 스펙 AC-008~014, EC-03·04·08·09)의 표시 모델과 계산.

const UINT_PATTERN = /^\d+$/;
const BPS_PER_PERCENT = 100n;
const PERCENT_FRACTION_DIGITS = 2;

const V3_SOURCE = "Uniswap V3";
const FULL_PROPORTION_BPS = 10000n;

// 구간 안의 DEX(소스)별 막대. `proportionBps`는 같은 구간·같은 소스의 합계다(AC-009).
export type RouteSourceBar = {
  // 0x 소스 이름 그대로. V3이면 `Uniswap V3`(`data-source`).
  source: string;
  // 막대 옆 DEX 이름. V3이면 수수료 티어를 붙인다(`Uniswap V3 (0.05%)`, AC-010).
  name: string;
  proportionBps: bigint;
  // V3 견적의 수수료 티어(`data-fee`). 0x이면 없다.
  fee?: FeeTier;
};

// (from, to) 쌍별 구간(AC-008). 주소는 소문자다(AC-011).
export type ZeroExFillSegment = {
  from: Address;
  to: Address;
  sources: RouteSourceBar[];
};

export type RouteSegmentView = ZeroExFillSegment & {
  fromSymbol: string;
  toSymbol: string;
};

// 경로 영역 하나의 표시 모델.
export type RouteView = {
  source: RouteSource;
  segments: RouteSegmentView[];
  // 홉 수. 경로를 이루지 못하면 `null`(EC-03).
  hops: number | null;
  sourceCount: number;
  // 0x 응답의 `blockNumber`(10진 정수 문자열). V3이거나 없으면 `null`(AC-014, EC-04).
  blockNumber: string | null;
};

type SegmentEnds = { from: string; to: string };

function toLowerAddress(address: string): Address {
  return address.toLowerCase() as Address;
}

/**
 * fill의 `proportionBps`. 0 이상의 10진 정수 문자열이 아니면 0이다(EC-09).
 */
function parseProportionBps(proportionBps: string): bigint {
  return UINT_PATTERN.test(proportionBps) ? BigInt(proportionBps) : 0n;
}

/**
 * fills를 (from, to) 소문자 쌍별 구간으로 묶는다(AC-008). 구간과 구간 안의 소스는 처음 나온 순서다.
 * 같은 구간의 같은 소스는 bps를 합친다(AC-009). 형식 오류 bps는 0으로 합산하고 구간·소스는 남긴다(EC-09).
 */
export function groupZeroExFills(fills: readonly ZeroExFill[]): ZeroExFillSegment[] {
  const segments: ZeroExFillSegment[] = [];
  const segmentByKey = new Map<string, ZeroExFillSegment>();
  for (const fill of fills) {
    const from = toLowerAddress(fill.from);
    const to = toLowerAddress(fill.to);
    const key = `${from}:${to}`;
    let segment = segmentByKey.get(key);
    if (segment === undefined) {
      segment = { from, to, sources: [] };
      segmentByKey.set(key, segment);
      segments.push(segment);
    }
    const bps = parseProportionBps(fill.proportionBps);
    const bar = segment.sources.find((item) => item.source === fill.source);
    if (bar === undefined) {
      segment.sources.push({ source: fill.source, name: fill.source, proportionBps: bps });
    } else {
      bar.proportionBps += bps;
    }
  }
  return segments;
}

/**
 * 서로 다른 source 이름의 수(AC-013). 형식 오류 bps의 fill도 센다(EC-09).
 */
export function countZeroExSources(fills: readonly ZeroExFill[]): number {
  return new Set(fills.map((fill) => fill.source)).size;
}

export type CountRouteHopsParams = {
  segments: readonly SegmentEnds[];
  // 사용자가 고른 보내는 토큰·받는 토큰 주소(ETH는 `NATIVE_ETH_ADDRESS`).
  from: string;
  to: string;
  // 선택 체인의 WETH 주소.
  weth: string;
};

/**
 * 출발 토큰에서 도착 토큰까지 토큰을 중복하지 않는 가장 긴 경로의 구간 수(AC-012). 경로가 없으면 `null`(EC-03).
 * 주소는 대소문자를 구분하지 않는다. 보내거나 받는 토큰이 ETH이면 ETH와 WETH를 같은 토큰으로 본다.
 * 자기 자신으로 가는 구간은 무시하고, 방문한 토큰을 다시 지나지 않으므로 순환이 있어도 끝난다.
 */
export function countRouteHops({ segments, from, to, weth }: CountRouteHopsParams): number | null {
  const eth = NATIVE_ETH_ADDRESS.toLowerCase();
  const wethKey = weth.toLowerCase();
  const fromKey = from.toLowerCase();
  const toKey = to.toLowerCase();
  const mergeEth = fromKey === eth || toKey === eth;
  const node = (address: string) => {
    const key = address.toLowerCase();
    return mergeEth && key === eth ? wethKey : key;
  };

  const start = node(fromKey);
  const goal = node(toKey);
  if (start === goal) return null;

  const edges = new Map<string, Set<string>>();
  for (const segment of segments) {
    const a = node(segment.from);
    const b = node(segment.to);
    if (a === b) continue;
    const next = edges.get(a) ?? new Set<string>();
    next.add(b);
    edges.set(a, next);
  }

  const visited = new Set<string>([start]);
  let longest: number | null = null;
  const visit = (current: string, length: number) => {
    for (const next of edges.get(current) ?? []) {
      if (visited.has(next)) continue;
      if (next === goal) {
        if (longest === null || length + 1 > longest) longest = length + 1;
        continue;
      }
      visited.add(next);
      visit(next, length + 1);
      visited.delete(next);
    }
  };
  visit(start, 0);
  return longest;
}

/**
 * bps를 소수점 최대 2자리, 끝의 0과 소수점을 지운 %로 바꾼다(AC-009). 5000 → `50%`, 1250 → `12.5%`, 3333 → `33.33%`.
 */
export function formatProportionBps(bps: bigint): string {
  const sign = bps < 0n ? "-" : "";
  const value = bps < 0n ? -bps : bps;
  const integer = (value / BPS_PER_PERCENT).toString();
  const fraction = (value % BPS_PER_PERCENT)
    .toString()
    .padStart(PERCENT_FRACTION_DIGITS, "0")
    .replace(/0+$/, "");
  return fraction === "" ? `${sign}${integer}%` : `${sign}${integer}.${fraction}%`;
}

/**
 * 축약 주소(`0x1234…abcd`, AC-011·EC-08). 대소문자는 입력 그대로다.
 */
export function shortenAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export type BuildZeroExRouteViewParams = {
  quote: Pick<ZeroExSwapQuote, "fills" | "tokens" | "blockNumber">;
  tokenIn: Pick<Token, "address">;
  tokenOut: Pick<Token, "address">;
  // 선택 체인의 WETH 주소(ETH와 같은 토큰으로 볼 때 쓴다, AC-012).
  weth: Address;
};

/**
 * 0x 경로 영역 표시 모델. 구간 심볼은 `route.tokens`에서 찾고 없으면 축약 주소다(AC-011, EC-08).
 */
export function buildZeroExRouteView({
  quote,
  tokenIn,
  tokenOut,
  weth,
}: BuildZeroExRouteViewParams): RouteView {
  const symbolByAddress = new Map(
    quote.tokens.map((token) => [token.address.toLowerCase(), token.symbol]),
  );
  const symbolOf = (address: Address) => symbolByAddress.get(address) ?? shortenAddress(address);
  const groups = groupZeroExFills(quote.fills);
  return {
    source: "0x",
    segments: groups.map((segment) => ({
      ...segment,
      fromSymbol: symbolOf(segment.from),
      toSymbol: symbolOf(segment.to),
    })),
    hops: countRouteHops({
      segments: groups,
      from: tokenIn.address,
      to: tokenOut.address,
      weth,
    }),
    sourceCount: countZeroExSources(quote.fills),
    blockNumber: quote.blockNumber ?? null,
  };
}

export type BuildV3RouteViewParams = {
  quote: Pick<V3SwapQuote, "fee">;
  tokenIn: Pick<Token, "address" | "symbol">;
  tokenOut: Pick<Token, "address" | "symbol">;
};

/**
 * V3 경로 영역 표시 모델. 사용자가 고른 토큰의 구간 하나, `Uniswap V3 (수수료 티어)` 막대 하나(100%),
 * 1홉, 소스 1이고 블록이 없다(AC-010·011·012·013·014).
 */
export function buildV3RouteView({ quote, tokenIn, tokenOut }: BuildV3RouteViewParams): RouteView {
  return {
    source: "v3",
    segments: [
      {
        from: toLowerAddress(tokenIn.address),
        to: toLowerAddress(tokenOut.address),
        fromSymbol: tokenIn.symbol,
        toSymbol: tokenOut.symbol,
        sources: [
          {
            source: V3_SOURCE,
            name: `${V3_SOURCE} (${formatFeeTier(quote.fee)})`,
            proportionBps: FULL_PROPORTION_BPS,
            fee: quote.fee,
          },
        ],
      },
    ],
    hops: 1,
    sourceCount: 1,
    blockNumber: null,
  };
}
