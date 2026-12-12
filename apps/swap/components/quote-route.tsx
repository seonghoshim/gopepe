"use client";

import type { ReactNode } from "react";

import type { Token } from "@/config/tokens";

import { formatFeeTier } from "@/lib/quote-format";
import { type SwapQuote, isZeroExSwapQuote } from "@/lib/swap-quote";
import { formatTokenAmount } from "@/lib/token-amount";
import { useSwapRoute, useSwapTradeQuote } from "@/providers/swap-quote-provider";

const V3_LABEL = "Uniswap V3";
const ZEROX_LABEL = "0x";

/**
 * 선택 경로가 다른 경로보다 더 받는 양(DoD-14). 승인 경로 우대로 적게 받으면(음수) 그 사실을 알린다(EC-21).
 */
function formatAdvantage(advantageRaw: bigint, tokenOut: Pick<Token, "decimals" | "symbol">) {
  const amount = formatTokenAmount(
    advantageRaw < 0n ? -advantageRaw : advantageRaw,
    tokenOut.decimals,
  );
  if (advantageRaw < 0n) return `승인된 경로로 ${amount} ${tokenOut.symbol} 적게 받음`;
  return `${amount} ${tokenOut.symbol} 더 받음`;
}

/**
 * `exact-out`에서 선택 경로가 다른 경로보다 덜 보내는 양(exact-output AC-015). 승인 경로 우대로 더 보내면(음수) 그 사실을 알린다.
 */
function formatExactOutputAdvantage(
  advantageRaw: bigint,
  tokenIn: Pick<Token, "decimals" | "symbol">,
) {
  const amount = formatTokenAmount(
    advantageRaw < 0n ? -advantageRaw : advantageRaw,
    tokenIn.decimals,
  );
  if (advantageRaw < 0n) return `승인된 경로로 ${amount} ${tokenIn.symbol} 더 보냄`;
  return `${amount} ${tokenIn.symbol} 덜 보냄`;
}

/**
 * 견적 정보의 경로 행(`quote-route`, zerox-quote 스펙 §4.4, route-panel AC-003·004). `QuoteDetails`의 `dl` 안에 놓는다.
 * 요약은 선택 경로(0x / Uniswap V3)와 수수료 티어 또는 경유 토큰, 다른 경로와의 수령량 차이다.
 * `exact-out`이면 차이는 보내는 양 기준(덜 보내는 양, `tokenIn` 단위)이다(exact-output AC-015).
 * 누를 수 없는 요약이며, 경로 상세는 경로 패널(`route-panel`)이 보여 준다.
 * 견적을 기다리는 동안(`quote`·경로 정보가 없으면) 요약 자리에 `skeleton`을 보인다.
 */
export function QuoteRoute({
  quote,
  tokenIn,
  tokenOut,
  skeleton,
}: {
  quote: SwapQuote | null;
  tokenIn: Pick<Token, "decimals" | "symbol">;
  tokenOut: Pick<Token, "decimals" | "symbol">;
  skeleton: ReactNode;
}) {
  const route = useSwapRoute();
  const { tradeType } = useSwapTradeQuote();

  const ready = quote !== null && route !== null;
  const v3Fee = quote !== null && !isZeroExSwapQuote(quote) ? quote.fee : undefined;

  const dataAttributes = ready
    ? {
        "data-source": route.source,
        "data-fee": route.source === "v3" ? v3Fee : undefined,
        "data-via":
          route.source === "0x"
            ? route.viaTokens.map((token) => token.address.toLowerCase()).join(",")
            : undefined,
        "data-advantage-raw":
          route.advantageRaw !== null ? route.advantageRaw.toString() : undefined,
        "data-zerox": route.zeroEx ?? undefined,
      }
    : {};

  const v3Summary = `${V3_LABEL}${v3Fee !== undefined ? ` (${formatFeeTier(v3Fee)})` : ""}`;

  return (
    <div className="flex items-center justify-between gap-4 text-sm">
      <dt className="text-muted-foreground">경로</dt>
      <dd className="min-w-0 text-right">
        <span
          data-testid="quote-route"
          {...dataAttributes}
          className="inline-flex max-w-full flex-col items-end gap-0.5"
        >
          {ready ? (
            <>
              <span>
                {route.source === "0x"
                  ? route.viaTokens.length > 0
                    ? `${ZEROX_LABEL} (${route.viaTokens.map((token) => token.symbol).join(", ")} 경유)`
                    : ZEROX_LABEL
                  : v3Summary}
              </span>
              {route.advantageRaw !== null ? (
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  {tradeType === "exact-out"
                    ? formatExactOutputAdvantage(route.advantageRaw, tokenIn)
                    : formatAdvantage(route.advantageRaw, tokenOut)}
                </span>
              ) : null}
            </>
          ) : (
            skeleton
          )}
        </span>
      </dd>
    </div>
  );
}
