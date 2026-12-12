"use client";

import { ArrowDownIcon, ChevronDownIcon } from "lucide-react";
import { type MouseEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { QuoteSkeleton } from "@/components/quote-details";
import { TokenLogo } from "@/components/token-logo";
import { TokenModal } from "@/components/token-modal";
import { InlineUsd, UsdValue } from "@/components/usd-value";
import type { SupportedChainId } from "@/config/chains";
import { useWalletRestore } from "@/hooks/use-wallet-restore";
import { formatTokenAmount } from "@/lib/token-amount";
import { cn } from "@/lib/utils";
import { useSelectedChain } from "@/providers/selected-chain-provider";
import {
  type SwapSide,
  useSwapForm,
  useSwapFormActions,
  useSwapFormBalances,
} from "@/providers/swap-form-provider";
import { useSwapQuote, useSwapTradeQuote } from "@/providers/swap-quote-provider";
import { useSwapUsdPrices } from "@/providers/swap-usd-price-provider";

const FIELD_LABELS: Record<SwapSide, string> = {
  in: "보내는 토큰",
  out: "받는 토큰",
};

// 잔액을 모를 때(읽는 중·실패) 잔액 자리에 표시하는 기호.
const UNKNOWN_BALANCE = "—";

// 보내는 칸(`in`)과 받는 칸(`out`). 두 칸 모두 입력을 받고, 마지막에 입력한 칸이 지정 칸이다(exact-output AC-001·002).
// 지정하지 않은 칸은 견적으로 채운다(AC-003). `exact-in`이면 받는 칸에 예상 수령량, `exact-out`이면 보내는 칸에 예상 보낼 양이다.
export function TokenField({ side }: { side: SwapSide }) {
  const { selectedChainId } = useSelectedChain();
  const wallet = useWalletRestore();
  const {
    tokenIn,
    tokenOut,
    amountIn,
    amountInRaw,
    tradeType,
    amountOut,
    amountOutRaw: specifiedAmountOutRaw,
  } = useSwapForm();
  const { setAmountInput, setAmountOutInput, setMaxAmount } = useSwapFormActions();
  const tradeQuote = useSwapTradeQuote();
  const balances = useSwapFormBalances();
  const quoteState = useSwapQuote();
  const quoteStatus = quoteState.status;
  const usdPrices = useSwapUsdPrices();
  const usdPrice = usdPrices[side];

  // 모달을 연 체인을 기억한다. 선택 체인이 바뀌면 닫힌 것으로 보고 상태도 비운다(EC-2).
  const [modalChainId, setModalChainId] = useState<SupportedChainId | null>(null);
  if (modalChainId !== null && modalChainId !== selectedChainId) setModalChainId(null);
  const modalOpen = modalChainId === selectedChainId;

  const token = side === "in" ? tokenIn : tokenOut;
  const balanceRaw = side === "in" ? balances.in : balances.out;
  const connected = wallet.status === "connected";
  const inputId = useId();

  // 지정한 칸이면 참이다(AC-002). 보내는 칸은 `exact-in`, 받는 칸은 `exact-out`일 때 지정 칸이다.
  const specified = side === "in" ? tradeType === "exact-in" : tradeType === "exact-out";
  const isExactOut = tradeType === "exact-out";

  // `exact-in` 받는 칸 수령량. 견적 `success`이면 예상 수령량, `wrap`이면 `amountOut`(= `amountInRaw`, F7 DoD-15)이고,
  // 그 밖(`idle`·`loading`·`no-route`·`error`)에는 없어서 빈 값이다.
  const quotedAmountOut =
    quoteState.status === "success"
      ? quoteState.quote.amountOut
      : quoteState.status === "wrap"
        ? quoteState.amountOut
        : null;
  // 받는 칸 `data-amount-out-raw`. `exact-in`이면 위 수령량, `exact-out`이면 지정 받는 금액이다(§4.4).
  const amountOutRaw =
    side === "out" && tokenOut !== null
      ? isExactOut
        ? specifiedAmountOutRaw
        : quotedAmountOut
      : null;
  // `exact-out` 보내는 칸의 예상 보낼 양. `success`이면 선택 경로 `amountIn`, `wrap`이면 지정 받는 금액, 그 밖이면 없다(AC-003·026).
  const estimatedAmountInRaw =
    side === "in" && isExactOut && tokenIn !== null ? tradeQuote.amountInRaw : null;
  // 3행 USD 행의 금액. 보내는 칸은 `exact-in`이면 `amountInRaw`, `exact-out`이면 예상 보낼 양이고,
  // 받는 칸은 위 `amountOutRaw`다(F9 DoD-16, DoD-17, DoD-18, exact-output AC-017).
  const usdAmountRaw =
    side === "in"
      ? isExactOut
        ? estimatedAmountInRaw
        : tokenIn !== null
          ? amountInRaw
          : null
      : amountOutRaw;

  // AC-031: 금액 칸 포커스 여부. 토큰이 없어 칸이 비활성이 되면 포커스가 없는 것으로 본다.
  const [focused, setFocused] = useState(false);
  if (focused && token === null) setFocused(false);

  // 금액 칸 값과 견적 대기 표시. 지정한 칸은 사용자 입력 그대로, 지정하지 않은 칸은 견적 값을 표기한다.
  // 지정하지 않은 칸이 포커스 중이면 천 단위 쉼표만 뺀다(AC-031). 소수 자릿수와 그 밖의 표기는 그대로다.
  const quotedRaw = side === "in" ? estimatedAmountInRaw : amountOutRaw;
  const quotedText =
    quotedRaw !== null && token !== null ? formatTokenAmount(quotedRaw, token.decimals) : "";
  const inputValue = specified
    ? side === "in"
      ? amountIn
      : amountOut
    : focused
      ? quotedText.replaceAll(",", "")
      : quotedText;
  const showSkeleton = !specified && quoteStatus === "loading";

  // AC-031: 지정하지 않은 칸에 포커스가 들어오면 포커스 중 표기로 값이 바뀐 렌더 직후에 전체를 한 번 선택한다.
  // 포커스 렌더는 `onFocus`에서 동기로 반영하므로 포커스 이벤트가 끝날 때 값과 선택이 이미 바뀌어 있다.
  const inputRef = useRef<HTMLInputElement>(null);
  const selectPendingRef = useRef(false);
  useLayoutEffect(() => {
    if (!selectPendingRef.current) return;
    selectPendingRef.current = false;
    const input = inputRef.current;
    if (!specified && input !== null && document.activeElement === input) input.select();
  }, [focused, inputValue, specified]);

  // AC-031: 마우스로 지정하지 않은 칸에 포커스하면 포커스 직후 첫 `mouseup`이 전체 선택을 caret으로 바꾸지 않게 한 번만 막는다.
  const skipNextMouseUpRef = useRef(false);
  const handleMouseDown = (event: MouseEvent<HTMLInputElement>) => {
    skipNextMouseUpRef.current = !specified && document.activeElement !== event.currentTarget;
  };
  const handleMouseUp = (event: MouseEvent<HTMLInputElement>) => {
    if (!skipNextMouseUpRef.current) return;
    skipNextMouseUpRef.current = false;
    event.preventDefault();
  };

  return (
    <div
      data-testid="token-field"
      data-side={side}
      data-specified={String(specified)}
      className="flex flex-col gap-3 rounded-md border border-border bg-muted p-4"
    >
      <div className="flex min-h-6 items-center justify-between gap-2 text-sm">
        <label htmlFor={inputId} className="text-muted-foreground">
          {FIELD_LABELS[side]}
        </label>
        {connected && token !== null && (
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">
              잔액{" "}
              <span
                data-testid="balance"
                data-balance-raw={balanceRaw === null ? undefined : balanceRaw.toString()}
                className="font-mono text-foreground tabular-nums"
              >
                {balanceRaw === null
                  ? UNKNOWN_BALANCE
                  : formatTokenAmount(balanceRaw, token.decimals)}
              </span>
              {/* 카드 잔액 USD는 `balance` 요소 바깥에 둔다(F9 DoD-19, EC-6, EC-7, EC-8). */}
              <InlineUsd testId="balance-usd" amountRaw={balanceRaw} price={usdPrice} />
            </span>
            {side === "in" && (
              <button
                type="button"
                data-testid="max-button"
                disabled={balanceRaw === null}
                onClick={() => setMaxAmount()}
                className="rounded-sm bg-secondary px-2 py-0.5 text-xs font-semibold text-primary transition-colors outline-none hover:bg-border focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:text-muted-foreground"
              >
                최대
              </button>
            )}
          </div>
        )}
      </div>

      <div className="flex items-center gap-3">
        <div className="relative flex min-w-0 flex-1 items-center">
          <input
            ref={inputRef}
            id={inputId}
            data-testid="amount-input"
            data-amount-in-raw={
              estimatedAmountInRaw === null ? undefined : estimatedAmountInRaw.toString()
            }
            data-amount-out-raw={amountOutRaw === null ? undefined : amountOutRaw.toString()}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder={showSkeleton ? "" : "0"}
            value={inputValue}
            disabled={token === null}
            onChange={(event) =>
              side === "in"
                ? setAmountInput(event.target.value)
                : setAmountOutInput(event.target.value)
            }
            onFocus={() => {
              selectPendingRef.current = !specified;
              flushSync(() => setFocused(true));
            }}
            onMouseDown={handleMouseDown}
            onMouseUp={handleMouseUp}
            onBlur={() => {
              skipNextMouseUpRef.current = false;
              selectPendingRef.current = false;
              setFocused(false);
            }}
            className={cn(
              "w-full min-w-0 bg-transparent font-mono text-[28px] tabular-nums outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed",
              !specified && "text-primary",
            )}
          />
          {showSkeleton && (
            <QuoteSkeleton className="pointer-events-none absolute inset-y-0 left-0 my-auto h-8 w-36" />
          )}
        </div>

        <button
          type="button"
          data-testid="token-button"
          data-token-address={token?.address ?? ""}
          aria-haspopup="dialog"
          onClick={() => setModalChainId(selectedChainId)}
          className={cn(
            "flex h-11 shrink-0 items-center gap-2 rounded-full border px-2 font-semibold transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
            token
              ? "border-border bg-secondary hover:bg-border"
              : "border-transparent bg-primary pl-4 text-primary-foreground hover:bg-primary/80",
          )}
        >
          {token ? (
            <>
              <TokenLogo token={token} />
              <span>{token.symbol}</span>
            </>
          ) : (
            <span>토큰 선택</span>
          )}
          <ChevronDownIcon aria-hidden className="size-4 shrink-0" />
        </button>
      </div>

      <UsdValue side={side} amountRaw={usdAmountRaw} price={usdPrice} />

      <TokenModal
        side={side}
        open={modalOpen}
        onOpenChange={(open) => setModalChainId(open ? selectedChainId : null)}
      />
    </div>
  );
}

// 두 칸의 토큰을 미선택을 포함해 맞바꾼다. 금액은 비워진다.
export function FlipButton() {
  const { flipTokens } = useSwapFormActions();
  return (
    <div className="relative z-10 -my-5 flex justify-center">
      <button
        type="button"
        data-testid="flip-button"
        aria-label="보내는 토큰과 받는 토큰 바꾸기"
        onClick={flipTokens}
        className="flex size-9 items-center justify-center rounded-sm border-4 border-card bg-secondary text-primary transition-colors outline-none hover:bg-border focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <ArrowDownIcon aria-hidden className="size-4" />
      </button>
    </div>
  );
}
