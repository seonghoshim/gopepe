import type { Locator, Page } from "@playwright/test";

// 견적 정보 영역과 행(F3 스펙 §4.3 식별자). 받는 칸 금액 칸은 `swap-form.ts`의 `amountInput(page, "out")`이다.
export function quoteDetails(page: Page): Locator {
  return page.getByTestId("quote-details");
}

export function quoteAmountOutRow(page: Page): Locator {
  return quoteDetails(page).getByTestId("quote-amount-out");
}

export function quotePriceImpactRow(page: Page): Locator {
  return quoteDetails(page).getByTestId("quote-price-impact");
}

// zerox-quote 스펙 §4.5: 수수료 티어 판정은 경로 행(`quote-route`)의 `data-fee`로 한다.
export function quoteFeeTierRow(page: Page): Locator {
  return quoteDetails(page).getByTestId("quote-route");
}

// 가격 영향 등급 값(F3 스펙 §4.3).
export const PRICE_IMPACT_SEVERITY = /^(normal|warning|error)$/;
