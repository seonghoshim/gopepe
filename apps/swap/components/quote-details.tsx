"use client";

import type { ReactNode } from "react";

import { QuoteRoute } from "@/components/quote-route";
import { InlineUsd } from "@/components/usd-value";
import { useAmountInMaximum } from "@/hooks/use-amount-in-maximum";
import { useAmountOutMinimum } from "@/hooks/use-amount-out-minimum";
import {
  type PriceImpactSeverity,
  formatPriceImpact,
  formatQuoteRate,
  getPriceImpactSeverity,
} from "@/lib/quote-format";
import { type SlippageBps, formatSlippageBps } from "@/lib/slippage";
import { formatTokenAmount } from "@/lib/token-amount";
import { cn } from "@/lib/utils";
import { useSlippage } from "@/providers/slippage-provider";
import { useSwapForm } from "@/providers/swap-form-provider";
import { useSwapQuote, useSwapTradeQuote } from "@/providers/swap-quote-provider";
import { useSwapUsdPrices } from "@/providers/swap-usd-price-provider";

// 가격 영향 표시 등급. 0x 경로에서 단가가 없거나 보내는 USD가 0이면 `unknown`이다(zerox-quote EC-16·27).
type PriceImpactDisplaySeverity = PriceImpactSeverity | "unknown";

// 가격 영향 등급별 색(스펙 §1.1). `text-primary`는 `--accent`다. `unknown`은 경고색을 쓰지 않는다.
const PRICE_IMPACT_SEVERITY_CLASS: Record<PriceImpactDisplaySeverity, string> = {
  normal: "text-primary",
  warning: "text-warning-foreground",
  error: "text-destructive",
  unknown: "text-muted-foreground",
};

const PRICE_IMPACT_UNKNOWN_TEXT = "알 수 없음";

// 견적을 기다리는 동안 값 자리에 표시하는 스켈레톤. 동작 줄이기 환경에서는 깜박이지 않는다.
export function QuoteSkeleton({ className }: { className?: string }) {
  return (
    <span
      data-testid="quote-skeleton"
      aria-hidden
      className={cn(
        "inline-block h-4 w-20 rounded-sm bg-secondary motion-safe:animate-pulse",
        className,
      )}
    />
  );
}

function QuoteRow({
  label,
  children,
  ...dataAttributes
}: {
  label: string;
  children: ReactNode;
  "data-testid": string;
  "data-amount-out-raw"?: string;
  "data-amount-out-minimum-raw"?: string;
  "data-amount-in-maximum-raw"?: string;
  "data-severity"?: PriceImpactDisplaySeverity;
  "data-slippage-bps"?: SlippageBps;
}) {
  return (
    <div {...dataAttributes} className="flex items-center justify-between gap-4 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-mono tabular-nums">{children}</dd>
    </div>
  );
}

/**
 * 받는 칸 아래의 환율 행과 `견적 정보`(예상 수령량, 최소 수령량 또는 최대 지불량, 가격 영향, 경로, 슬리피지 허용치).
 * `exact-out`이면 최소 수령량 행 대신 최대 지불량 행을 두고, 예상 수령량은 지정 받는 금액, 환율은 지정 받는 금액과
 * 예상 보낼 양으로 계산한다(exact-output AC-013·014).
 * `loading`이면 견적 값 자리에 스켈레톤, `success`이면 견적 값을 표시하고, 그 밖의 상태(`idle`, `no-route`, `error`)에서는 렌더링하지 않는다.
 * 최소 수령량은 `useAmountOutMinimum()`만 읽고, 슬리피지 허용치는 견적과 무관해 `loading`에서도 스켈레톤 없이 현재 값을 표시한다.
 */
export function QuoteDetails() {
  const { tokenIn, tokenOut, amountInRaw } = useSwapForm();
  const { status, quote } = useSwapQuote();
  const tradeQuote = useSwapTradeQuote();
  const amountOutMinimum = useAmountOutMinimum();
  const amountInMaximum = useAmountInMaximum();
  const { slippageBps } = useSlippage();
  // 예상·최소 수령량 USD는 받는 칸 토큰 단가로 계산한다(F9 DoD-21, DoD-22).
  // 최대 지불량 USD는 보내는 칸 토큰 단가로 계산한다(exact-output AC-013).
  const { in: tokenInUsdPrice, out: tokenOutUsdPrice } = useSwapUsdPrices();

  if (status !== "loading" && status !== "success") return null;
  if (tokenIn === null || tokenOut === null) return null;

  const isExactOut = tradeQuote.tradeType === "exact-out";
  // 환율 입력. `exact-in`이면 보내는 금액과 예상 수령량, `exact-out`이면 예상 보낼 양과 지정 받는 금액이다(AC-014).
  const rateAmounts =
    quote === null
      ? null
      : isExactOut
        ? tradeQuote.amountInRaw !== null &&
          tradeQuote.amountInRaw > 0n &&
          tradeQuote.amountOutRaw !== null
          ? { amountIn: tradeQuote.amountInRaw, amountOut: tradeQuote.amountOutRaw }
          : null
        : amountInRaw !== null
          ? { amountIn: amountInRaw, amountOut: quote.amountOut }
          : null;
  // 예상 수령량 행 raw. `exact-out`이면 지정 받는 금액이다(AC-014).
  const expectedAmountOut =
    quote === null ? null : isExactOut ? tradeQuote.amountOutRaw : quote.amountOut;
  const priceImpactBps = quote ? quote.priceImpactBps : undefined;
  const severity: PriceImpactDisplaySeverity | undefined =
    priceImpactBps === undefined
      ? undefined
      : priceImpactBps === null
        ? "unknown"
        : getPriceImpactSeverity(priceImpactBps);

  return (
    <div className="flex flex-col gap-4">
      <p data-testid="quote-rate" className="font-mono text-xs text-muted-foreground tabular-nums">
        {rateAmounts !== null ? (
          formatQuoteRate({
            tokenIn,
            tokenOut,
            amountIn: rateAmounts.amountIn,
            amountOut: rateAmounts.amountOut,
          })
        ) : (
          <QuoteSkeleton className="h-3.5 w-40" />
        )}
      </p>

      <section
        data-testid="quote-details"
        aria-labelledby="quote-details-title"
        className="flex flex-col gap-3 border-t border-border pt-4"
      >
        <h2 id="quote-details-title" className="text-sm font-semibold">
          견적 정보
        </h2>
        <dl className="flex flex-col gap-2.5">
          <QuoteRow
            label="예상 수령량"
            data-testid="quote-amount-out"
            data-amount-out-raw={
              expectedAmountOut !== null ? expectedAmountOut.toString() : undefined
            }
          >
            {expectedAmountOut !== null ? (
              <>
                {`${formatTokenAmount(expectedAmountOut, tokenOut.decimals)} ${tokenOut.symbol}`}
                <InlineUsd
                  testId="quote-amount-out-usd"
                  amountRaw={expectedAmountOut}
                  price={tokenOutUsdPrice}
                />
              </>
            ) : (
              <QuoteSkeleton className="w-28" />
            )}
          </QuoteRow>
          {isExactOut ? (
            <QuoteRow
              label="최대 지불량"
              data-testid="quote-amount-in-maximum"
              data-amount-in-maximum-raw={
                amountInMaximum !== null ? amountInMaximum.toString() : undefined
              }
            >
              {amountInMaximum !== null ? (
                <>
                  {`${formatTokenAmount(amountInMaximum, tokenIn.decimals)} ${tokenIn.symbol}`}
                  <InlineUsd
                    testId="quote-amount-in-maximum-usd"
                    amountRaw={amountInMaximum}
                    price={tokenInUsdPrice}
                  />
                </>
              ) : (
                <QuoteSkeleton className="w-28" />
              )}
            </QuoteRow>
          ) : (
            <QuoteRow
              label="최소 수령량"
              data-testid="quote-amount-out-minimum"
              data-amount-out-minimum-raw={
                amountOutMinimum !== null ? amountOutMinimum.toString() : undefined
              }
            >
              {amountOutMinimum !== null ? (
                <>
                  {`${formatTokenAmount(amountOutMinimum, tokenOut.decimals)} ${tokenOut.symbol}`}
                  <InlineUsd
                    testId="quote-amount-out-minimum-usd"
                    amountRaw={amountOutMinimum}
                    price={tokenOutUsdPrice}
                  />
                </>
              ) : (
                <QuoteSkeleton className="w-28" />
              )}
            </QuoteRow>
          )}
          <QuoteRow label="가격 영향" data-testid="quote-price-impact" data-severity={severity}>
            {severity !== undefined && priceImpactBps !== undefined ? (
              <span className={PRICE_IMPACT_SEVERITY_CLASS[severity]}>
                {priceImpactBps === null
                  ? PRICE_IMPACT_UNKNOWN_TEXT
                  : formatPriceImpact(priceImpactBps)}
              </span>
            ) : (
              <QuoteSkeleton className="w-14" />
            )}
          </QuoteRow>
          <QuoteRoute
            quote={quote}
            tokenIn={tokenIn}
            tokenOut={tokenOut}
            skeleton={<QuoteSkeleton className="w-24" />}
          />
          <QuoteRow
            label="슬리피지 허용치"
            data-testid="quote-slippage"
            data-slippage-bps={slippageBps}
          >
            {formatSlippageBps(slippageBps)}
          </QuoteRow>
        </dl>
      </section>
    </div>
  );
}
