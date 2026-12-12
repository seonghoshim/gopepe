"use client";

import { type ReactNode, createContext, useCallback, useContext, useMemo, useState } from "react";

import type { SupportedChainId } from "@/config/chains";

import { TOKENS_BY_CHAIN, type Token } from "@/config/tokens";
import { useTokenBalance } from "@/hooks/use-token-balance";
import type { TradeType } from "@/lib/swap-quote";
import {
  formatMaxAmount,
  isNativeToken,
  parseAmountRaw,
  sanitizeAmountInput,
  truncateAmountDecimals,
} from "@/lib/token-amount";

import { useSelectedChain } from "./selected-chain-provider";

// §4.3 입력 상태 계약. F3 견적이 이 값을 읽는다.
export type SwapFormValue = {
  chainId: SupportedChainId;
  tokenIn: Token | null;
  tokenOut: Token | null;
  amountIn: string;
  amountInRaw: bigint | null;
  // 지정 방향(exact-output 스펙 AC-002). 처음 열면 `exact-in`이다.
  tradeType: TradeType;
  // 받는 칸 지정 금액 문자열. `exact-in`이면 빈 값이다.
  amountOut: string;
  // `amountOut`을 받는 토큰 decimals로 바꾼 정수. 빈 값·`.`·받는 토큰 없음이면 null.
  amountOutRaw: bigint | null;
};

export type SwapSide = "in" | "out";

// 계약 밖의 상태 변경 함수. 화면이 쓴다.
export type SwapFormActions = {
  // 모달에서 토큰을 고른다. 반대쪽 칸의 토큰이면 두 칸을 맞바꾸고 금액을 비운다.
  // 보내는 토큰을 다른 토큰으로 바꾸면 금액을 유지하고 새 decimals를 넘는 소수 자릿수를 잘라낸다.
  // 받는 토큰을 다른 토큰으로 바꾸면 같은 규칙을 받는 칸 지정 금액에 적용한다(exact-output 스펙 AC-005).
  // 맞바꿈 뒤에는 지정 방향이 `exact-in`이다(AC-004).
  selectToken: (side: SwapSide, token: Token) => void;
  // 두 칸의 토큰을 미선택을 포함해 그대로 맞바꾸고 금액을 비운다. 지정 방향은 `exact-in`이 된다.
  flipTokens: () => void;
  // 금액 입력. 형식에 맞으면 쉼표를 소수점으로 바꿔 반영하고, 아니면 이전 값을 유지한다.
  // 보내는 토큰이 없으면 반영하지 않는다. 반영했으면 true를 돌려준다.
  // 반영하면 지정 방향이 `exact-in`이 되고 받는 칸 지정 금액을 비운다.
  setAmountInput: (input: string) => boolean;
  // 받는 칸 금액 입력(exact-output 스펙 AC-001·002·031). 규칙은 `setAmountInput`과 같고 받는 토큰 decimals를 쓴다.
  // 받는 토큰이 없거나 형식에 맞지 않으면 반영하지 않고 false를 돌려준다.
  // 반영하면 지정 방향이 `exact-out`이 되고 보내는 칸 금액을 비운다.
  setAmountOutInput: (input: string) => boolean;
  // `최대`. 보내는 칸 카드 잔액을 모르면 아무것도 하지 않는다. 반영했으면 true를 돌려준다.
  // 반영하면 지정 방향이 `exact-in`이 된다(exact-output 스펙 AC-006).
  setMaxAmount: () => boolean;
};

// 카드 두 칸의 잔액(정수). 연결 상태가 아니거나, 토큰이 없거나, 같은 계정·체인·토큰으로 성공한 읽기가 없으면 null.
export type SwapFormBalances = {
  in: bigint | null;
  out: bigint | null;
};

// 앱 전용 상태 변경 함수. 사용자 변경 횟수를 올리지 않는다.
export type SwapFormAppActions = {
  // 스왑 성공 뒤 앱이 두 칸 금액을 비우고 지정 방향을 `exact-in`으로 되돌린다(exact-output 스펙 AC-007).
  clearAmountInput: () => void;
};

type SwapFormState = {
  chainId: SupportedChainId;
  tokenIn: Token | null;
  tokenOut: Token | null;
  amountIn: string;
  // 불변식: `exact-in`이면 `amountOut === ""`, `exact-out`이면 `amountIn === ""`.
  tradeType: TradeType;
  amountOut: string;
  // 금액·토큰 값을 실제로 바꾼 사용자 동작의 횟수. 선택 체인을 바꿔 기본값으로 돌아가도 유지한다.
  userChangeCount: number;
};

function nativeTokenOf(chainId: SupportedChainId): Token {
  const token = TOKENS_BY_CHAIN[chainId].find((candidate) => isNativeToken(candidate));
  if (!token) throw new Error(`체인 ${chainId}의 토큰 목록에 ETH가 없습니다.`);
  return token;
}

// DoD-1: 보내는 토큰은 선택 체인의 ETH, 받는 토큰은 미선택, 금액은 빈 값.
function defaultState(chainId: SupportedChainId, userChangeCount = 0): SwapFormState {
  return {
    chainId,
    tokenIn: nativeTokenOf(chainId),
    tokenOut: null,
    amountIn: "",
    tradeType: "exact-in",
    amountOut: "",
    userChangeCount,
  };
}

function sameToken(a: Token | null, b: Token | null): boolean {
  return (
    a !== null &&
    b !== null &&
    a.chainId === b.chainId &&
    a.address.toLowerCase() === b.address.toLowerCase()
  );
}

// 금액·토큰 값이 같은지. 미선택끼리도 같다.
function sameFormValues(a: SwapFormState, b: SwapFormState): boolean {
  const sameSlot = (x: Token | null, y: Token | null) =>
    x === null ? y === null : sameToken(x, y);
  return (
    sameSlot(a.tokenIn, b.tokenIn) &&
    sameSlot(a.tokenOut, b.tokenOut) &&
    a.amountIn === b.amountIn &&
    a.tradeType === b.tradeType &&
    a.amountOut === b.amountOut
  );
}

const SwapFormContext = createContext<SwapFormValue | null>(null);
const SwapFormActionsContext = createContext<SwapFormActions | null>(null);
const SwapFormBalancesContext = createContext<SwapFormBalances | null>(null);
const SwapFormUserChangeCountContext = createContext<number | null>(null);
const SwapFormAppActionsContext = createContext<SwapFormAppActions | null>(null);

// 선택 체인을 바꾸면 입력 상태를 DoD-1 기본값으로 되돌린다(EC-1).
// 상태에 체인을 함께 저장하고 선택 체인과 다르면 기본값으로 바꾼다. Provider를 다시 마운트하지 않는다.
// 계정 변경·연결 해제는 입력 상태를 바꾸지 않는다(EC-6·EC-7).
export function SwapFormProvider({ children }: { children: ReactNode }) {
  const { selectedChainId } = useSelectedChain();
  const [storedState, setStoredState] = useState<SwapFormState>(() =>
    defaultState(selectedChainId),
  );

  let state = storedState;
  if (storedState.chainId !== selectedChainId) {
    state = defaultState(selectedChainId, storedState.userChangeCount);
    setStoredState(state);
  }

  const { chainId, tokenIn, tokenOut, amountIn, tradeType, amountOut, userChangeCount } = state;

  const balanceIn = useTokenBalance(tokenIn);
  const balanceOut = useTokenBalance(tokenOut);

  // 갱신 시점의 상태가 다른 체인 기준이면 기본값에서 시작한다.
  // 사용자 동작만 이 함수를 쓰며, 금액·토큰 값이 실제로 바뀌면 사용자 변경 횟수를 올린다.
  const update = useCallback(
    (next: (current: SwapFormState) => SwapFormState) => {
      setStoredState((previous) => {
        const base =
          previous.chainId === selectedChainId
            ? previous
            : defaultState(selectedChainId, previous.userChangeCount);
        const updated = next(base);
        if (sameFormValues(base, updated)) return updated;
        return { ...updated, userChangeCount: base.userChangeCount + 1 };
      });
    },
    [selectedChainId],
  );

  // 앱 전용 금액 비우기. 사용자 변경 횟수를 올리지 않는다.
  const clearAmountInput = useCallback(() => {
    setStoredState((previous) => {
      const base =
        previous.chainId === selectedChainId
          ? previous
          : defaultState(selectedChainId, previous.userChangeCount);
      if (base.amountIn === "" && base.amountOut === "" && base.tradeType === "exact-in") {
        return base;
      }
      return { ...base, amountIn: "", amountOut: "", tradeType: "exact-in" };
    });
  }, [selectedChainId]);

  const selectToken = useCallback(
    (side: SwapSide, token: Token) => {
      update((current) => {
        const own = side === "in" ? current.tokenIn : current.tokenOut;
        const opposite = side === "in" ? current.tokenOut : current.tokenIn;

        if (sameToken(opposite, token)) {
          return {
            ...current,
            tokenIn: current.tokenOut,
            tokenOut: current.tokenIn,
            amountIn: "",
            amountOut: "",
            tradeType: "exact-in",
          };
        }
        if (sameToken(own, token)) return current;
        if (side === "out") {
          return {
            ...current,
            tokenOut: token,
            amountOut: truncateAmountDecimals(current.amountOut, token.decimals),
          };
        }
        return {
          ...current,
          tokenIn: token,
          amountIn: truncateAmountDecimals(current.amountIn, token.decimals),
        };
      });
    },
    [update],
  );

  const flipTokens = useCallback(() => {
    update((current) => ({
      ...current,
      tokenIn: current.tokenOut,
      tokenOut: current.tokenIn,
      amountIn: "",
      amountOut: "",
      tradeType: "exact-in",
    }));
  }, [update]);

  const setAmountInput = useCallback(
    (input: string) => {
      if (!tokenIn) return false;
      const sanitized = sanitizeAmountInput(input, tokenIn.decimals);
      if (sanitized === null) return false;
      update((current) =>
        sameToken(current.tokenIn, tokenIn)
          ? { ...current, amountIn: sanitized, amountOut: "", tradeType: "exact-in" }
          : current,
      );
      return true;
    },
    [tokenIn, update],
  );

  const setAmountOutInput = useCallback(
    (input: string) => {
      if (!tokenOut) return false;
      const sanitized = sanitizeAmountInput(input, tokenOut.decimals);
      if (sanitized === null) return false;
      update((current) =>
        sameToken(current.tokenOut, tokenOut)
          ? { ...current, amountOut: sanitized, amountIn: "", tradeType: "exact-out" }
          : current,
      );
      return true;
    },
    [tokenOut, update],
  );

  const setMaxAmount = useCallback(() => {
    if (!tokenIn || balanceIn === null) return false;
    const amount = formatMaxAmount(balanceIn, tokenIn, chainId);
    update((current) =>
      sameToken(current.tokenIn, tokenIn)
        ? { ...current, amountIn: amount, amountOut: "", tradeType: "exact-in" }
        : current,
    );
    return true;
  }, [tokenIn, balanceIn, chainId, update]);

  const value = useMemo<SwapFormValue>(
    () => ({
      chainId,
      tokenIn,
      tokenOut,
      amountIn,
      amountInRaw: tokenIn ? parseAmountRaw(amountIn, tokenIn.decimals) : null,
      tradeType,
      amountOut,
      amountOutRaw: tokenOut ? parseAmountRaw(amountOut, tokenOut.decimals) : null,
    }),
    [chainId, tokenIn, tokenOut, amountIn, tradeType, amountOut],
  );

  const actions = useMemo<SwapFormActions>(
    () => ({ selectToken, flipTokens, setAmountInput, setAmountOutInput, setMaxAmount }),
    [selectToken, flipTokens, setAmountInput, setAmountOutInput, setMaxAmount],
  );

  const balances = useMemo<SwapFormBalances>(
    () => ({ in: balanceIn, out: balanceOut }),
    [balanceIn, balanceOut],
  );

  const appActions = useMemo<SwapFormAppActions>(() => ({ clearAmountInput }), [clearAmountInput]);

  return (
    <SwapFormContext.Provider value={value}>
      <SwapFormActionsContext.Provider value={actions}>
        <SwapFormBalancesContext.Provider value={balances}>
          <SwapFormUserChangeCountContext.Provider value={userChangeCount}>
            <SwapFormAppActionsContext.Provider value={appActions}>
              {children}
            </SwapFormAppActionsContext.Provider>
          </SwapFormUserChangeCountContext.Provider>
        </SwapFormBalancesContext.Provider>
      </SwapFormActionsContext.Provider>
    </SwapFormContext.Provider>
  );
}

// §4.3 입력 상태. 상태를 바꾸는 함수는 담지 않는다.
export function useSwapForm(): SwapFormValue {
  const value = useContext(SwapFormContext);
  if (!value) throw new Error("useSwapForm must be used within SwapFormProvider");
  return value;
}

export function useSwapFormActions(): SwapFormActions {
  const value = useContext(SwapFormActionsContext);
  if (!value) throw new Error("useSwapFormActions must be used within SwapFormProvider");
  return value;
}

// 카드 두 칸의 잔액. 주 버튼의 잔액 부족 판정(`getSwapInputState`의 `balanceInRaw`)은 `in` 값을 쓴다.
export function useSwapFormBalances(): SwapFormBalances {
  const value = useContext(SwapFormBalancesContext);
  if (!value) throw new Error("useSwapFormBalances must be used within SwapFormProvider");
  return value;
}

// 금액·토큰·지정 방향 값을 실제로 바꾼 사용자 동작
// (`selectToken`·`flipTokens`·`setAmountInput`·`setAmountOutInput`·`setMaxAmount`)의 횟수.
// 형식 검사에 걸린 입력, 같은 토큰 재선택, 같은 값의 `최대`, 앱 전용 동작으로는 오르지 않는다.
// 실행 provider가 결과를 지우는 신호로 쓴다.
export function useSwapFormUserChangeCount(): number {
  const value = useContext(SwapFormUserChangeCountContext);
  if (value === null) {
    throw new Error("useSwapFormUserChangeCount must be used within SwapFormProvider");
  }
  return value;
}

// 앱 전용 상태 변경 함수. 화면의 사용자 동작에는 쓰지 않는다.
export function useSwapFormAppActions(): SwapFormAppActions {
  const value = useContext(SwapFormAppActionsContext);
  if (!value) throw new Error("useSwapFormAppActions must be used within SwapFormProvider");
  return value;
}
