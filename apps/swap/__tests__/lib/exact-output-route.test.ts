import { maxUint256 } from "viem";
import { describe, expect, it } from "vitest";

import type { SlippageBps } from "@/lib/slippage";
import type { V3SwapQuote, ZeroExSwapQuote } from "@/lib/swap-quote";

import { getAmountInMaximum } from "@/lib/slippage";
import {
  type CombinedRouteResult,
  type RouteAllowances,
  type V3RouteOutcome,
  type ZeroExRouteOutcome,
  combineExactOutputRouteOutcomes,
  combineRouteOutcomes,
  getExactOutputAmountInMaximum,
  selectExactOutputRoute,
} from "@/lib/swap-route";

// 받는 금액 지정(exact-out) 경로 선택·실패 조합·advantage·최대 지불량의 순수 규칙만 다룬다.
// 판정 방법: 정적 견적 표본을 순수 함수에 넣고 결과를 스펙 리터럴이나 테스트 쪽 계산(bigint 올림·교차곱)과 비교한다.
// 기대값은 구현 출력에서 베끼지 않는다. mock 경계: 없음(순수 함수와 정적 표본만 쓴다).

const SLIPPAGE_BPS: SlippageBps = 50;
const BPS_DENOMINATOR = 10_000n;
// AC-011 우대 한도 0.1%(10bps).
const PREFERENCE_BPS = 10n;
// 지정 받는 금액. 모든 표본에서 같다.
const AMOUNT_OUT = 2_000_000_000n;
const ALLOWANCE_TARGET = "0x0000000000001fF3684f28c67538d4D072C22734" as const;

// 테스트 쪽 최대 지불량: ceil(amountIn × (10000 + bps) / 10000).
function expectedMaximum(amountIn: bigint, slippageBps: bigint): bigint {
  const numerator = amountIn * (BPS_DENOMINATOR + slippageBps);
  const quotient = numerator / BPS_DENOMINATOR;
  return numerator % BPS_DENOMINATOR === 0n ? quotient : quotient + 1n;
}

function v3Quote(amountIn: bigint): V3SwapQuote {
  return { source: "v3", amountOut: AMOUNT_OUT, fee: 500, priceImpactBps: 0, amountIn };
}

// 0x 받는 금액 지정 견적. 최대 지불량(maxSellAmount)은 따로 주지 않으면 예상 보낼 양에 슬리피지를 올림으로 더한 값이다.
function zeroExQuote(amountIn: bigint, amountInMaximum?: bigint): ZeroExSwapQuote {
  return {
    source: "0x",
    amountOut: AMOUNT_OUT,
    minBuyAmount: AMOUNT_OUT,
    fills: [],
    tokens: [],
    allowanceTarget: ALLOWANCE_TARGET,
    priceImpactBps: null,
    amountIn,
    amountInMaximum: amountInMaximum ?? expectedMaximum(amountIn, BigInt(SLIPPAGE_BPS)),
  };
}

function combine(
  v3: V3RouteOutcome,
  zeroEx: ZeroExRouteOutcome,
  allowances: RouteAllowances,
): CombinedRouteResult {
  return combineExactOutputRouteOutcomes({ v3, zeroEx, slippageBps: SLIPPAGE_BPS, allowances });
}

function selectedSource(result: CombinedRouteResult): "v3" | "0x" | null {
  if (result.status !== "success") return null;
  return result.quote.source === "0x" ? "0x" : "v3";
}

describe("받는 금액 지정 경로 선택 — 덜 보내는 경로를 고르고 최대 지불량을 올림으로 계산한다", () => {
  /**
   * @spec AC-010
   * @ac AC-010
   * @given 표본 ① V3 amountIn 100, 0x sellAmount 99 ② V3 amountIn 100, 0x sellAmount 101 ③ 둘 다 100
   * @when 경로를 고른다
   * @then 선택이 ① 0x ② V3 ③ V3다
   */
  it("[AC-010] 두 견적이 모두 성공하면 예상 보낼 양이 적은 경로를 고르고 같으면 V3다", () => {
    const samples = [
      { label: "①", v3: 100n, zeroEx: 99n, expected: "0x" },
      { label: "②", v3: 100n, zeroEx: 101n, expected: "v3" },
      { label: "③", v3: 100n, zeroEx: 100n, expected: "v3" },
    ] as const;

    for (const sample of samples) {
      // 우대가 없는 입력(allowance null, 양쪽 모두 충분)에서 같은 결과여야 한다.
      const allowanceSamples: { name: string; allowances: RouteAllowances }[] = [
        { name: "allowance 없음", allowances: null },
        { name: "양쪽 충분", allowances: { v3: maxUint256, zeroEx: maxUint256 } },
      ];
      for (const { name, allowances } of allowanceSamples) {
        const label = `${sample.label} ${name}`;

        const route = selectExactOutputRoute({
          v3AmountIn: sample.v3,
          zeroExAmountIn: sample.zeroEx,
          v3AmountInMaximum: expectedMaximum(sample.v3, BigInt(SLIPPAGE_BPS)),
          zeroExAmountInMaximum: expectedMaximum(sample.zeroEx, BigInt(SLIPPAGE_BPS)),
          allowances,
        });
        const combined = combine(
          { status: "success", quote: v3Quote(sample.v3) },
          { status: "ok", quote: zeroExQuote(sample.zeroEx) },
          allowances,
        );

        expect(route, `${label} 선택`).toBe(sample.expected);
        expect(combined.status, `${label} 결과 상태`).toBe("success");
        expect(selectedSource(combined), `${label} 결과 경로`).toBe(sample.expected);
      }
    }
  });

  /**
   * @spec AC-011
   * @ac AC-011
   * @given 연결 상태, V3 예상 보낼 양 100000 / ①② V3 대상 allowance만 V3 최대 지불량 이상, 0x 예상 보낼 양 ① 99900(정확히 10bps 적음) ② 99899(10bps 초과로 적음) / ③ 0x allowanceTarget allowance만 0x 최대 지불량 이상, 0x 예상 보낼 양 100050(5bps 많음) / ④ 두 대상 allowance 모두 충분, 0x 예상 보낼 양 99950
   * @when 경로를 고른다
   * @then 선택이 ① V3 ② 0x ③ 0x(우대) ④ 0x(우대 없이 적게 보내는 쪽)다
   */
  it("[AC-011] allowance가 충분한 경로를 10bps 경계까지 우대한다", () => {
    const v3AmountIn = 100_000n;
    const v3Maximum = expectedMaximum(v3AmountIn, BigInt(SLIPPAGE_BPS));
    // 표본 확인: ① 차이가 V3 예상 보낼 양의 정확히 10bps, ② 10bps 초과, ③ 0x가 5bps 많다.
    expect((v3AmountIn - 99_900n) * BPS_DENOMINATOR).toBe(v3AmountIn * PREFERENCE_BPS);
    expect((v3AmountIn - 99_899n) * BPS_DENOMINATOR > v3AmountIn * PREFERENCE_BPS).toBe(true);
    expect((100_050n - v3AmountIn) * BPS_DENOMINATOR).toBe(v3AmountIn * 5n);

    const samples: {
      label: string;
      zeroExAmountIn: bigint;
      allowances: (zeroExMaximum: bigint) => RouteAllowances;
      expected: "v3" | "0x";
    }[] = [
      {
        label: "① V3만 충분, 0x 정확히 10bps 적음",
        zeroExAmountIn: 99_900n,
        allowances: () => ({ v3: v3Maximum, zeroEx: 0n }),
        expected: "v3",
      },
      {
        label: "② V3만 충분, 0x 10bps 초과로 적음",
        zeroExAmountIn: 99_899n,
        allowances: () => ({ v3: v3Maximum, zeroEx: 0n }),
        expected: "0x",
      },
      {
        label: "③ 0x만 충분, 0x 5bps 많음",
        zeroExAmountIn: 100_050n,
        allowances: (zeroExMaximum) => ({ v3: 0n, zeroEx: zeroExMaximum }),
        expected: "0x",
      },
      {
        label: "④ 양쪽 충분, 0x 적음",
        zeroExAmountIn: 99_950n,
        allowances: () => ({ v3: maxUint256, zeroEx: maxUint256 }),
        expected: "0x",
      },
    ];

    for (const sample of samples) {
      const zeroExMaximum = expectedMaximum(sample.zeroExAmountIn, BigInt(SLIPPAGE_BPS));
      const allowances = sample.allowances(zeroExMaximum);

      const route = selectExactOutputRoute({
        v3AmountIn,
        zeroExAmountIn: sample.zeroExAmountIn,
        v3AmountInMaximum: v3Maximum,
        zeroExAmountInMaximum: zeroExMaximum,
        allowances,
      });
      const combined = combine(
        { status: "success", quote: v3Quote(v3AmountIn) },
        { status: "ok", quote: zeroExQuote(sample.zeroExAmountIn, zeroExMaximum) },
        allowances,
      );

      expect(route, `${sample.label} 선택`).toBe(sample.expected);
      expect(selectedSource(combined), `${sample.label} 결과 경로`).toBe(sample.expected);
    }
  });

  /**
   * @spec AC-011
   * @ac AC-011
   * @given V3 대상 allowance가 V3 예상 보낼 양 이상이지만 최대 지불량보다 작고, 0x allowanceTarget allowance는 0이며, 0x가 5bps 적게 보낸다
   * @when 경로를 고른다
   * @then V3가 allowance 충분으로 보이지 않아 선택이 0x다
   */
  it("[AC-011] 우대 판정의 allowance 비교 금액은 최대 지불량이다", () => {
    const v3AmountIn = 100_000n;
    const zeroExAmountIn = 99_950n;
    const v3Maximum = expectedMaximum(v3AmountIn, BigInt(SLIPPAGE_BPS));
    const zeroExMaximum = expectedMaximum(zeroExAmountIn, BigInt(SLIPPAGE_BPS));
    // 표본 확인: 0x가 정확히 5bps 적게 보내고(예상 보낼 양 기준이면 우대 범위), 최대 지불량이 예상 보낼 양보다 크다.
    expect((v3AmountIn - zeroExAmountIn) * BPS_DENOMINATOR).toBe(v3AmountIn * 5n);
    expect(v3Maximum > v3AmountIn).toBe(true);

    for (const v3Allowance of [v3AmountIn, v3Maximum - 1n]) {
      const label = `V3 allowance ${v3Allowance}`;
      const allowances: RouteAllowances = { v3: v3Allowance, zeroEx: 0n };

      const route = selectExactOutputRoute({
        v3AmountIn,
        zeroExAmountIn,
        v3AmountInMaximum: v3Maximum,
        zeroExAmountInMaximum: zeroExMaximum,
        allowances,
      });
      const combined = combine(
        { status: "success", quote: v3Quote(v3AmountIn) },
        { status: "ok", quote: zeroExQuote(zeroExAmountIn, zeroExMaximum) },
        allowances,
      );

      expect(route, `${label} 선택`).toBe("0x");
      expect(selectedSource(combined), `${label} 결과 경로`).toBe("0x");
    }
  });

  /**
   * @spec AC-015
   * @ac AC-015
   * @given ① 0x 99 선택, V3 100 ② 우대로 V3 100000 선택, 0x 99950 ③ 0x 실패로 V3만 있음
   * @when 경로 결과의 advantage를 계산한다
   * @then ① 1 ② -50 ③ 값이 없다
   */
  it("[AC-015] advantage는 다른 경로 예상 보낼 양 − 선택 경로 예상 보낼 양이다", () => {
    // ① 우대 없음, 0x가 덜 보낸다.
    const first = combine(
      { status: "success", quote: v3Quote(100n) },
      { status: "ok", quote: zeroExQuote(99n) },
      null,
    );
    expect(selectedSource(first), "① 선택").toBe("0x");
    expect(first.status === "success" ? first.advantageRaw : undefined, "① advantage").toBe(1n);

    // ② V3만 최대 지불량 이상 승인, 0x가 5bps 적게 보내 우대로 V3.
    const v3Maximum = expectedMaximum(100_000n, BigInt(SLIPPAGE_BPS));
    const second = combine(
      { status: "success", quote: v3Quote(100_000n) },
      { status: "ok", quote: zeroExQuote(99_950n) },
      { v3: v3Maximum, zeroEx: 0n },
    );
    expect(selectedSource(second), "② 선택").toBe("v3");
    expect(second.status === "success" ? second.advantageRaw : undefined, "② advantage").toBe(-50n);

    // ③ 0x 실패(유동성 없음·사용 불가·키 없음)로 V3만 있다.
    const zeroExFailures: ZeroExRouteOutcome[] = [
      { status: "no-liquidity" },
      { status: "unavailable" },
      { status: "no-key" },
    ];
    for (const zeroEx of zeroExFailures) {
      const label = `③ 0x ${zeroEx.status}`;
      const third = combine({ status: "success", quote: v3Quote(100n) }, zeroEx, null);
      expect(selectedSource(third), `${label} 선택`).toBe("v3");
      expect(
        third.status === "success" ? third.advantageRaw : undefined,
        `${label} advantage`,
      ).toBe(null);
    }
  });

  /**
   * @spec AC-012 EC-01
   * @ac AC-012
   * @given F13 EC-8~12 표본(V3 no-route+0x 성공, V3 성공+0x error, 둘 다 실패 등)을 exact-out 결과로 만든 것
   * @when 경로를 고른다
   * @then 각 표본의 선택 경로와 결과 상태가 F13 EC-8~12와 같다
   */
  it("[AC-012] 한쪽 실패 조합은 exact-in과 같은 결과 상태를 낸다", () => {
    type V3Kind = "success" | "no-route" | "error";
    type ZeroExKind = "ok" | "no-liquidity" | "unavailable" | "no-key";
    // F13 DoD-3·EC-8~12 리터럴. 경로는 결과가 success일 때만 있다.
    const samples: {
      label: string;
      v3: V3Kind;
      zeroEx: ZeroExKind;
      status: "success" | "no-route" | "error";
      route: "v3" | "0x" | null;
    }[] = [
      { label: "DoD-3", v3: "no-route", zeroEx: "ok", status: "success", route: "0x" },
      { label: "EC-8", v3: "success", zeroEx: "no-liquidity", status: "success", route: "v3" },
      { label: "EC-8", v3: "success", zeroEx: "unavailable", status: "success", route: "v3" },
      { label: "EC-8", v3: "success", zeroEx: "no-key", status: "success", route: "v3" },
      // EC-01: 지정 금액을 채울 유동성이 두 경로 모두 없다.
      {
        label: "EC-9·EC-01",
        v3: "no-route",
        zeroEx: "no-liquidity",
        status: "no-route",
        route: null,
      },
      { label: "EC-10", v3: "no-route", zeroEx: "no-key", status: "no-route", route: null },
      { label: "EC-10", v3: "no-route", zeroEx: "unavailable", status: "error", route: null },
      { label: "EC-11", v3: "error", zeroEx: "ok", status: "success", route: "0x" },
      { label: "EC-12", v3: "error", zeroEx: "no-liquidity", status: "error", route: null },
      { label: "EC-12", v3: "error", zeroEx: "unavailable", status: "error", route: null },
      { label: "EC-12", v3: "error", zeroEx: "no-key", status: "error", route: null },
    ];

    for (const sample of samples) {
      const label = `${sample.label} V3 ${sample.v3} + 0x ${sample.zeroEx}`;
      const exactOutV3: V3RouteOutcome =
        sample.v3 === "success"
          ? { status: "success", quote: v3Quote(1_000n) }
          : { status: sample.v3 };
      const exactOutZeroEx: ZeroExRouteOutcome =
        sample.zeroEx === "ok"
          ? { status: "ok", quote: zeroExQuote(990n) }
          : { status: sample.zeroEx };
      // 같은 조합의 exact-in 결과(수령량 견적, amountIn 없음).
      const exactInV3: V3RouteOutcome =
        sample.v3 === "success"
          ? { status: "success", quote: { amountOut: AMOUNT_OUT, fee: 500, priceImpactBps: 0 } }
          : { status: sample.v3 };
      const exactInZeroEx: ZeroExRouteOutcome =
        sample.zeroEx === "ok"
          ? {
              status: "ok",
              quote: {
                source: "0x",
                amountOut: AMOUNT_OUT,
                minBuyAmount: AMOUNT_OUT,
                fills: [],
                tokens: [],
                allowanceTarget: ALLOWANCE_TARGET,
                priceImpactBps: null,
              },
            }
          : { status: sample.zeroEx };

      const exactOut = combine(exactOutV3, exactOutZeroEx, null);
      const exactIn = combineRouteOutcomes({
        v3: exactInV3,
        zeroEx: exactInZeroEx,
        amountInRaw: 1_000n,
        allowances: null,
      });

      expect(exactOut.status, `${label} 결과 상태`).toBe(sample.status);
      expect(selectedSource(exactOut), `${label} 경로`).toBe(sample.route);
      expect(exactOut.status, `${label} exact-in과 같은 결과 상태`).toBe(exactIn.status);
      expect(selectedSource(exactOut), `${label} exact-in과 같은 경로`).toBe(
        selectedSource(exactIn),
      );
      if (exactOut.status === "success") {
        // 한쪽만 성공한 조합이라 다른 경로 견적이 없다.
        expect(exactOut.advantageRaw, `${label} advantage`).toBe(null);
      }
    }
  });

  /**
   * @spec AC-013
   * @ac AC-013
   * @given ① V3 amountIn 1001, 슬리피지 50bps(나누어떨어지지 않음) ② V3 amountIn 1000, 50bps ③ 0x 선택, maxSellAmount 1100
   * @when 최대 지불량을 계산한다
   * @then ① 1007(1001×10050/10000=1006.005 올림) ② 1005 ③ 1100이다
   */
  it("[AC-013] V3 최대 지불량은 amountIn × (10000 + 슬리피지 bps) / 10000 올림이고 0x는 maxSellAmount다", () => {
    // 표본 확인: ①은 나누어떨어지지 않고 ②는 나누어떨어진다.
    expect((1_001n * 10_050n) % BPS_DENOMINATOR).not.toBe(0n);
    expect((1_000n * 10_050n) % BPS_DENOMINATOR).toBe(0n);

    expect(getAmountInMaximum(1_001n, 50), "① getAmountInMaximum").toBe(1_007n);
    expect(getAmountInMaximum(1_000n, 50), "② getAmountInMaximum").toBe(1_005n);
    expect(getExactOutputAmountInMaximum(v3Quote(1_001n), 50), "① V3 견적").toBe(1_007n);
    expect(getExactOutputAmountInMaximum(v3Quote(1_000n), 50), "② V3 견적").toBe(1_005n);

    // ③ 0x는 슬리피지와 무관하게 응답 maxSellAmount 그대로다.
    for (const slippageBps of [10, 50, 100] as const) {
      expect(
        getExactOutputAmountInMaximum(zeroExQuote(1_000n, 1_100n), slippageBps),
        `③ 0x 슬리피지 ${slippageBps}`,
      ).toBe(1_100n);
    }
  });
});
