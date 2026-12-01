"use client";

import { type ReactNode, createContext, useContext, useMemo } from "react";

import type { TokenAllowanceStatus } from "@/lib/primary-button-state";

import { useRouteAllowances, useSwapQuote } from "./swap-quote-provider";

// 스펙 §4.2 `useTokenAllowance()`. `allowance`는 `status`가 `success`일 때만 `null`이 아니다.
export type TokenAllowanceState = {
  status: TokenAllowanceStatus;
  allowance: bigint | null;
};

const TokenAllowanceContext = createContext<TokenAllowanceState | null>(null);

/**
 * 선택 경로 대상의 allowance 상태(스펙 §4.2)다. 읽기는 `SwapQuoteProvider`가 두 대상(SwapRouter02, 0x `allowanceTarget`)에
 * 대해 하고(zerox-quote EC-14), 여기서는 선택 경로가 0x이면 0x 대상, 그 밖에는 SwapRouter02 대상의 상태를 고른다.
 * SwapRouter02 대상은 보내는 토큰이 없거나 ETH이거나, 선택 체인의 토큰이 아니거나, 두 토큰이 ETH와 WETH이거나(F7 DoD-20),
 * 연결 상태가 아니면(미연결·복원 중) `idle`이고 읽지 않는다. 0x 대상은 보내는 토큰이 ETH이면 `idle`이다.
 * 현재 키에 성공 값이 있으면 다시 읽는 중이거나 다시 읽기가 실패해도 `success`와 그 값이다.
 * 성공 값이 없으면 읽기 실패는 `error`, 그 밖에는 `loading`이다. 다른 키의 값을 대신 쓰지 않는다.
 */
export function TokenAllowanceProvider({ children }: { children: ReactNode }) {
  const quote = useSwapQuote();
  const allowances = useRouteAllowances();

  const selected =
    quote.status === "success" && quote.quote.source === "0x" ? allowances.zeroEx : allowances.v3;
  const { status, allowance } = selected;

  const value = useMemo<TokenAllowanceState>(() => ({ status, allowance }), [status, allowance]);

  return <TokenAllowanceContext.Provider value={value}>{children}</TokenAllowanceContext.Provider>;
}

// 스펙 §4.2 allowance 상태.
export function useTokenAllowance(): TokenAllowanceState {
  const value = useContext(TokenAllowanceContext);
  if (!value) throw new Error("useTokenAllowance must be used within TokenAllowanceProvider");
  return value;
}
