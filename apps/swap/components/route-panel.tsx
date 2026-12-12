"use client";

import type { ReactNode } from "react";

import type { Token } from "@/config/tokens";

import { CONTRACTS_BY_CHAIN } from "@/config/contracts";
import {
  type RouteSegmentView,
  type RouteView,
  buildV3RouteView,
  buildZeroExRouteView,
  formatProportionBps,
} from "@/lib/route-panel";
import { type SlippageBps, formatSlippageBps } from "@/lib/slippage";
import { type SwapQuote, type TradeType, isZeroExSwapQuote } from "@/lib/swap-quote";
import type { RouteSource } from "@/lib/swap-route";
import { formatTokenAmount } from "@/lib/token-amount";
import { cn } from "@/lib/utils";
import { useSlippage } from "@/providers/slippage-provider";
import { useSwapForm } from "@/providers/swap-form-provider";
import {
  type RouteComparison,
  useRouteComparison,
  useSwapQuote,
  useSwapRoute,
  useSwapTradeQuote,
} from "@/providers/swap-quote-provider";

const TITLE_ID = "route-panel-title";
const MAX_PROPORTION_BPS = 10000n;

const ROUTE_LABEL: Record<RouteSource, string> = {
  v3: "Uniswap V3",
  "0x": "0x",
};

// 다른 경로 견적이 없는 사유(AC-016). 0x 사유는 `quote-route[data-zerox]` 값과 같다.
type UnavailableReason = "no-liquidity" | "unavailable" | "no-key" | "no-route" | "error";

const UNAVAILABLE_TEXT: Record<UnavailableReason, string> = {
  "no-liquidity": "0x 견적 없음",
  unavailable: "0x 견적 없음",
  "no-key": "0x 견적 없음",
  "no-route": "V3 직접 풀 없음",
  error: "V3 견적 실패",
};

type PanelToken = Pick<Token, "address" | "symbol" | "decimals">;

// 다른 경로 영역의 내용. 그림과 금액, 견적 없음 안내, 새 0x 응답 대기 중 하나다.
// `amount`는 `exact-in`이면 예상 수령량, `exact-out`이면 예상 보낼 양(exact-output AC-015)이고, 없으면 `null`이다.
type AlternativeRoute =
  | { kind: "ready"; view: RouteView; amount: bigint | null }
  | { kind: "unavailable"; source: RouteSource; reason: UnavailableReason }
  | { kind: "loading"; source: RouteSource };

// `QuoteSkeleton`과 같은 모양이다. 패널 스켈레톤은 `quote-skeleton` 개수 판정에 섞이지 않게 testid를 두지 않는다.
function PanelSkeleton({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block h-4 w-20 rounded-sm bg-secondary motion-safe:animate-pulse",
        className,
      )}
    />
  );
}

function buildSelectedView(
  quote: SwapQuote,
  tokenIn: PanelToken,
  tokenOut: PanelToken,
  weth: Token["address"],
): RouteView {
  return isZeroExSwapQuote(quote)
    ? buildZeroExRouteView({ quote, tokenIn, tokenOut, weth })
    : buildV3RouteView({ quote, tokenIn, tokenOut });
}

// 다른 경로 영역에 표시할 금액. `exact-out`이면 그 경로의 예상 보낼 양이다(exact-output AC-015).
function getAlternativeAmount(
  quote: { amountOut: bigint; amountIn?: bigint },
  tradeType: TradeType,
): bigint | null {
  return tradeType === "exact-out" ? (quote.amountIn ?? null) : quote.amountOut;
}

/**
 * 선택하지 않은 경로(AC-015·016·019, EC-02·05·07). 지갑 복원 중이면 `null`이다.
 */
function getAlternative(
  tradeType: TradeType,
  selected: RouteSource,
  comparison: NonNullable<RouteComparison>,
  tokenIn: PanelToken,
  tokenOut: PanelToken,
  weth: Token["address"],
): AlternativeRoute | null {
  if (selected === "0x") {
    const { v3 } = comparison;
    if (v3.status !== "success") return { kind: "unavailable", source: "v3", reason: v3.status };
    return {
      kind: "ready",
      view: buildV3RouteView({ quote: v3.quote, tokenIn, tokenOut }),
      amount: getAlternativeAmount(v3.quote, tradeType),
    };
  }
  const { zeroEx } = comparison;
  if (zeroEx === null) return null;
  if (zeroEx.status === "loading") return { kind: "loading", source: "0x" };
  if (zeroEx.status !== "ok") return { kind: "unavailable", source: "0x", reason: zeroEx.status };
  return {
    kind: "ready",
    view: buildZeroExRouteView({ quote: zeroEx.quote, tokenIn, tokenOut, weth }),
    amount: getAlternativeAmount(zeroEx.quote, tradeType),
  };
}

function RouteSegment({ segment }: { segment: RouteSegmentView }) {
  return (
    <li
      data-testid="route-panel-segment"
      data-from={segment.from}
      data-to={segment.to}
      className="flex flex-col gap-2"
    >
      <p className="text-sm font-medium">{`${segment.fromSymbol} → ${segment.toSymbol}`}</p>
      <ul className="flex flex-col gap-2">
        {segment.sources.map((bar) => {
          const width =
            bar.proportionBps > MAX_PROPORTION_BPS ? MAX_PROPORTION_BPS : bar.proportionBps;
          return (
            <li
              key={bar.source}
              data-testid="route-panel-source"
              data-source={bar.source}
              data-proportion-bps={bar.proportionBps.toString()}
              data-fee={bar.fee}
              className="flex flex-col gap-1"
            >
              <div className="flex items-center justify-between gap-3 text-xs">
                <span className="min-w-0 truncate text-muted-foreground">{bar.name}</span>
                <span className="font-mono tabular-nums">
                  {formatProportionBps(bar.proportionBps)}
                </span>
              </div>
              <div aria-hidden className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                <div
                  className="h-full rounded-full bg-primary"
                  style={{ width: `${Number(width) / 100}%` }}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </li>
  );
}

function RouteMetrics({ view }: { view: RouteView }) {
  const items = [
    view.hops !== null ? `${view.hops}홉` : null,
    `소스 ${view.sourceCount}개`,
    view.blockNumber !== null ? `블록 ${formatTokenAmount(BigInt(view.blockNumber), 0)}` : null,
  ].filter((item): item is string => item !== null);
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs text-muted-foreground tabular-nums">
      {items.map((item) => (
        <span key={item}>{item}</span>
      ))}
    </p>
  );
}

function RouteHeading({ area, source }: { area: "selected" | "alternative"; source: RouteSource }) {
  return (
    <div className="flex items-center justify-between gap-3 text-sm">
      <span className="font-medium">{ROUTE_LABEL[source]}</span>
      <span className="text-xs text-muted-foreground">
        {area === "selected" ? "선택 경로" : "다른 경로"}
      </span>
    </div>
  );
}

function RouteArea({
  area,
  view,
  children,
}: {
  area: "selected" | "alternative";
  view: RouteView;
  children?: ReactNode;
}) {
  return (
    <section
      data-testid="route-panel-route"
      data-role={area}
      data-state="ready"
      data-source={view.source}
      data-hops={view.hops ?? undefined}
      data-source-count={view.sourceCount}
      data-block={view.blockNumber ?? undefined}
      className={cn("flex flex-col gap-3", area === "alternative" && "opacity-60")}
    >
      <RouteHeading area={area} source={view.source} />
      <RouteMetrics view={view} />
      <ul className="flex flex-col gap-4">
        {view.segments.map((segment) => (
          <RouteSegment key={`${segment.from}:${segment.to}`} segment={segment} />
        ))}
      </ul>
      {children}
    </section>
  );
}

function AlternativeArea({
  alternative,
  tradeType,
  tokenIn,
  tokenOut,
}: {
  alternative: AlternativeRoute;
  tradeType: TradeType;
  tokenIn: PanelToken;
  tokenOut: PanelToken;
}) {
  if (alternative.kind === "ready") {
    // `exact-out`이면 예상 보낼 양을 보내는 토큰 단위로 표시한다(exact-output AC-015).
    const amountToken = tradeType === "exact-out" ? tokenIn : tokenOut;
    return (
      <RouteArea area="alternative" view={alternative.view}>
        {alternative.amount !== null ? (
          <p
            data-testid="route-panel-amount"
            data-amount-raw={alternative.amount.toString()}
            className="flex items-center justify-between gap-3 text-sm"
          >
            <span className="text-muted-foreground">
              {tradeType === "exact-out" ? "예상 보낼 양" : "예상 수령량"}
            </span>
            <span className="font-mono tabular-nums">
              {`${formatTokenAmount(alternative.amount, amountToken.decimals)} ${amountToken.symbol}`}
            </span>
          </p>
        ) : null}
      </RouteArea>
    );
  }
  return (
    <section
      data-testid="route-panel-route"
      data-role="alternative"
      data-state={alternative.kind === "loading" ? "loading" : "ready"}
      data-source={alternative.source}
      className="flex flex-col gap-3 opacity-60"
    >
      <RouteHeading area="alternative" source={alternative.source} />
      {alternative.kind === "loading" ? (
        <div className="flex flex-col gap-2">
          <PanelSkeleton className="h-3.5 w-32" />
          <PanelSkeleton className="h-3.5 w-full" />
          <PanelSkeleton className="h-3.5 w-24" />
        </div>
      ) : (
        <p
          data-testid="route-panel-unavailable"
          data-reason={alternative.reason}
          className="text-sm text-muted-foreground"
        >
          {UNAVAILABLE_TEXT[alternative.reason]}
        </p>
      )}
    </section>
  );
}

type PanelState = "loading" | "ready" | "no-route";

function PanelFrame({
  state,
  tradeType,
  children,
}: {
  state: PanelState;
  tradeType: TradeType;
  children: ReactNode;
}) {
  return (
    <aside
      data-testid="route-panel"
      data-state={state}
      data-trade-type={tradeType}
      aria-labelledby={TITLE_ID}
      aria-busy={state === "loading" || undefined}
      className="flex w-full flex-col gap-5 rounded-lg border border-border bg-card p-5 sm:p-6"
    >
      <h2 id={TITLE_ID} className="text-sm font-semibold">
        경로
      </h2>
      {children}
    </aside>
  );
}

// 패널 머리: 고른 두 토큰과 현재 슬리피지(AC-005·006). ready와 no-route가 같이 쓴다.
function PanelHeader({
  tokenIn,
  tokenOut,
  slippageBps,
}: {
  tokenIn: PanelToken;
  tokenOut: PanelToken;
  slippageBps: SlippageBps;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <p
        data-testid="route-panel-pair"
        data-from={tokenIn.address.toLowerCase()}
        data-to={tokenOut.address.toLowerCase()}
        className="flex items-center gap-2 text-base font-semibold"
      >
        <span>{tokenIn.symbol}</span>
        <span aria-hidden className="h-px min-w-6 flex-1 bg-border" />
        <span className="sr-only"> → </span>
        <span>{tokenOut.symbol}</span>
      </p>
      <p
        data-testid="route-panel-slippage"
        data-bps={slippageBps}
        className="text-xs text-muted-foreground"
      >
        슬리피지 <span className="font-mono tabular-nums">{formatSlippageBps(slippageBps)}</span>
      </p>
    </div>
  );
}

/**
 * 경로 패널(route-panel 스펙 §4.2). 스왑 카드 옆(좁은 화면에서는 아래)에 선택 경로와 다른 경로를 그린다.
 * 보내는 토큰이나 받는 토큰이 없으면 렌더링하지 않는다. 견적이 `loading`이면 패널 전체 스켈레톤,
 * `no-route`이면 패널 머리와 `경로 없음` 안내 한 줄만 있는 경로 없음 패널(AC-021), `success`이면 `ready`,
 * 그 밖(`idle`·`error`·`wrap`)이면 렌더링하지 않는다(AC-001, EC-01).
 * 경로 없음 안내 줄은 흐린 글자만 쓰고 경고색·`role="alert"`·`aria-live`를 두지 않는다(AC-021).
 * 새 요청이나 타이머 없이 견적 상태에서만 파생한다(AC-014).
 */
export function RoutePanel() {
  const { chainId, tokenIn, tokenOut } = useSwapForm();
  const { status, quote } = useSwapQuote();
  const route = useSwapRoute();
  const comparison = useRouteComparison();
  const { slippageBps } = useSlippage();
  // 지정 방향(exact-output AC-015). `route-panel[data-trade-type]`으로 모든 상태에 드러낸다.
  const { tradeType } = useSwapTradeQuote();

  if (tokenIn === null || tokenOut === null) return null;

  if (status === "no-route") {
    return (
      <PanelFrame state="no-route" tradeType={tradeType}>
        <PanelHeader tokenIn={tokenIn} tokenOut={tokenOut} slippageBps={slippageBps} />
        <p className="text-sm text-muted-foreground">경로 없음</p>
      </PanelFrame>
    );
  }

  if (status !== "loading" && status !== "success") return null;

  if (status === "loading" || quote === null || route === null || comparison === null) {
    return (
      <PanelFrame state="loading" tradeType={tradeType}>
        <div className="flex flex-col gap-3">
          <PanelSkeleton className="w-40" />
          <PanelSkeleton className="h-3.5 w-28" />
        </div>
        <div className="flex flex-col gap-2">
          <PanelSkeleton className="w-24" />
          <PanelSkeleton className="h-3.5 w-full" />
          <PanelSkeleton className="h-3.5 w-full" />
        </div>
      </PanelFrame>
    );
  }

  const weth = CONTRACTS_BY_CHAIN[chainId].weth;
  const selectedView = buildSelectedView(quote, tokenIn, tokenOut, weth);
  const alternative = getAlternative(tradeType, route.source, comparison, tokenIn, tokenOut, weth);

  return (
    <PanelFrame state="ready" tradeType={tradeType}>
      <PanelHeader tokenIn={tokenIn} tokenOut={tokenOut} slippageBps={slippageBps} />
      <RouteArea area="selected" view={selectedView} />
      {alternative !== null ? (
        <div className="border-t border-border pt-5">
          <AlternativeArea
            alternative={alternative}
            tradeType={tradeType}
            tokenIn={tokenIn}
            tokenOut={tokenOut}
          />
        </div>
      ) : null}
    </PanelFrame>
  );
}
