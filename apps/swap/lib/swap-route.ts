import type { UsdPrice } from "@/lib/token-usd-price";
import type { SwapQuote, V3SwapQuote, ZeroExSwapQuote } from "@/lib/swap-quote";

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
  if (zeroEx.status === "ok") {
    if (v3.status !== "success") {
      return { status: "success", quote: zeroEx.quote, advantageRaw: null };
    }
    const source = selectRoute({
      v3AmountOut: v3.quote.amountOut,
      zeroExAmountOut: zeroEx.quote.amountOut,
      amountInRaw,
      allowances,
    });
    const [selected, other] = source === "0x" ? [zeroEx.quote, v3.quote] : [v3.quote, zeroEx.quote];
    return {
      status: "success",
      quote: selected,
      advantageRaw: getRouteAdvantageRaw(selected.amountOut, other.amountOut),
    };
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
