"use client";

import { ChevronDownIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import type { Address } from "viem";

import type { Token } from "@/config/tokens";
import type { ZeroExAvailability } from "@/lib/swap-route";

import { formatFeeTier } from "@/lib/quote-format";
import { type SwapQuote, type ZeroExSwapQuote, isZeroExSwapQuote } from "@/lib/swap-quote";
import { formatTokenAmount } from "@/lib/token-amount";
import { cn } from "@/lib/utils";
import { useSwapRoute } from "@/providers/swap-quote-provider";

const V3_LABEL = "Uniswap V3";
const ZEROX_LABEL = "0x";
const ZEROX_NO_QUOTE_TEXT = "0x 견적 없음";

// 0x를 쓸 수 없는 상태(EC-13). `ok`이거나 복원 중(`null`, EC-28)이면 표시하지 않는다.
function isZeroExUnusable(zeroEx: ZeroExAvailability | null): boolean {
  return zeroEx !== null && zeroEx !== "ok";
}

function formatProportionBps(proportionBps: string): string {
  const bps = Number(proportionBps);
  if (!Number.isFinite(bps)) return proportionBps;
  return `${(bps / 100).toFixed(2).replace(/\.?0+$/, "")}%`;
}

function shortenAddress(address: Address): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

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

function ZeroExFills({ quote }: { quote: ZeroExSwapQuote }) {
  const symbolByAddress = new Map(
    quote.tokens.map((token) => [token.address.toLowerCase(), token.symbol]),
  );
  const symbolOf = (address: Address) =>
    symbolByAddress.get(address.toLowerCase()) ?? shortenAddress(address);

  return (
    <ul className="flex flex-col gap-1.5">
      {quote.fills.map((fill, index) => (
        <li
          key={`${fill.from}-${fill.to}-${fill.source}-${index}`}
          data-testid="quote-route-fill"
          data-from={fill.from.toLowerCase()}
          data-to={fill.to.toLowerCase()}
          data-source={fill.source}
          data-proportion-bps={fill.proportionBps}
          className="flex items-center justify-between gap-4"
        >
          <span>
            {`${symbolOf(fill.from)} → ${symbolOf(fill.to)} (${fill.source} `}
            <span className="font-mono tabular-nums">
              {formatProportionBps(fill.proportionBps)}
            </span>
            {")"}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * 견적 정보의 경로 행(`quote-route`, zerox-quote 스펙 §4.4). `QuoteDetails`의 `dl` 안에 놓는다.
 * 요약은 선택 경로(0x / Uniswap V3)와 수수료 티어 또는 경유 토큰, 다른 경로와의 수령량 차이다.
 * 누르면 그 자리에 `quote-route-details`가 펼쳐져 0x fill(`quote-route-fill`)이나 `0x 견적 없음`을 보인다.
 * 견적을 기다리는 동안(`quote`·경로 정보가 없으면) 요약 자리에 `skeleton`을 보이고 펼칠 수 없다.
 */
export function QuoteRoute({
  quote,
  tokenOut,
  skeleton,
}: {
  quote: SwapQuote | null;
  tokenOut: Pick<Token, "decimals" | "symbol">;
  skeleton: ReactNode;
}) {
  const route = useSwapRoute();
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();

  const ready = quote !== null && route !== null;
  const zeroExQuote = quote !== null && isZeroExSwapQuote(quote) ? quote : null;
  const v3Fee = quote !== null && !isZeroExSwapQuote(quote) ? quote.fee : undefined;
  const open = ready && expanded;
  const zeroExUnusable = route !== null && isZeroExUnusable(route.zeroEx);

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
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm">
      <dt className="text-muted-foreground">경로</dt>
      <dd className="min-w-0 text-right">
        <button
          type="button"
          data-testid="quote-route"
          {...dataAttributes}
          aria-expanded={open}
          aria-controls={open ? detailsId : undefined}
          disabled={!ready}
          onClick={() => setExpanded((value) => !value)}
          className="inline-flex max-w-full items-center gap-1.5 rounded-sm text-right outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
        >
          {ready ? (
            <span className="flex flex-col items-end gap-0.5">
              <span>
                {route.source === "0x"
                  ? route.viaTokens.length > 0
                    ? `${ZEROX_LABEL} (${route.viaTokens.map((token) => token.symbol).join(", ")} 경유)`
                    : ZEROX_LABEL
                  : v3Summary}
              </span>
              {route.advantageRaw !== null ? (
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  {formatAdvantage(route.advantageRaw, tokenOut)}
                </span>
              ) : null}
            </span>
          ) : (
            skeleton
          )}
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-4 shrink-0 text-muted-foreground motion-safe:transition-transform",
              open && "rotate-180",
            )}
          />
        </button>
      </dd>
      {open ? (
        <dd
          id={detailsId}
          data-testid="quote-route-details"
          className="flex basis-full flex-col gap-2 rounded-md border border-input bg-popover p-3 text-xs text-muted-foreground"
        >
          {zeroExQuote !== null ? <ZeroExFills quote={zeroExQuote} /> : <p>{v3Summary}</p>}
          {zeroExUnusable ? <p>{ZEROX_NO_QUOTE_TEXT}</p> : null}
        </dd>
      ) : null}
    </div>
  );
}
