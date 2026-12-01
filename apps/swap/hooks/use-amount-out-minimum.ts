"use client";

import { getAmountOutMinimum } from "@/lib/slippage";
import { useSlippage } from "@/providers/slippage-provider";
import { useSwapQuote } from "@/providers/swap-quote-provider";

/**
 * 최소 수령량(스펙 §4.2). 견적 `status`가 `success`일 때만 값이 있고, 그 밖에는 `null`이다.
 * 선택 경로가 0x이면 0x 응답의 `minBuyAmount`(zerox-quote DoD-9), V3이면
 * `getAmountOutMinimum(quote.amountOut, slippageBps)`다(F4 DoD-24, zerox-quote §4.5).
 * `SlippageProvider`와 `SwapQuoteProvider` 안에서만 쓸 수 있다.
 */
export function useAmountOutMinimum(): bigint | null {
  const quoteState = useSwapQuote();
  const { slippageBps } = useSlippage();
  if (quoteState.status !== "success") return null;
  if (quoteState.quote.source === "0x") return quoteState.quote.minBuyAmount;
  return getAmountOutMinimum(quoteState.quote.amountOut, slippageBps);
}
