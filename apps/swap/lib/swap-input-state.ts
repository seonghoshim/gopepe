import type { Token } from "@/config/tokens";
import type { SwapQuoteState } from "@/lib/swap-quote";

import { isNativeToken } from "@/lib/token-amount";

// 연결 상태에서 주 버튼이 표시하는 입력 상태. 복원 중·미연결은 화면이 F1 분기로 먼저 처리한다.
export type SwapInputState =
  | "select-token"
  | "enter-amount"
  | "insufficient-balance"
  | "input-valid";

export type SwapInputStateParams = {
  tokenIn: Token | null;
  tokenOut: Token | null;
  // §4.3 `amountInRaw`. 빈 값·`.`이면 `null`.
  amountInRaw: bigint | null;
  // 보내는 토큰의 정수 잔액. 성공한 잔액이 없으면(읽는 중·실패) `null`이고 잔액 부족을 판정하지 않는다.
  balanceInRaw: bigint | null;
};

// 견적할 수 없는 입력 상태. 견적 상태 `idle`과 같은 조건이다.
export type IncompleteSwapInputState = "select-token" | "enter-amount";

export type IncompleteSwapInputParams = Pick<
  SwapInputStateParams,
  "tokenIn" | "tokenOut" | "amountInRaw"
>;

/**
 * 토큰 미선택이면 `select-token`, 금액이 비었거나 0이면 `enter-amount`, 둘 다 아니면 `null`이다.
 * `getSwapInputState`와 견적 `idle` 판정이 이 함수를 함께 쓴다.
 */
export function getIncompleteSwapInputState({
  tokenIn,
  tokenOut,
  amountInRaw,
}: IncompleteSwapInputParams): IncompleteSwapInputState | null {
  if (tokenIn === null || tokenOut === null) return "select-token";
  if (amountInRaw === null || amountInRaw === 0n) return "enter-amount";
  return null;
}

/**
 * 견적 상태가 `idle`인 입력인지 판정한다(토큰 미선택 또는 금액이 비었거나 0).
 */
export function isSwapInputIdle(params: IncompleteSwapInputParams): boolean {
  return getIncompleteSwapInputState(params) !== null;
}

/**
 * `select-token`, `enter-amount`, `insufficient-balance`, `input-valid` 순으로 먼저 해당하는 상태를 돌려준다.
 * 잔액 부족은 표시용 버림값이 아니라 입력 정수와 잔액 정수로 판정한다.
 */
export function getSwapInputState({
  tokenIn,
  tokenOut,
  amountInRaw,
  balanceInRaw,
}: SwapInputStateParams): SwapInputState {
  const incomplete = getIncompleteSwapInputState({ tokenIn, tokenOut, amountInRaw });
  if (incomplete !== null) return incomplete;
  if (amountInRaw !== null && balanceInRaw !== null && amountInRaw > balanceInRaw) {
    return "insufficient-balance";
  }
  return "input-valid";
}

// ─── 받는 금액 지정(exact-out) ─────────────────────────────────────

export type ExactOutputRequiredAmountParams = {
  quote: SwapQuoteState;
  tokenIn: Pick<Token, "address"> | null;
  // 선택 경로의 최대 지불량(`useAmountInMaximum()`). 견적 `success`가 아니면 `null`.
  amountInMaximum: bigint | null;
  // 지정 받는 금액. 빈 값·`.`이면 `null`.
  amountOutRaw: bigint | null;
};

/**
 * `exact-out`에서 보내는 토큰 잔액과 비교할 금액(exact-output 스펙 AC-019·026, EC-08·09).
 * - 견적 `wrap`: 지정 받는 금액
 * - 견적 `success`: 최대 지불량. 보내는 토큰이 ETH이고 0x 견적에 `transaction`이 있으면
 *   최대 지불량과 `transaction.value` 중 큰 값이다. 최대 지불량이 없으면 `null`.
 * - 그 밖(`idle`·`loading`·`no-route`·`error`): `null`(잔액 부족을 판정하지 않는다)
 */
export function getExactOutputRequiredAmount({
  quote,
  tokenIn,
  amountInMaximum,
  amountOutRaw,
}: ExactOutputRequiredAmountParams): bigint | null {
  if (quote.status === "wrap") return amountOutRaw;
  if (quote.status !== "success" || amountInMaximum === null) return null;
  const transactionValue =
    tokenIn !== null && isNativeToken(tokenIn) && quote.quote.source === "0x"
      ? (quote.quote.transaction?.value ?? 0n)
      : 0n;
  return transactionValue > amountInMaximum ? transactionValue : amountInMaximum;
}

export type ExactOutputSwapInputStateParams = {
  tokenIn: Token | null;
  tokenOut: Token | null;
  // 지정 받는 금액. 빈 값·`.`이면 `null`.
  amountOutRaw: bigint | null;
  // `getExactOutputRequiredAmount` 결과. `null`이면 잔액 부족을 판정하지 않는다.
  requiredAmountRaw: bigint | null;
  // 보내는 토큰의 정수 잔액. 성공한 잔액이 없으면 `null`이고 잔액 부족을 판정하지 않는다.
  balanceInRaw: bigint | null;
};

/**
 * `exact-out`의 입력 상태(exact-output 스펙 AC-018·019, EC-04·09).
 * `select-token` → `enter-amount`(지정 받는 금액이 비었거나 0) →
 * `insufficient-balance`(비교 금액 > 잔액) → `input-valid` 순이다.
 */
export function getExactOutputSwapInputState({
  tokenIn,
  tokenOut,
  amountOutRaw,
  requiredAmountRaw,
  balanceInRaw,
}: ExactOutputSwapInputStateParams): SwapInputState {
  const incomplete = getIncompleteSwapInputState({ tokenIn, tokenOut, amountInRaw: amountOutRaw });
  if (incomplete !== null) return incomplete;
  if (requiredAmountRaw !== null && balanceInRaw !== null && requiredAmountRaw > balanceInRaw) {
    return "insufficient-balance";
  }
  return "input-valid";
}
