"use client";

import { useSwapTradeQuote } from "@/providers/swap-quote-provider";

/**
 * 최대 지불량(exact-output 스펙 AC-013). 지정 방향이 `exact-out`이고 견적 `status`가 `success`일 때만 값이 있고,
 * 그 밖에는 `null`이다. 선택 경로가 0x이면 0x 응답의 `maxSellAmount`, V3이면
 * `getAmountInMaximum(quote.amountIn, slippageBps)`(올림)다. 슬리피지만 바뀌면 V3 값은 즉시 다시 계산된다(EC-03).
 * `SwapQuoteProvider` 안에서만 쓸 수 있다.
 */
export function useAmountInMaximum(): bigint | null {
  return useSwapTradeQuote().amountInMaximum;
}
