import { maxUint256 } from "viem";
import { describe, expect, it } from "vitest";

import type { UsdPrice } from "@/lib/token-usd-price";

import { type RouteAllowances, calculateZeroExPriceImpactBps, selectRoute } from "@/lib/swap-route";

// 골격(T-10). 두 견적이 모두 성공했을 때의 경로 선택, 승인 경로 우대, 0x 경로 가격 영향의 순수 규칙만 다룬다.
// 판정 방법: 정적 표본을 순수 함수에 넣고 결과를 스펙 리터럴이나 테스트 쪽 계산(bigint·교차곱)과 비교한다. 기대값은 구현 출력에서 베끼지 않는다.
// allowance 읽기 실패(EC-19)·미연결(EC-20)의 우대 없음은 통합 테스트(T-12)가 맡는다.

// 보내는 금액(raw). allowance 표본은 이 값과 비교한다.
const AMOUNT_IN = 1_000_000_000_000_000_000n;
// "보내는 금액 이상" 표본: 정확히 보내는 금액, 무한 승인.
const SUFFICIENT_ALLOWANCES = [AMOUNT_IN, maxUint256] as const;
// "보내는 금액 미만" 표본.
const INSUFFICIENT_ALLOWANCE = AMOUNT_IN - 1n;

const BPS_DENOMINATOR = 10_000n;
// EC-15 우대 한도 0.1%(10bps).
const PREFERENCE_BPS = 10n;

type Route = "v3" | "0x";

function other(route: Route): Route {
  return route === "v3" ? "0x" : "v3";
}

// 경로별 수령량 표본을 선택 함수 입력으로 바꾼다.
function amounts(byRoute: Record<Route, bigint>) {
  return { v3AmountOut: byRoute.v3, zeroExAmountOut: byRoute["0x"] };
}

// approved 경로만 allowance가 보내는 금액 이상인 입력.
function onlyApproved(approved: Route, allowance: bigint): RouteAllowances {
  return approved === "v3"
    ? { v3: allowance, zeroEx: INSUFFICIENT_ALLOWANCE }
    : { v3: INSUFFICIENT_ALLOWANCE, zeroEx: allowance };
}

// F9 규칙: 금액 raw × numerator / denominator를 버림한 USD micros.
function usdMicros(amountRaw: bigint, price: UsdPrice): bigint {
  return (amountRaw * price.numerator) / price.denominator;
}

// 가격 영향 비교 자릿수(bps 소수 6자리). 비율 자체를 정수로 반올림하면 어긋나는 표본을 쓴다.
const BPS_DIGITS = 6;
const EXPECTED_SCALE = 1_000_000_000_000n;

// (보내는 USD − 받는 USD) / 보내는 USD를 bps로 테스트 쪽에서 계산한다(소수 12자리까지).
function expectedImpactBps(usdIn: bigint, usdOut: bigint): number {
  return (
    Number(((usdIn - usdOut) * BPS_DENOMINATOR * EXPECTED_SCALE) / usdIn) / Number(EXPECTED_SCALE)
  );
}

describe("경로 선택 — 두 견적 중 더 많이 받는 경로로 스왑하고, 승인된 경로는 작은 차이면 그대로 쓴다", () => {
  describe("두 견적이 모두 성공하면 수령량으로 고른다", () => {
    /**
     * @spec DoD-2
     * @given 두 견적이 모두 성공했고 승인 경로 우대에 해당하지 않으며(양쪽 allowance가 보내는 금액 이상), 0x buyAmount가 V3 amountOut보다 1 wei 많다
     * @when 선택 경로를 고른다
     * @then 선택 경로는 0x다
     */
    it("[DoD-2] 0x 수령량이 더 많으면 0x를 고른다", () => {
      const v3AmountOut = 2_000_000_000n;
      const zeroExAmountOut = v3AmountOut + 1n;
      for (const allowance of SUFFICIENT_ALLOWANCES) {
        const label = `allowance ${allowance}`;

        const route = selectRoute({
          v3AmountOut,
          zeroExAmountOut,
          amountInRaw: AMOUNT_IN,
          allowances: { v3: allowance, zeroEx: allowance },
        });

        expect(route, label).toBe("0x");
      }
    });

    /**
     * @spec DoD-2
     * @given 두 견적이 모두 성공했고 승인 경로 우대에 해당하지 않으며(양쪽 allowance가 보내는 금액 이상), 수령량 표본(V3 amountOut과 0x buyAmount가 같음, V3 amountOut이 0x buyAmount보다 많음)을 하나씩 반복한다
     * @when 선택 경로를 고른다
     * @then 선택 경로는 V3다
     */
    it("[DoD-2] 수령량이 같거나 V3가 더 많으면 V3를 고른다", () => {
      const samples: { label: string; v3: bigint; zeroEx: bigint }[] = [
        { label: "같음", v3: 2_000_000_000n, zeroEx: 2_000_000_000n },
        { label: "V3가 1 wei 많음", v3: 2_000_000_001n, zeroEx: 2_000_000_000n },
      ];
      for (const sample of samples) {
        for (const allowance of SUFFICIENT_ALLOWANCES) {
          const label = `${sample.label} / allowance ${allowance}`;

          const route = selectRoute({
            v3AmountOut: sample.v3,
            zeroExAmountOut: sample.zeroEx,
            amountInRaw: AMOUNT_IN,
            allowances: { v3: allowance, zeroEx: allowance },
          });

          expect(route, label).toBe("v3");
        }
      }
    });
  });

  describe("한쪽 경로만 승인되어 있을 때", () => {
    /**
     * @spec EC-15 DoD-2
     * @given 연결 상태이고 두 견적이 모두 성공했으며, 한쪽 경로만 allowance가 보내는 금액 이상이고 다른 쪽이 더 받는 양이 allowance가 충분한 경로 수령량의 정확히 0.1%(10bps)이고, allowance가 충분한 경로 수령량은 10000으로 나누어떨어지는 값이다. 표본(V3만 충분하고 0x가 더 받음, 0x만 충분하고 V3가 더 받음)을 하나씩 반복하고, 충분한 쪽 allowance는 보내는 금액과 같은 값과 maxUint256을 각각 쓴다
     * @when 선택 경로를 고른다
     * @then 선택 경로는 allowance가 충분한 경로다
     */
    it("[EC-15][DoD-2] 다른 경로가 더 받는 양이 10bps 이하이면 승인된 경로를 고른다", () => {
      const approvedOut = 1_000_000_000n;
      expect(approvedOut % BPS_DENOMINATOR).toBe(0n);
      const otherOut = approvedOut + (approvedOut * PREFERENCE_BPS) / BPS_DENOMINATOR;
      // 표본 확인: 차이가 승인된 경로 수령량의 정확히 10bps다.
      expect((otherOut - approvedOut) * BPS_DENOMINATOR).toBe(approvedOut * PREFERENCE_BPS);

      for (const approved of ["v3", "0x"] as const) {
        for (const allowance of SUFFICIENT_ALLOWANCES) {
          const label = `${approved}만 충분 / allowance ${allowance}`;

          const route = selectRoute({
            ...amounts({ [approved]: approvedOut, [other(approved)]: otherOut } as Record<
              Route,
              bigint
            >),
            amountInRaw: AMOUNT_IN,
            allowances: onlyApproved(approved, allowance),
          });

          expect(route, label).toBe(approved);
        }
      }
    });

    /**
     * @spec EC-15 DoD-2
     * @given 연결 상태이고 두 견적이 모두 성공했으며, 한쪽 경로만 allowance가 보내는 금액 이상이고 다른 쪽이 더 받는 양이 allowance가 충분한 경로 수령량의 10bps보다 1 wei 많다. allowance가 충분한 경로 수령량은 10^6 이상이고, 차이는 더 받는 경로 수령량 기준으로는 10bps 이하가 되는 값이다. 표본(V3만 충분하고 0x가 더 받음, 0x만 충분하고 V3가 더 받음)을 하나씩 반복한다
     * @when 선택 경로를 고른다
     * @then 선택 경로는 수령량이 많은 경로다
     */
    it("[EC-15][DoD-2] 다른 경로가 더 받는 양이 10bps를 넘으면 수령량이 많은 경로를 고른다", () => {
      const approvedOut = 1_000_000n;
      const otherOut = approvedOut + (approvedOut * PREFERENCE_BPS) / BPS_DENOMINATOR + 1n;
      // 표본 확인: 승인된 경로 기준으로는 10bps 초과, 더 받는 경로 기준으로는 10bps 이하다.
      expect((otherOut - approvedOut) * BPS_DENOMINATOR > approvedOut * PREFERENCE_BPS).toBe(true);
      expect((otherOut - approvedOut) * BPS_DENOMINATOR <= otherOut * PREFERENCE_BPS).toBe(true);

      for (const approved of ["v3", "0x"] as const) {
        const label = `${approved}만 충분, ${other(approved)}가 더 받음`;

        const route = selectRoute({
          ...amounts({ [approved]: approvedOut, [other(approved)]: otherOut } as Record<
            Route,
            bigint
          >),
          amountInRaw: AMOUNT_IN,
          allowances: onlyApproved(approved, AMOUNT_IN),
        });

        expect(route, label).toBe(other(approved));
      }
    });

    /**
     * @spec EC-15 DoD-2
     * @given 연결 상태이고 두 견적이 모두 성공했으며 양쪽 모두 allowance가 보내는 금액 미만이고, 한쪽 수령량이 다른 쪽보다 10bps 이하로 많다
     * @when 선택 경로를 고른다
     * @then 승인 경로 우대 없이 수령량이 많은 경로를 고른다
     */
    it("[EC-15][DoD-2] 양쪽 모두 승인되지 않았으면 차이가 10bps 이하여도 수령량으로 고른다", () => {
      const lessOut = 1_000_000_000n;
      const moreOut = lessOut + (lessOut * PREFERENCE_BPS) / BPS_DENOMINATOR;
      // 표본 확인: 차이가 10bps 이하다.
      expect((moreOut - lessOut) * BPS_DENOMINATOR <= lessOut * PREFERENCE_BPS).toBe(true);

      for (const more of ["v3", "0x"] as const) {
        const label = `${more}가 더 받음`;

        const route = selectRoute({
          ...amounts({ [more]: moreOut, [other(more)]: lessOut } as Record<Route, bigint>),
          amountInRaw: AMOUNT_IN,
          allowances: { v3: INSUFFICIENT_ALLOWANCE, zeroEx: 0n },
        });

        expect(route, label).toBe(more);
      }
    });
  });

  describe("0x 경로의 가격 영향", () => {
    /**
     * @spec DoD-16
     * @given 선택 경로가 0x이고 보내는 토큰과 받는 토큰의 F9 USD 단가가 있으며, 단가 표본은 분수 단가(numerator가 denominator로 나누어떨어지지 않음)와 나누어떨어지지 않는 결과를 내는 금액을 포함한다
     * @when 0x 경로의 가격 영향을 계산한다
     * @then 가격 영향은 F9 단가로 환산한 보내는 금액 USD와 받는 금액(buyAmount) USD로 구한 (보내는 USD − 받는 USD) / 보내는 USD다
     * @then USD 환산(F9 단가 → USD micros)은 F9 규칙대로 버림하고, 가격 영향 비율 자체는 반올림 규칙을 더하지 않는다
     */
    it("[DoD-16] 0x 경로의 가격 영향은 F9 단가로 (보내는 USD − 받는 USD) / 보내는 USD다", () => {
      const samples: {
        label: string;
        amountInRaw: bigint;
        amountOut: bigint;
        priceIn: UsdPrice;
        priceOut: UsdPrice;
      }[] = [
        {
          // 버림 전 보내는 USD는 3.33…이고 버림 후 3이다. 버림하지 않으면 4000bps가 된다.
          label: "보내는 USD 버림",
          amountInRaw: 10n,
          amountOut: 2n,
          priceIn: { numerator: 1n, denominator: 3n },
          priceOut: { numerator: 1n, denominator: 1n },
        },
        {
          label: "18자리 토큰 → 6자리 토큰",
          amountInRaw: 1_000_000_000_000_000_000n,
          amountOut: 3_100_000_000n,
          priceIn: { numerator: 3_141_592_653n, denominator: 1_000_000_000_000_000_000n },
          priceOut: { numerator: 999_999n, denominator: 1_000_000n },
        },
        {
          label: "양쪽 분수 단가, 양쪽 버림",
          amountInRaw: 123_456_789_012_345_678n,
          amountOut: 287_123n,
          priceIn: { numerator: 7n, denominator: 3_000_000_000_000n },
          priceOut: { numerator: 1_000_003n, denominator: 1_000_000n },
        },
      ];
      for (const sample of samples) {
        const { label } = sample;
        // 표본 확인: 분수 단가이고 비율이 정수 bps로 나누어떨어지지 않는다.
        expect(sample.priceIn.numerator % sample.priceIn.denominator, label).not.toBe(0n);
        const usdIn = usdMicros(sample.amountInRaw, sample.priceIn);
        const usdOut = usdMicros(sample.amountOut, sample.priceOut);
        expect(((usdIn - usdOut) * BPS_DENOMINATOR) % usdIn, label).not.toBe(0n);

        const impact = calculateZeroExPriceImpactBps({
          amountInRaw: sample.amountInRaw,
          amountOut: sample.amountOut,
          priceIn: sample.priceIn,
          priceOut: sample.priceOut,
        });

        expect(impact, label).not.toBeNull();
        expect(impact ?? Number.NaN, label).toBeCloseTo(
          expectedImpactBps(usdIn, usdOut),
          BPS_DIGITS,
        );
      }

      // 보내는 USD 버림 표본의 값(스펙 식으로 손으로 계산: (3 − 2) / 3 × 10000).
      const first = calculateZeroExPriceImpactBps({
        amountInRaw: 10n,
        amountOut: 2n,
        priceIn: { numerator: 1n, denominator: 3n },
        priceOut: { numerator: 1n, denominator: 1n },
      });
      expect(first ?? Number.NaN).toBeCloseTo(10_000 / 3, BPS_DIGITS);
    });

    /**
     * @spec EC-27
     * @given 선택 경로가 0x이고 보내는 토큰과 받는 토큰의 F9 USD 단가가 있으며, 보내는 금액을 F9 단가로 환산한 USD micros가 0이다
     * @when 0x 경로의 가격 영향을 계산한다
     * @then 가격 영향은 알 수 없음(null)이다
     */
    it("[EC-27] 보내는 금액의 USD 환산값이 0이면 가격 영향은 알 수 없음이다", () => {
      const samples: { label: string; amountInRaw: bigint; priceIn: UsdPrice }[] = [
        { label: "1 미만으로 버림", amountInRaw: 2n, priceIn: { numerator: 1n, denominator: 3n } },
        {
          label: "작은 금액 × 작은 단가",
          amountInRaw: 999_999_999_999n,
          priceIn: { numerator: 1n, denominator: 1_000_000_000_000n },
        },
      ];
      for (const sample of samples) {
        const { label } = sample;
        // 표본 확인: 보내는 USD micros가 0이다.
        expect(usdMicros(sample.amountInRaw, sample.priceIn), label).toBe(0n);

        const impact = calculateZeroExPriceImpactBps({
          amountInRaw: sample.amountInRaw,
          amountOut: 1_000_000n,
          priceIn: sample.priceIn,
          priceOut: { numerator: 1n, denominator: 1n },
        });

        expect(impact, label).toBeNull();
      }
    });
  });
});
