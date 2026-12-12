import type { SlippageBps } from "@/lib/slippage";
import type { SwapQuote, V3SwapQuote, ZeroExSwapQuote } from "@/lib/swap-quote";
import type { UsdPrice } from "@/lib/token-usd-price";

import { getAmountInMaximum } from "@/lib/slippage";
import { toUsdMicros } from "@/lib/token-usd-price";

// 경로 선택·실패 조합·가격 영향·더 받는 양은 bigint와 교차곱으로만 판정한다.

// ─── 입력 상태 ─────────────────────────────────────────────────────

export type RouteSource = "v3" | "0x";

// `quote-route[data-zerox]`(§4.4).
export type ZeroExAvailability = "ok" | "no-liquidity" | "unavailable" | "no-key";

// V3 견적 결과.
export type V3RouteOutcome =
  | { status: "success"; quote: V3SwapQuote }
  | { status: "no-route" }
  | { status: "error" };

// 0x 견적 결과. `no-key`는 프록시 503, `unavailable`은 그 밖 HTTP 오류·429·시간 초과·응답 검증 실패다(EC-5).
export type ZeroExRouteOutcome =
  | { status: "ok"; quote: ZeroExSwapQuote }
  | { status: "no-liquidity" }
  | { status: "unavailable" }
  | { status: "no-key" };

// 두 대상의 allowance. 미연결, 보내는 토큰이 ETH, 읽기 전·실패면 `null`이고 우대하지 않는다(EC-19·20).
export type RouteAllowances = {
  v3: bigint;
  zeroEx: bigint;
} | null;

// ─── 선택(두 견적 성공) ─────────────────────────────────────────────

// 승인 경로 우대 한도(bps). 다른 경로가 더 받는 양이 승인된 경로 수령량의 0.1% 이하이면 승인된 경로다(EC-15).
export const APPROVED_ROUTE_PREFERENCE_BPS = 10n;
const BPS_DENOMINATOR = 10_000n;

export type SelectRouteParams = {
  v3AmountOut: bigint;
  zeroExAmountOut: bigint;
  amountInRaw: bigint;
  allowances: RouteAllowances;
};

/**
 * 두 견적이 모두 성공했을 때의 선택 경로.
 * 한쪽만 allowance가 보내는 금액 이상이고 다른 쪽이 더 받는 양이 승인된 경로 수령량의 10bps 이하이면
 * 승인된 경로다(EC-15). 그 밖에는 수령량이 많은 쪽, 같으면 V3다(DoD-2). `allowances`가 `null`이면 우대하지 않는다.
 */
export function selectRoute({
  v3AmountOut,
  zeroExAmountOut,
  amountInRaw,
  allowances,
}: SelectRouteParams): RouteSource {
  if (allowances !== null) {
    const v3Approved = allowances.v3 >= amountInRaw;
    const zeroExApproved = allowances.zeroEx >= amountInRaw;
    if (v3Approved !== zeroExApproved) {
      const approved = v3Approved ? v3AmountOut : zeroExAmountOut;
      const other = v3Approved ? zeroExAmountOut : v3AmountOut;
      // (other − approved) / approved ≤ 10 / 10000 를 교차곱으로 비교한다.
      if ((other - approved) * BPS_DENOMINATOR <= approved * APPROVED_ROUTE_PREFERENCE_BPS) {
        return v3Approved ? "v3" : "0x";
      }
    }
  }
  return zeroExAmountOut > v3AmountOut ? "0x" : "v3";
}

// ─── 실패 조합 ─────────────────────────────────────────────────────

export type CombinedRouteResult =
  | {
      status: "success";
      quote: SwapQuote;
      // 선택 경로 수령량 − 다른 경로 수령량. 다른 경로 견적이 없으면 `null`(DoD-14, EC-21).
      advantageRaw: bigint | null;
    }
  | { status: "no-route" }
  | { status: "error" };

export type CombineRouteParams = {
  v3: V3RouteOutcome;
  zeroEx: ZeroExRouteOutcome;
  amountInRaw: bigint;
  allowances: RouteAllowances;
};

/**
 * 선택 경로 수령량 − 다른 경로 수령량(raw, 음수 가능). 다른 경로 견적이 없으면 `null`이다(DoD-14, EC-21).
 */
export function getRouteAdvantageRaw(
  selectedAmountOut: bigint,
  otherAmountOut: bigint | null,
): bigint | null {
  return otherAmountOut === null ? null : selectedAmountOut - otherAmountOut;
}

/**
 * 한쪽 이상 실패한 조합과 두 견적 성공을 나눠 하나의 견적 상태로 합친다(F13 DoD-3, EC-8~12).
 * 두 견적이 모두 성공한 경우만 `selectBoth`가 방향별 규칙으로 고른다. `exact-in`과 `exact-out`이 함께 쓴다.
 */
function combineOutcomes(
  v3: V3RouteOutcome,
  zeroEx: ZeroExRouteOutcome,
  selectBoth: (v3Quote: V3SwapQuote, zeroExQuote: ZeroExSwapQuote) => CombinedRouteResult,
): CombinedRouteResult {
  if (zeroEx.status === "ok") {
    if (v3.status !== "success") {
      return { status: "success", quote: zeroEx.quote, advantageRaw: null };
    }
    return selectBoth(v3.quote, zeroEx.quote);
  }

  switch (v3.status) {
    case "success":
      return { status: "success", quote: v3.quote, advantageRaw: null };
    case "no-route":
      return zeroEx.status === "unavailable" ? { status: "error" } : { status: "no-route" };
    case "error":
      return { status: "error" };
  }
}

/**
 * V3·0x 견적 결과를 하나의 견적 상태로 합친다.
 * - 둘 다 성공: `selectRoute`(DoD-2, EC-15)
 * - V3 성공 + 0x 성공 아님: V3(EC-8)
 * - V3 `no-route` + 0x 성공: 0x(DoD-3) / 유동성 없음·키 없음: `no-route`(EC-9·10) / 그 밖 사용 불가: `error`(EC-10)
 * - V3 `error` + 0x 성공: 0x(EC-11) / 그 밖: `error`(EC-12)
 */
export function combineRouteOutcomes({
  v3,
  zeroEx,
  amountInRaw,
  allowances,
}: CombineRouteParams): CombinedRouteResult {
  return combineOutcomes(v3, zeroEx, (v3Quote, zeroExQuote) => {
    const source = selectRoute({
      v3AmountOut: v3Quote.amountOut,
      zeroExAmountOut: zeroExQuote.amountOut,
      amountInRaw,
      allowances,
    });
    const [selected, other] = source === "0x" ? [zeroExQuote, v3Quote] : [v3Quote, zeroExQuote];
    return {
      status: "success",
      quote: selected,
      advantageRaw: getRouteAdvantageRaw(selected.amountOut, other.amountOut),
    };
  });
}

// ─── 받는 금액 지정(exact-out) ─────────────────────────────────────

export type SelectExactOutputRouteParams = {
  // V3 `amountIn`, 0x `sellAmount`(예상 보낼 양).
  v3AmountIn: bigint;
  zeroExAmountIn: bigint;
  // 각 경로의 최대 지불량. V3는 `getAmountInMaximum(v3AmountIn, slippageBps)`, 0x는 `maxSellAmount`다.
  v3AmountInMaximum: bigint;
  zeroExAmountInMaximum: bigint;
  allowances: RouteAllowances;
};

/**
 * `exact-out`에서 두 견적이 모두 성공했을 때의 선택 경로(exact-output 스펙 AC-010·011).
 * 한쪽만 allowance가 그 경로의 최대 지불량 이상이고, 다른 쪽이 덜 보내는 양이 승인된 경로 예상 보낼 양의
 * 10bps 이하이면 승인된 경로다. 그 밖에는 예상 보낼 양이 적은 쪽, 같으면 V3다. `allowances`가 `null`이면 우대하지 않는다.
 */
export function selectExactOutputRoute({
  v3AmountIn,
  zeroExAmountIn,
  v3AmountInMaximum,
  zeroExAmountInMaximum,
  allowances,
}: SelectExactOutputRouteParams): RouteSource {
  if (allowances !== null) {
    const v3Approved = allowances.v3 >= v3AmountInMaximum;
    const zeroExApproved = allowances.zeroEx >= zeroExAmountInMaximum;
    if (v3Approved !== zeroExApproved) {
      const approved = v3Approved ? v3AmountIn : zeroExAmountIn;
      const other = v3Approved ? zeroExAmountIn : v3AmountIn;
      // (approved − other) / approved ≤ 10 / 10000 를 교차곱으로 비교한다.
      if ((approved - other) * BPS_DENOMINATOR <= approved * APPROVED_ROUTE_PREFERENCE_BPS) {
        return v3Approved ? "v3" : "0x";
      }
    }
  }
  return zeroExAmountIn < v3AmountIn ? "0x" : "v3";
}

/**
 * `exact-out`의 advantage. 다른 경로 예상 보낼 양 − 선택 경로 예상 보낼 양(raw, 음수 가능)이다.
 * 다른 경로 견적이 없으면 `null`이다(exact-output 스펙 AC-015).
 */
export function getExactOutputRouteAdvantageRaw(
  selectedAmountIn: bigint,
  otherAmountIn: bigint | null,
): bigint | null {
  return otherAmountIn === null ? null : otherAmountIn - selectedAmountIn;
}

/**
 * `exact-out` 견적의 최대 지불량(exact-output 스펙 AC-013). V3는 `getAmountInMaximum(amountIn, slippageBps)`(올림),
 * 0x는 `maxSellAmount`다. 견적에 예상 보낼 양·최대 지불량이 없으면(`exact-in` 견적) `null`이다.
 */
export function getExactOutputAmountInMaximum(
  quote: SwapQuote,
  slippageBps: SlippageBps,
): bigint | null {
  if (quote.source === "0x") return quote.amountInMaximum ?? null;
  return quote.amountIn === undefined ? null : getAmountInMaximum(quote.amountIn, slippageBps);
}

export type CombineExactOutputRouteParams = {
  v3: V3RouteOutcome;
  zeroEx: ZeroExRouteOutcome;
  slippageBps: SlippageBps;
  allowances: RouteAllowances;
};

/**
 * `exact-out`의 V3·0x 견적 결과를 하나의 견적 상태로 합친다(exact-output 스펙 AC-010·011·012·015, EC-01).
 * 실패 조합은 `combineRouteOutcomes`와 같다(F13 EC-8~12). 두 견적이 모두 성공하면 `selectExactOutputRoute`로 고르고
 * advantage는 `getExactOutputRouteAdvantageRaw`다.
 * 예상 보낼 양·최대 지불량이 없는 견적(`exact-in` 견적)은 V3면 `error`, 0x면 `unavailable`로 본다(오지 않는 입력).
 */
export function combineExactOutputRouteOutcomes({
  v3,
  zeroEx,
  slippageBps,
  allowances,
}: CombineExactOutputRouteParams): CombinedRouteResult {
  const v3Outcome: V3RouteOutcome =
    v3.status === "success" && v3.quote.amountIn === undefined ? { status: "error" } : v3;
  const zeroExOutcome: ZeroExRouteOutcome =
    zeroEx.status === "ok" &&
    (zeroEx.quote.amountIn === undefined || zeroEx.quote.amountInMaximum === undefined)
      ? { status: "unavailable" }
      : zeroEx;

  return combineOutcomes(v3Outcome, zeroExOutcome, (v3Quote, zeroExQuote) => {
    // 위에서 `amountIn`·`amountInMaximum`이 없는 견적을 걸렀다.
    const v3AmountIn = v3Quote.amountIn ?? 0n;
    const zeroExAmountIn = zeroExQuote.amountIn ?? 0n;
    const source = selectExactOutputRoute({
      v3AmountIn,
      zeroExAmountIn,
      v3AmountInMaximum: getAmountInMaximum(v3AmountIn, slippageBps),
      zeroExAmountInMaximum: zeroExQuote.amountInMaximum ?? 0n,
      allowances,
    });
    const [selected, selectedAmountIn, otherAmountIn] =
      source === "0x"
        ? [zeroExQuote, zeroExAmountIn, v3AmountIn]
        : [v3Quote, v3AmountIn, zeroExAmountIn];
    return {
      status: "success",
      quote: selected,
      advantageRaw: getExactOutputRouteAdvantageRaw(selectedAmountIn, otherAmountIn),
    };
  });
}

// ─── 0x 가격 영향 ───────────────────────────────────────────────────

// 가격 영향을 number로 바꿀 때 남기는 bps 소수 자릿수(10^-9 bps). `calculatePriceImpactBps`와 같다.
const PRICE_IMPACT_SCALE = 1_000_000_000n;

export type ZeroExPriceImpactParams = {
  amountInRaw: bigint;
  // 0x `buyAmount`.
  amountOut: bigint;
  // F9 단가. 없거나 조회 실패면 `null`.
  priceIn: UsdPrice | null;
  priceOut: UsdPrice | null;
};

/**
 * 0x 경로의 가격 영향(bps). `(보내는 USD − 받는 USD) / 보내는 USD × 10000`이다(DoD-16).
 * USD 환산은 F9 규칙(`toUsdMicros`, 버림)이고 비율에는 반올림 규칙을 더하지 않는다. 음수도 그대로 둔다.
 * 어느 한쪽 단가가 없거나(EC-16) 보내는 USD가 0이면(EC-27) `null`(알 수 없음)이다.
 */
export function calculateZeroExPriceImpactBps({
  amountInRaw,
  amountOut,
  priceIn,
  priceOut,
}: ZeroExPriceImpactParams): number | null {
  if (priceIn === null || priceOut === null) return null;
  const usdIn = toUsdMicros(amountInRaw, priceIn);
  if (usdIn === 0n) return null;
  const usdOut = toUsdMicros(amountOut, priceOut);

  const numerator = (usdIn - usdOut) * BPS_DENOMINATOR * PRICE_IMPACT_SCALE;
  return Number(numerator / usdIn) / Number(PRICE_IMPACT_SCALE);
}
