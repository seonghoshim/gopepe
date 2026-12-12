import { type Address, maxUint256 } from "viem";
import { describe, expect, it } from "vitest";

import type { SwapQuote, SwapQuoteState, V3SwapQuote, ZeroExSwapQuote } from "@/lib/swap-quote";

import { PINNED_TOKENS_BY_CHAIN, type Token } from "@/config/tokens";
import {
  type PrimaryButtonExactOutputParams,
  type PrimaryButtonSourceParams,
  type PrimaryButtonState,
  getPrimaryButtonState,
  getPrimaryButtonStateParams,
  isPrimaryButtonEnabled,
} from "@/lib/primary-button-state";
import { getAmountOutMinimum } from "@/lib/slippage";
import { getApproveAmount } from "@/lib/swap-transaction";
import { parseAmountRaw } from "@/lib/token-amount";

// 받는 금액 지정(exact-out) 주 버튼 판정의 순수 규칙만 다룬다.
// 판정 방법: 화면의 원래 값(토큰, 지정 받는 금액, 잔액, 견적, 최대 지불량, allowance)을 정적 표본으로 만들어
// `getPrimaryButtonStateParams`(exactOut 포함) → `getPrimaryButtonState`로 판정하고 결과 상태·활성 여부를 스펙 리터럴과 비교한다.
// native-eth-button-state 테스트와 같은 방식이다. mock 경계: 없음(순수 함수와 정적 표본만 쓴다).

const CHAIN_ID = 1;
const ALLOWANCE_TARGET: Address = "0x0000000000001fF3684f28c67538d4D072C22734";
// 충분한 잔액. 표본마다 잔액을 정하지 않을 때 쓴다.
const ENOUGH_BALANCE = 10n ** 30n;
const AMOUNT_OUT_RAW = 2_000_000_000n;

function pinned(symbol: "ETH" | "WETH" | "USDC" | "USDT" | "DAI"): Token {
  const token = PINNED_TOKENS_BY_CHAIN[CHAIN_ID].find((candidate) => candidate.symbol === symbol);
  if (!token) throw new Error(`체인 ${CHAIN_ID}의 고정 토큰 ${symbol}가 없다`);
  return token;
}

function v3Quote(amountIn: bigint, amountOut = AMOUNT_OUT_RAW): V3SwapQuote {
  return { source: "v3", amountOut, fee: 500, priceImpactBps: 0, amountIn };
}

function zeroExQuote({
  amountIn,
  amountInMaximum,
  transactionValue,
  ethIn,
}: {
  amountIn: bigint;
  amountInMaximum: bigint;
  transactionValue?: bigint;
  ethIn: boolean;
}): ZeroExSwapQuote {
  return {
    source: "0x",
    amountOut: AMOUNT_OUT_RAW,
    minBuyAmount: AMOUNT_OUT_RAW,
    fills: [],
    tokens: [],
    allowanceTarget: ethIn ? null : ALLOWANCE_TARGET,
    ...(transactionValue === undefined
      ? {}
      : {
          transaction: {
            to: "0x0000000000001fF3684f28c67538d4D072C22734",
            data: "0xdeadbeef",
            value: transactionValue,
          },
        }),
    priceImpactBps: null,
    amountIn,
    amountInMaximum,
  };
}

function success(quote: SwapQuote): SwapQuoteState {
  return { status: "success", quote };
}

type ExactOutSample = {
  tokenIn: Token;
  tokenOut: Token;
  quote: SwapQuoteState;
  exactOut: PrimaryButtonExactOutputParams;
  balanceInRaw: bigint | null;
  allowance?: bigint | null;
  amountOutMinimum?: bigint | null;
};

// exact-out 표본의 판정 입력. 보내는 칸 금액(amountInRaw)은 exact-out에서 비어 있다(`null`).
function exactOutSource(sample: ExactOutSample): PrimaryButtonSourceParams {
  const allowance = sample.allowance === undefined ? maxUint256 : sample.allowance;
  return {
    walletStatus: "connected",
    phase: "idle",
    tokenIn: sample.tokenIn,
    tokenOut: sample.tokenOut,
    amountInRaw: null,
    balanceInRaw: sample.balanceInRaw,
    quote: sample.quote,
    amountOutMinimum: sample.amountOutMinimum ?? null,
    allowance:
      allowance === null
        ? { status: "loading", allowance: null }
        : { status: "success", allowance },
    exactOut: sample.exactOut,
  };
}

function stateOf(source: PrimaryButtonSourceParams): PrimaryButtonState {
  return getPrimaryButtonState(getPrimaryButtonStateParams(source));
}

describe("받는 금액 지정 주 버튼 판정 — 견적이 끝난 뒤 최대 지불량으로 잔액과 승인을 판정한다", () => {
  /**
   * @spec AC-018
   * @ac AC-018
   * @given exact-out, 지정 받는 금액 '' 또는 '0' 또는 '0.0'
   * @when 주 버튼 상태를 판정한다
   * @then 상태가 enter-amount이고 비활성이다
   */
  it("[AC-018] 지정 받는 금액이 비었거나 0이면 enter-amount다", () => {
    const tokenOut = pinned("USDC");
    for (const input of ["", "0", "0.0"]) {
      const amountOutRaw = parseAmountRaw(input, tokenOut.decimals);
      // 잔액 0·충분 모두에서 같다(금액이 없으면 잔액 부족보다 먼저다).
      for (const balanceInRaw of [0n, ENOUGH_BALANCE]) {
        const label = `입력 '${input}' / 잔액 ${balanceInRaw}`;

        const state = stateOf(
          exactOutSource({
            tokenIn: pinned("WETH"),
            tokenOut,
            quote: { status: "idle", quote: null },
            exactOut: { amountOutRaw, amountInMaximum: null },
            balanceInRaw,
          }),
        );

        expect(state, label).toBe("enter-amount");
        expect(isPrimaryButtonEnabled(state), `${label} 활성`).toBe(false);
      }
    }
  });

  /**
   * @spec AC-019 EC-04
   * @ac AC-019
   * @given exact-out 견적 success, 예상 보낼 양 1000, 최대 지불량 1005, 잔액 ① 999 ② 1000 ③ 1004 ④ 1005
   * @when 주 버튼 상태를 판정한다
   * @then ①②③ insufficient-balance이고 비활성, ④ 잔액 부족이 아니다
   */
  it("[AC-019] 견적 success에서 최대 지불량이 잔액보다 크면 insufficient-balance다", () => {
    const routes: { name: string; quote: SwapQuote }[] = [
      { name: "V3", quote: v3Quote(1_000n) },
      {
        name: "0x",
        quote: zeroExQuote({ amountIn: 1_000n, amountInMaximum: 1_005n, ethIn: false }),
      },
    ];
    const samples = [
      { label: "① 999", balance: 999n, insufficient: true },
      { label: "② 1000(예상 보낼 양과 같음)", balance: 1_000n, insufficient: true },
      { label: "③ 1004", balance: 1_004n, insufficient: true },
      { label: "④ 1005(최대 지불량과 같음)", balance: 1_005n, insufficient: false },
    ];

    for (const route of routes) {
      for (const sample of samples) {
        const label = `${route.name} ${sample.label}`;

        const state = stateOf(
          exactOutSource({
            tokenIn: pinned("USDC"),
            tokenOut: pinned("WETH"),
            quote: success(route.quote),
            exactOut: { amountOutRaw: AMOUNT_OUT_RAW, amountInMaximum: 1_005n },
            balanceInRaw: sample.balance,
          }),
        );

        if (sample.insufficient) {
          expect(state, label).toBe("insufficient-balance");
          expect(isPrimaryButtonEnabled(state), `${label} 활성`).toBe(false);
        } else {
          expect(state, label).not.toBe("insufficient-balance");
          // allowance가 충분한 ERC-20이라 스왑할 수 있다.
          expect(state, label).toBe("swap-ready");
        }
      }
    }
  });

  /**
   * @spec AC-019 EC-09
   * @ac AC-019
   * @given 지정 받는 금액이 있고 잔액 0, 견적 loading·no-route·error
   * @when 주 버튼 상태를 판정한다
   * @then 각 상태가 같은 견적 상태의 exact-in 판정 결과(F3·F13)와 같고 insufficient-balance가 아니다
   */
  it("[AC-019] 견적이 success가 아니면 잔액 부족을 판정하지 않는다", () => {
    // F3·F13 견적 상태별 주 버튼 리터럴.
    const expectedByStatus = {
      loading: "quoting",
      "no-route": "no-route",
      error: "quote-error",
    } as const;

    for (const tokenIn of [pinned("USDC"), pinned("ETH")]) {
      for (const status of ["loading", "no-route", "error"] as const) {
        const label = `${tokenIn.symbol} 견적 ${status}`;
        const quote: SwapQuoteState = { status, quote: null };

        const exactOutState = stateOf(
          exactOutSource({
            tokenIn,
            tokenOut: pinned("DAI"),
            quote,
            exactOut: { amountOutRaw: AMOUNT_OUT_RAW, amountInMaximum: null },
            balanceInRaw: 0n,
          }),
        );
        // 같은 견적 상태의 exact-in 판정(보내는 금액이 잔액 이하인 입력).
        const exactInState = stateOf({
          ...exactOutSource({
            tokenIn,
            tokenOut: pinned("DAI"),
            quote,
            exactOut: { amountOutRaw: null, amountInMaximum: null },
            balanceInRaw: ENOUGH_BALANCE,
          }),
          amountInRaw: 1_000n,
          exactOut: undefined,
        });

        expect(exactOutState, label).toBe(expectedByStatus[status]);
        expect(exactOutState, `${label} exact-in과 같음`).toBe(exactInState);
        expect(exactOutState, label).not.toBe("insufficient-balance");
      }
    }
  });

  /**
   * @spec AC-019 EC-08
   * @ac AC-019
   * @given 보내는 토큰 ETH, 선택 0x / ①② maxSellAmount 1000, transaction.value 1010, 잔액 ① 1005 ② 1010 / ③ maxSellAmount 1000, transaction.value 990, 잔액 995
   * @when 주 버튼 상태를 판정한다
   * @then ① insufficient-balance ② 잔액 부족이 아니다 ③ insufficient-balance(transaction.value보다 큰 최대 지불량으로 비교)
   */
  it("[AC-019] ETH 보내기 0x는 최대 지불량과 transaction.value 중 큰 값으로 잔액을 비교한다", () => {
    const samples = [
      { label: "①", transactionValue: 1_010n, balance: 1_005n, insufficient: true },
      { label: "②", transactionValue: 1_010n, balance: 1_010n, insufficient: false },
      { label: "③", transactionValue: 990n, balance: 995n, insufficient: true },
    ];

    for (const sample of samples) {
      const label = `${sample.label} value ${sample.transactionValue} / 잔액 ${sample.balance}`;

      const state = stateOf(
        exactOutSource({
          tokenIn: pinned("ETH"),
          tokenOut: pinned("USDC"),
          quote: success(
            zeroExQuote({
              amountIn: 990n,
              amountInMaximum: 1_000n,
              transactionValue: sample.transactionValue,
              ethIn: true,
            }),
          ),
          exactOut: { amountOutRaw: AMOUNT_OUT_RAW, amountInMaximum: 1_000n },
          balanceInRaw: sample.balance,
          allowance: null,
        }),
      );

      if (sample.insufficient) {
        expect(state, label).toBe("insufficient-balance");
        expect(isPrimaryButtonEnabled(state), `${label} 활성`).toBe(false);
      } else {
        expect(state, label).not.toBe("insufficient-balance");
        // ETH 보내기는 approve가 필요 없다.
        expect(state, label).toBe("swap-ready");
      }
    }
  });

  /**
   * @spec AC-020
   * @ac AC-020
   * @given 선택 경로 승인 대상 allowance ① 최대 지불량 − 1 ② 최대 지불량, 0 초기화 대상 토큰의 기존 allowance가 예상 보낼 양 이상·최대 지불량 미만
   * @when 승인 필요와 0 초기화 여부를 판정한다
   * @then ① 승인 필요 ② 승인 불필요이고, 0 초기화 대상은 0 초기화가 필요하다
   */
  it("[AC-020] ERC-20 승인 필요 여부와 0 초기화 비교 금액은 최대 지불량이다", () => {
    const amountIn = 1_000n;
    const amountInMaximum = 1_005n;
    const routes: { name: string; quote: SwapQuote }[] = [
      { name: "V3", quote: v3Quote(amountIn) },
      { name: "0x", quote: zeroExQuote({ amountIn, amountInMaximum, ethIn: false }) },
    ];

    for (const route of routes) {
      const base = {
        tokenOut: pinned("WETH"),
        quote: success(route.quote),
        exactOut: { amountOutRaw: AMOUNT_OUT_RAW, amountInMaximum },
        balanceInRaw: ENOUGH_BALANCE,
      };

      // ① 최대 지불량 − 1: 예상 보낼 양 이상이어도 승인이 필요하다.
      const below = stateOf(
        exactOutSource({ ...base, tokenIn: pinned("USDC"), allowance: amountInMaximum - 1n }),
      );
      expect(below, `${route.name} ① 승인 필요`).toBe("approve-required");
      const belowBatch = getPrimaryButtonState({
        ...getPrimaryButtonStateParams(
          exactOutSource({ ...base, tokenIn: pinned("USDC"), allowance: amountInMaximum - 1n }),
        ),
        batchAvailable: true,
      });
      expect(belowBatch, `${route.name} ① 배치 가능`).toBe("batch-ready");

      // ② 최대 지불량: 승인이 필요 없다.
      const equal = stateOf(
        exactOutSource({ ...base, tokenIn: pinned("USDC"), allowance: amountInMaximum }),
      );
      expect(equal, `${route.name} ② 승인 불필요`).toBe("swap-ready");

      // 0 초기화 대상(Ethereum USDT): 기존 allowance가 예상 보낼 양 이상·최대 지불량 미만.
      const usdt = pinned("USDT");
      for (const existing of [amountIn, amountInMaximum - 1n]) {
        const label = `${route.name} USDT allowance ${existing}`;
        const params = getPrimaryButtonStateParams(
          exactOutSource({ ...base, tokenIn: usdt, allowance: existing }),
        );

        expect(getPrimaryButtonState(params), `${label} 승인 필요`).toBe("approve-required");
        // allowance 비교 금액(approve 금액 판정에 넘기는 값)은 최대 지불량이다.
        expect(params.amountInRaw, `${label} 비교 금액`).toBe(amountInMaximum);
        expect(
          getApproveAmount({
            chainId: CHAIN_ID,
            token: usdt.address,
            allowance: existing,
            amountInRaw: params.amountInRaw ?? 0n,
          }),
          `${label} 0 초기화`,
        ).toBe(0n);
      }
    }
  });

  /**
   * @spec AC-026
   * @ac AC-026
   * @given ETH→WETH exact-out, 지정 받는 금액 1000, 잔액 ① 999 ② 1000
   * @when 주 버튼 상태를 판정한다
   * @then ① insufficient-balance ② wrap이다
   */
  it("[AC-026] wrap은 지정 받는 금액으로 잔액을 판정한다", () => {
    const samples = [
      { label: "① 999", balance: 999n, expected: "insufficient-balance" },
      { label: "② 1000", balance: 1_000n, expected: "wrap-ready" },
    ] as const;

    for (const sample of samples) {
      const state = stateOf(
        exactOutSource({
          tokenIn: pinned("ETH"),
          tokenOut: pinned("WETH"),
          quote: { status: "wrap", quote: null, amountOut: 1_000n },
          exactOut: { amountOutRaw: 1_000n, amountInMaximum: null },
          balanceInRaw: sample.balance,
          allowance: null,
        }),
      );

      expect(state, sample.label).toBe(sample.expected);
    }
  });

  /**
   * @spec AC-029
   * @ac AC-029
   * @given exact-out 견적 success이고 같은 수치를 exact-in으로 보면 최소 수령량이 0이 되는 표본
   * @when 주 버튼 상태를 판정한다
   * @then 상태가 amount-too-small이 아니다
   */
  it("[AC-029] exact-out에서는 amount-too-small을 판정하지 않는다", () => {
    // 받는 양 1 raw에 슬리피지 50bps면 exact-in 최소 수령량은 0이다.
    const amountOutRaw = 1n;
    const amountOutMinimum = getAmountOutMinimum(amountOutRaw, 50);
    expect(amountOutMinimum).toBe(0n);

    for (const tokenIn of [pinned("USDC"), pinned("ETH")]) {
      const label = tokenIn.symbol;
      const quote = success(v3Quote(1_000n, amountOutRaw));

      // 같은 수치의 exact-in 판정은 amount-too-small이다(표본 확인).
      const exactInState = stateOf({
        ...exactOutSource({
          tokenIn,
          tokenOut: pinned("DAI"),
          quote,
          exactOut: { amountOutRaw: null, amountInMaximum: null },
          balanceInRaw: ENOUGH_BALANCE,
          amountOutMinimum,
        }),
        amountInRaw: 1_000n,
        exactOut: undefined,
      });
      expect(exactInState, `${label} exact-in`).toBe("amount-too-small");

      const exactOutState = stateOf(
        exactOutSource({
          tokenIn,
          tokenOut: pinned("DAI"),
          quote,
          exactOut: { amountOutRaw, amountInMaximum: 1_005n },
          balanceInRaw: ENOUGH_BALANCE,
          amountOutMinimum,
        }),
      );
      expect(exactOutState, `${label} exact-out`).not.toBe("amount-too-small");
      expect(exactOutState, `${label} exact-out`).toBe("swap-ready");
    }
  });
});
