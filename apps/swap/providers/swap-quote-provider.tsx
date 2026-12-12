"use client";

import { type ReactNode, createContext, useContext, useEffect, useMemo, useState } from "react";

import type { TokenAllowanceStatus } from "@/lib/primary-button-state";

import { type SwapQuoteReadInput, useSwapQuoteRead } from "@/hooks/use-swap-quote-read";
import {
  type TokenAllowanceReadInput,
  type TokenAllowanceReadResult,
  useTokenAllowanceRead,
} from "@/hooks/use-token-allowance-read";
import { useWalletRestore } from "@/hooks/use-wallet-restore";
import { type ZeroExQuoteReadInput, useZeroExQuoteRead } from "@/hooks/use-zerox-quote-read";
import type { ZeroExReadResult } from "@/lib/read-zerox-quote";
import {
  type SwapQuoteState,
  type TradeType,
  type ZeroExRouteToken,
  type ZeroExSwapQuote,
  isEthWethPair,
  planTradeQuote,
} from "@/lib/swap-quote";
import {
  type RouteAllowances,
  type RouteSource,
  type V3RouteOutcome,
  type ZeroExAvailability,
  type ZeroExRouteOutcome,
  calculateZeroExPriceImpactBps,
  combineExactOutputRouteOutcomes,
  combineRouteOutcomes,
  getExactOutputAmountInMaximum,
} from "@/lib/swap-route";
import type { TokenUsdPriceState, UsdPrice } from "@/lib/token-usd-price";
import { isNativeToken } from "@/lib/token-amount";
import { getZeroExViaTokens, isZeroExBuyQuoteRequest } from "@/lib/zerox-quote";

import { useSelectedChain } from "./selected-chain-provider";
import { useSlippage } from "./slippage-provider";
import { useSwapForm } from "./swap-form-provider";
import { useSwapUsdPrices } from "./swap-usd-price-provider";

// 입력 변경이 멈춘 뒤 견적을 요청하기까지의 대기 시간. 마지막 변경부터 센다. V3와 0x가 같이 쓴다.
export const SWAP_QUOTE_DEBOUNCE_MS = 300;

// 견적할 입력이 바뀐 횟수. 시그니처가 바뀔 때마다 revision이 오른다. 견적하지 않는 입력이면 시그니처가 `null`이다.
// V3 시그니처는 체인, 치환 전 두 토큰 주소, `amountInRaw`다(계정·슬리피지가 바뀌어도 V3는 다시 읽지 않는다, EC-17).
// `exact-out`이면 `amountInRaw` 자리에 `exact-out:${amountOutRaw}`를 둔다. 지정 방향이 바뀌어도 시그니처가 바뀐다(exact-output EC-02).
// 0x 시그니처는 V3 시그니처에 연결 계정과 슬리피지를 더한 것이다(EC-3, EC-17).
type InputRevision = {
  signature: string | null;
  revision: number;
};

// revision을 뺀 V3 읽기 입력. 방향별 union을 유지하도록 분배해서 뺀다.
type SwapQuoteReadTarget = SwapQuoteReadInput extends infer Input
  ? Input extends unknown
    ? Omit<Input, "revision">
    : never
  : never;

// 마지막으로 정한 선택 경로. 슬리피지만 바뀐 동안 V3 선택을 유지하는 데 쓴다(EC-24).
type LastSelection = {
  // V3 시그니처 + 연결 계정(슬리피지 제외).
  baseSignature: string;
  v3Revision: number;
  source: RouteSource;
  zeroEx: ZeroExAvailability | null;
};

// 선택 경로 표시 정보(§4.4 `quote-route`). 견적 상태가 `success`일 때만 `null`이 아니다.
export type SwapRouteInfo = {
  // 선택 경로(`data-source`).
  source: RouteSource;
  // 0x 상태(`data-zerox`). 지갑 복원 중(0x 미요청)이면 `null`이고 속성을 그리지 않는다(EC-28).
  zeroEx: ZeroExAvailability | null;
  // 선택 경로 수령량 − 다른 경로 수령량(`data-advantage-raw`). 다른 경로 견적이 없으면 `null`(DoD-14, EC-21, EC-25).
  advantageRaw: bigint | null;
  // 선택 경로가 0x일 때 `route.tokens`에서 보내는·받는 토큰을 뺀 경유 토큰(DoD-13). V3이면 빈 배열이다.
  viaTokens: readonly ZeroExRouteToken[];
} | null;

// 두 allowance 대상의 상태(EC-14). `TokenAllowanceProvider`가 선택 경로 대상을 고른다.
export type RouteAllowanceStates = {
  // SwapRouter02 대상.
  v3: { status: TokenAllowanceStatus; allowance: bigint | null };
  // 0x `allowanceTarget` 대상. 검증된 0x 성공 결과가 있을 때만 읽는다.
  zeroEx: { status: TokenAllowanceStatus; allowance: bigint | null };
};

// 두 경로의 견적 결과(route-panel 스펙 §4.2). 견적 상태가 `success`일 때만 `null`이 아니다.
export type RouteComparison = {
  // V3 결과. V3 선택이면 항상 `success`이고, 0x 선택이면 `no-route`·`error`일 수 있다(AC-016).
  v3: V3RouteOutcome;
  // `null`: 지갑 복원 중이라 0x를 요청하지 않았다(EC-05).
  // `loading`: 슬리피지만 바뀌어 V3 선택을 유지한 채 새 0x 응답을 기다린다(EC-02, AC-019).
  // 그 밖: 경로 결합에 쓴 0x 결과다.
  zeroEx: ZeroExRouteOutcome | { status: "loading" } | null;
} | null;

// 지정 방향과 방향별 실효 금액(exact-output 스펙 §4.3). 같은 렌더의 견적 상태(`useSwapQuote()`)와 짝이 맞는다.
export type SwapTradeQuoteInfo = {
  // 견적을 정한 지정 방향. `useSwapForm().tradeType`과 같다.
  tradeType: TradeType;
  // 보내는 금액.
  // - `exact-in`: 사용자가 지정한 `useSwapForm().amountInRaw` 그대로
  // - `exact-out`: 예상 보낼 양. 견적 `success`이면 선택 경로의 `quote.amountIn`(V3 `amountIn`, 0x `sellAmount`),
  //   `wrap`이면 지정 받는 금액, 그 밖(`idle`·`loading`·`no-route`·`error`)이면 `null`(AC-003·026, EC-02)
  amountInRaw: bigint | null;
  // 받는 금액.
  // - `exact-in`: 견적 `success`이면 `quote.amountOut`, `wrap`이면 `amountOut`, 그 밖이면 `null`
  // - `exact-out`: 지정 받는 금액 `useSwapForm().amountOutRaw` 그대로
  amountOutRaw: bigint | null;
  // 최대 지불량(AC-013). `exact-out`이고 견적이 `success`일 때만 값이 있다.
  // V3 선택이면 `getAmountInMaximum(quote.amountIn, slippageBps)`(슬리피지만 바뀌면 즉시 다시 계산, EC-03), 0x 선택이면 `maxSellAmount`다.
  amountInMaximum: bigint | null;
};

const SwapQuoteContext = createContext<SwapQuoteState | null>(null);
const SwapTradeQuoteContext = createContext<SwapTradeQuoteInfo | null>(null);
const SwapRouteContext = createContext<SwapRouteInfo | undefined>(undefined);
const RouteAllowanceContext = createContext<RouteAllowanceStates | null>(null);
const RouteComparisonContext = createContext<RouteComparison | undefined>(undefined);

const IDLE: SwapQuoteState = { status: "idle", quote: null };
const LOADING: SwapQuoteState = { status: "loading", quote: null };
const NO_ROUTE: SwapQuoteState = { status: "no-route", quote: null };
const ERROR: SwapQuoteState = { status: "error", quote: null };

const NO_VIA_TOKENS: readonly ZeroExRouteToken[] = [];

const ZEROX_LOADING = { status: "loading" } as const;

// `RouteComparison`을 정한 분기. 복원 중(EC-05), 슬리피지만 바뀐 V3 유지(EC-24), 결합.
type ComparisonBranch = "restoring" | "v3-kept" | "combined";

// 렌더 중 시그니처가 바뀌면 revision을 올려 같은 렌더에서 새 revision을 쓴다.
function useInputRevision(signature: string | null): number {
  const [stored, setStored] = useState<InputRevision>({ signature: null, revision: 0 });
  if (stored.signature !== signature) {
    const next = { signature, revision: stored.revision + 1 };
    setStored(next);
    return next.revision;
  }
  return stored.revision;
}

function toAllowanceState(
  input: TokenAllowanceReadInput | null,
  read: TokenAllowanceReadResult,
): { status: TokenAllowanceStatus; allowance: bigint | null } {
  if (input === null) return { status: "idle", allowance: null };
  if (read.data !== undefined) return { status: "success", allowance: read.data };
  if (read.isError) return { status: "error", allowance: null };
  return { status: "loading", allowance: null };
}

function toUsdPrice(state: TokenUsdPriceState): UsdPrice | null {
  return state.status === "success" ? state.price : null;
}

function toZeroExOutcome(
  data: ZeroExReadResult,
  quote: ZeroExSwapQuote | null,
): ZeroExRouteOutcome {
  if (data.status === "ok") {
    return quote === null ? { status: "unavailable" } : { status: "ok", quote };
  }
  return data;
}

function toAvailability(outcome: ZeroExRouteOutcome): ZeroExAvailability {
  return outcome.status;
}

/**
 * `useSwapForm()`의 입력으로 V3와 0x 견적을 함께 읽고 선택 경로의 견적 상태(F3 §4.1, F7 §4.2, zerox-quote §4.3)를 정한다.
 * 1. 토큰 미선택 또는 금액이 비었거나 0이면 `idle`
 * 2. 두 토큰이 ETH와 WETH이면 견적 없이 즉시 `wrap`(F7 DoD-14). 0x도 요청하지 않는다(DoD-7)
 * 3. 견적할 입력이 바뀐 뒤 반영 대기(300ms) 중이면 `loading`
 * 4. V3·0x 견적이 모두 끝날 때까지 `loading`(EC-1). 체인·토큰·금액·연결 계정이 바뀌면 즉시 `loading`이다(EC-3).
 *    지갑 복원 중에는 0x를 요청하지 않으므로(DoD-30) V3 결과만으로 정하고 0x 상태는 `null`이다(EC-28).
 *    슬리피지만 바뀌었고 직전 선택 경로가 V3이면 새 0x 응답 전까지 V3 `success`를 유지한다(EC-24·25).
 *    직전 선택 경로가 0x이면 `loading`이다(EC-23).
 * 5. 연결 상태에서 ERC-20을 보내고 두 견적이 모두 성공했으면 두 대상 allowance 읽기가 끝날 때까지 `loading`(EC-18)
 * 6. `combineRouteOutcomes`로 고른다(DoD-2·3, EC-8~12, EC-15·19·20)
 * 7. 선택 경로가 0x이고 USD 단가 조회 중이면 `loading`(EC-22). 가격 영향은 F9 단가로 계산하고
 *    단가가 없거나 보내는 USD가 0이면 `null`이다(DoD-16, EC-16·27)
 *
 * `exact-out`(받는 금액 지정)이면 같은 순서로 받는 금액 지정 견적을 읽는다(exact-output 스펙 AC-008~012·016·018·026).
 * 1은 지정 받는 금액 기준, 2의 `wrap`은 지정 받는 금액, 6은 `combineExactOutputRouteOutcomes`(예상 보낼 양 기준)이고
 * 0x 가격 영향은 0x `sellAmount`(예상 보낼 양)를 보내는 금액으로 본다. 지정 방향·지정 금액·토큰·연결 계정이 바뀌면 즉시 `loading`이다(EC-02).
 *
 * V3·0x 각각 revision이 쿼리 키에 있어 이전 입력의 응답은 다른 키에만 쌓이고 표시되지 않는다.
 */
export function SwapQuoteProvider({ children }: { children: ReactNode }) {
  const { chainId, tokenIn, tokenOut, amountInRaw, tradeType, amountOutRaw } = useSwapForm();
  const { selectedChainId } = useSelectedChain();
  const { slippageBps } = useSlippage();
  const wallet = useWalletRestore();
  const account = wallet.address;
  const usdPrices = useSwapUsdPrices();

  const plan = planTradeQuote({ chainId, tokenIn, tokenOut, tradeType, amountInRaw, amountOutRaw });

  // `wrap` 상태 객체는 `amountOut`이 같으면 같은 참조다.
  const wrapAmountOut = plan.status === "wrap" ? plan.amountOut : null;
  const wrapState = useMemo<SwapQuoteState | null>(
    () =>
      wrapAmountOut === null ? null : { status: "wrap", quote: null, amountOut: wrapAmountOut },
    // oxlint-disable-next-line react/preserve-manual-memoization -- React Compiler를 쓰지 않으므로 수동 메모이제이션을 그대로 둔다
    [wrapAmountOut],
  );

  let readInputBase: SwapQuoteReadTarget | null = null;
  if (tokenIn !== null && tokenOut !== null) {
    if (plan.status === "quote") {
      readInputBase = {
        tokenIn: tokenIn.address,
        tokenOut: tokenOut.address,
        request: plan.request,
      };
    } else if (plan.status === "quote-exact-out") {
      readInputBase = {
        tradeType: "exact-out",
        tokenIn: tokenIn.address,
        tokenOut: tokenOut.address,
        request: plan.request,
      };
    }
  }

  const signature = readInputBase
    ? [
        readInputBase.request.chainId,
        readInputBase.tokenIn.toLowerCase(),
        readInputBase.tokenOut.toLowerCase(),
        readInputBase.tradeType === "exact-out"
          ? `exact-out:${readInputBase.request.amountOut.toString()}`
          : readInputBase.request.amountIn.toString(),
      ].join(":")
    : null;
  const baseSignature =
    signature === null ? null : `${signature}:${account?.toLowerCase() ?? "none"}`;
  const zeroExSignature = baseSignature === null ? null : `${baseSignature}:${slippageBps}`;

  const revision = useInputRevision(signature);
  const zeroExRevision = useInputRevision(zeroExSignature);

  // 반영 대기가 끝난 V3 revision.
  const [settledRevision, setSettledRevision] = useState(0);
  const pending = settledRevision !== revision;

  // 마지막 변경(revision)부터 반영 대기를 센다. revision이 다시 바뀌면 이전 타이머는 취소된다.
  useEffect(() => {
    if (settledRevision === revision) return;
    const timer = setTimeout(() => setSettledRevision(revision), SWAP_QUOTE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [revision, settledRevision]);

  // ─── V3 견적 ───
  const readInput: SwapQuoteReadInput | null = readInputBase
    ? { revision, ...readInputBase }
    : null;
  const read = useSwapQuoteRead(readInput, !pending);

  // ─── 0x 견적 ───
  let zeroExInput: ZeroExQuoteReadInput | null = null;
  if (readInputBase !== null && tokenIn !== null && tokenOut !== null) {
    zeroExInput =
      readInputBase.tradeType === "exact-out"
        ? {
            revision: zeroExRevision,
            chainId: readInputBase.request.chainId,
            tokenIn,
            tokenOut,
            tradeType: "exact-out",
            amountOutRaw: readInputBase.request.amountOut,
            slippageBps,
          }
        : {
            revision: zeroExRevision,
            chainId: readInputBase.request.chainId,
            tokenIn,
            tokenOut,
            amountInRaw: readInputBase.request.amountIn,
            slippageBps,
          };
  }
  const zeroExRead = useZeroExQuoteRead(zeroExInput, !pending);
  const zeroExRequest = zeroExRead.request;

  // 0x 견적에 F9 단가로 가격 영향을 붙인다(DoD-16, EC-16·27). 결과·단가가 같으면 같은 참조다.
  // 보내는 금액은 `exact-in`이면 요청 `sellAmount`, `exact-out`이면 응답 `sellAmount`(예상 보낼 양)다(exact-output AC-016).
  const priceIn = toUsdPrice(usdPrices.in);
  const priceOut = toUsdPrice(usdPrices.out);
  const zeroExData = zeroExRead.data;
  let zeroExAmountIn: bigint | null = null;
  if (zeroExRequest !== null) {
    if (!isZeroExBuyQuoteRequest(zeroExRequest)) zeroExAmountIn = zeroExRequest.sellAmount;
    else if (zeroExData?.status === "ok") zeroExAmountIn = zeroExData.quote.amountIn ?? null;
  }
  const zeroExQuote = useMemo<ZeroExSwapQuote | null>(() => {
    if (zeroExData?.status !== "ok" || zeroExAmountIn === null) return null;
    return {
      ...zeroExData.quote,
      priceImpactBps: calculateZeroExPriceImpactBps({
        amountInRaw: zeroExAmountIn,
        amountOut: zeroExData.quote.amountOut,
        priceIn,
        priceOut,
      }),
    };
  }, [zeroExData, zeroExAmountIn, priceIn, priceOut]);

  // ─── 두 대상 allowance(EC-14) ───
  // V3 대상은 기존 조건 그대로 읽는다. 보내는 토큰이 없거나 ETH이거나, 선택 체인의 토큰이 아니거나,
  // 두 토큰이 ETH와 WETH이거나(F7 DoD-20), 연결 상태가 아니면(미연결·복원 중) 읽지 않는다.
  const allowanceToken =
    tokenIn &&
    tokenIn.chainId === selectedChainId &&
    !isNativeToken(tokenIn) &&
    !(tokenOut && isEthWethPair({ chainId: selectedChainId, tokenIn, tokenOut }))
      ? tokenIn.address
      : undefined;
  const v3AllowanceInput: TokenAllowanceReadInput | null =
    account !== undefined && allowanceToken !== undefined
      ? { chainId: selectedChainId, owner: account, token: allowanceToken }
      : null;
  // 0x 대상은 검증된 0x 성공 결과가 있을 때만 읽는다(키 없음 환경에서 요청 수 불변).
  const zeroExAllowanceTarget = zeroExQuote?.allowanceTarget ?? null;
  const zeroExAllowanceInput: TokenAllowanceReadInput | null =
    v3AllowanceInput !== null && zeroExAllowanceTarget !== null
      ? { ...v3AllowanceInput, spender: zeroExAllowanceTarget }
      : null;
  const v3AllowanceRead = useTokenAllowanceRead(v3AllowanceInput);
  const zeroExAllowanceRead = useTokenAllowanceRead(zeroExAllowanceInput);
  const v3Allowance = toAllowanceState(v3AllowanceInput, v3AllowanceRead);
  const zeroExAllowance = toAllowanceState(zeroExAllowanceInput, zeroExAllowanceRead);

  // ─── 결합 ───
  let v3Outcome: V3RouteOutcome | null = null;
  if (!pending) {
    if (read.data) {
      v3Outcome =
        read.data.status === "success"
          ? { status: "success", quote: read.data.quote }
          : { status: "no-route" };
    } else if (read.isError) {
      v3Outcome = { status: "error" };
    }
  }

  const restoring = wallet.status === "restoring";
  let zeroExOutcome: ZeroExRouteOutcome | null = null;
  if (!pending && !restoring) {
    if (zeroExData) zeroExOutcome = toZeroExOutcome(zeroExData, zeroExQuote);
    else if (zeroExRead.isError) zeroExOutcome = { status: "unavailable" };
  }

  const [lastSelection, setLastSelection] = useState<LastSelection | null>(null);

  let state: SwapQuoteState = LOADING;
  let route: {
    source: RouteSource;
    zeroEx: ZeroExAvailability | null;
    advantageRaw: bigint | null;
  } | null = null;
  // 선택 경로를 정한 분기. `route`가 정해질 때만 함께 정한다.
  let comparisonBranch: ComparisonBranch | null = null;

  if (plan.status === "idle") {
    state = IDLE;
  } else if (wrapState !== null) {
    state = wrapState;
  } else if (
    pending ||
    v3Outcome === null ||
    (plan.status !== "quote" && plan.status !== "quote-exact-out")
  ) {
    state = LOADING;
  } else if (restoring) {
    // 복원 중에는 0x를 요청하지 않는다(DoD-30). 0x를 기다리지 않고 V3 결과만으로 정하며 0x 상태는 없다(EC-28).
    if (v3Outcome.status === "success") {
      state = read.data ?? LOADING;
      route = { source: "v3", zeroEx: null, advantageRaw: null };
      comparisonBranch = "restoring";
    } else {
      state = v3Outcome.status === "no-route" ? NO_ROUTE : ERROR;
    }
  } else if (zeroExOutcome === null) {
    // 0x 응답 대기. 슬리피지만 바뀌었고 직전 선택 경로가 V3이면 V3 success를 유지한다(EC-24·25).
    if (
      v3Outcome.status === "success" &&
      lastSelection !== null &&
      lastSelection.source === "v3" &&
      lastSelection.baseSignature === baseSignature &&
      lastSelection.v3Revision === revision &&
      read.data
    ) {
      state = read.data;
      route = { source: "v3", zeroEx: lastSelection.zeroEx, advantageRaw: null };
      comparisonBranch = "v3-kept";
    } else {
      state = LOADING;
    }
  } else {
    const ercIn = tokenIn !== null && !isNativeToken(tokenIn);
    const connected = wallet.status === "connected";
    const bothSucceeded = v3Outcome.status === "success" && zeroExOutcome.status === "ok";
    const allowancePending =
      v3Allowance.status === "loading" || zeroExAllowance.status === "loading";

    if (bothSucceeded && connected && ercIn && allowancePending) {
      // 두 대상 allowance 읽기가 끝날 때까지 기다린다(EC-18).
      state = LOADING;
    } else {
      const allowances: RouteAllowances =
        connected && ercIn && v3Allowance.allowance !== null && zeroExAllowance.allowance !== null
          ? { v3: v3Allowance.allowance, zeroEx: zeroExAllowance.allowance }
          : null;
      const combined =
        plan.status === "quote-exact-out"
          ? combineExactOutputRouteOutcomes({
              v3: v3Outcome,
              zeroEx: zeroExOutcome,
              slippageBps,
              allowances,
            })
          : combineRouteOutcomes({
              v3: v3Outcome,
              zeroEx: zeroExOutcome,
              amountInRaw: plan.request.amountIn,
              allowances,
            });
      if (combined.status === "no-route") {
        state = NO_ROUTE;
      } else if (combined.status === "error") {
        state = ERROR;
      } else if (combined.quote.source === "0x") {
        const pricePending =
          usdPrices.in.status === "loading" || usdPrices.out.status === "loading";
        if (pricePending) {
          // 0x 경로의 가격 영향은 단가가 있어야 정해진다(EC-22).
          state = LOADING;
        } else {
          route = {
            source: "0x",
            zeroEx: toAvailability(zeroExOutcome),
            advantageRaw: combined.advantageRaw,
          };
          comparisonBranch = "combined";
        }
      } else {
        state = read.data ?? LOADING;
        route = {
          source: "v3",
          zeroEx: toAvailability(zeroExOutcome),
          advantageRaw: combined.advantageRaw,
        };
        comparisonBranch = "combined";
      }
    }
  }

  // 마지막 선택 경로를 기록한다(EC-24). 복원 중(0x 미요청)에 정한 선택은 기록하지 않는다. 값이 같으면 다시 렌더하지 않는다.
  if (
    route !== null &&
    !restoring &&
    baseSignature !== null &&
    (lastSelection === null ||
      lastSelection.baseSignature !== baseSignature ||
      lastSelection.v3Revision !== revision ||
      lastSelection.source !== route.source ||
      lastSelection.zeroEx !== route.zeroEx)
  ) {
    setLastSelection({
      baseSignature,
      v3Revision: revision,
      source: route.source,
      zeroEx: route.zeroEx,
    });
  }

  // 0x 선택 상태 객체는 가격 영향을 붙인 0x 견적이 같으면 같은 참조다.
  const selectedZeroExQuote = route?.source === "0x" ? zeroExQuote : null;
  const zeroExState = useMemo<SwapQuoteState | null>(
    () => (selectedZeroExQuote === null ? null : { status: "success", quote: selectedZeroExQuote }),
    [selectedZeroExQuote],
  );
  if (zeroExState !== null) state = zeroExState;

  const routeSource = route?.source ?? null;
  const routeZeroEx = route === null ? null : route.zeroEx;
  const routeAdvantageRaw = route?.advantageRaw ?? null;
  const sellToken = zeroExRequest?.sellToken ?? null;
  const buyToken = zeroExRequest?.buyToken ?? null;
  const routeInfo = useMemo<SwapRouteInfo>(() => {
    if (routeSource === null) return null;
    const viaTokens =
      routeSource === "0x" &&
      selectedZeroExQuote !== null &&
      sellToken !== null &&
      buyToken !== null
        ? getZeroExViaTokens(selectedZeroExQuote.tokens, { sellToken, buyToken })
        : NO_VIA_TOKENS;
    return { source: routeSource, zeroEx: routeZeroEx, advantageRaw: routeAdvantageRaw, viaTokens };
  }, [routeSource, routeZeroEx, routeAdvantageRaw, selectedZeroExQuote, sellToken, buyToken]);

  // 두 경로 결과(route-panel §4.2). 견적 상태가 `success`이고 선택 경로가 정해진 분기에서만 만든다.
  // 분기·결과 status·quote 참조가 같으면 같은 참조다.
  const comparisonKind = state.status === "success" && route !== null ? comparisonBranch : null;
  const v3Status = v3Outcome?.status ?? null;
  const v3Quote = v3Outcome?.status === "success" ? v3Outcome.quote : null;
  const zeroExStatus = zeroExOutcome?.status ?? null;
  const comparisonZeroExQuote = zeroExOutcome?.status === "ok" ? zeroExOutcome.quote : null;
  const comparison = useMemo<RouteComparison>(() => {
    if (comparisonKind === null || v3Status === null) return null;
    let v3: V3RouteOutcome;
    if (v3Status !== "success") v3 = { status: v3Status };
    else if (v3Quote !== null) v3 = { status: "success", quote: v3Quote };
    else return null;
    if (comparisonKind === "restoring") return { v3, zeroEx: null };
    if (comparisonKind === "v3-kept") return { v3, zeroEx: ZEROX_LOADING };
    if (zeroExStatus === null) return null;
    if (zeroExStatus !== "ok") return { v3, zeroEx: { status: zeroExStatus } };
    if (comparisonZeroExQuote === null) return null;
    return { v3, zeroEx: { status: "ok", quote: comparisonZeroExQuote } };
  }, [comparisonKind, v3Status, v3Quote, zeroExStatus, comparisonZeroExQuote]);

  const v3AllowanceStatus = v3Allowance.status;
  const v3AllowanceValue = v3Allowance.allowance;
  const zeroExAllowanceStatus = zeroExAllowance.status;
  const zeroExAllowanceValue = zeroExAllowance.allowance;
  const allowances = useMemo<RouteAllowanceStates>(
    () => ({
      v3: { status: v3AllowanceStatus, allowance: v3AllowanceValue },
      zeroEx: { status: zeroExAllowanceStatus, allowance: zeroExAllowanceValue },
    }),
    [v3AllowanceStatus, v3AllowanceValue, zeroExAllowanceStatus, zeroExAllowanceValue],
  );

  // ─── 지정 방향과 방향별 실효 금액(exact-output §4.3) ───
  // 견적으로 채우는 값은 저장하지 않고 이번 렌더의 견적 상태에서 파생한다. 방향이 바뀌면 이전 방향 값이 남지 않는다(EC-02).
  let tradeAmountInRaw: bigint | null;
  let tradeAmountOutRaw: bigint | null;
  let amountInMaximum: bigint | null = null;
  if (tradeType === "exact-out") {
    tradeAmountOutRaw = amountOutRaw;
    if (state.status === "success") {
      tradeAmountInRaw = state.quote.amountIn ?? null;
      amountInMaximum = getExactOutputAmountInMaximum(state.quote, slippageBps);
    } else if (state.status === "wrap") {
      tradeAmountInRaw = state.amountOut;
    } else {
      tradeAmountInRaw = null;
    }
  } else {
    tradeAmountInRaw = amountInRaw;
    if (state.status === "success") tradeAmountOutRaw = state.quote.amountOut;
    else if (state.status === "wrap") tradeAmountOutRaw = state.amountOut;
    else tradeAmountOutRaw = null;
  }
  const tradeQuote = useMemo<SwapTradeQuoteInfo>(
    () => ({
      tradeType,
      amountInRaw: tradeAmountInRaw,
      amountOutRaw: tradeAmountOutRaw,
      amountInMaximum,
    }),
    [tradeType, tradeAmountInRaw, tradeAmountOutRaw, amountInMaximum],
  );

  // 상태 값은 상수, 메모한 객체, 쿼리 결과 객체라 입력·결과가 같으면 같은 참조다.
  return (
    <SwapQuoteContext.Provider value={state}>
      <SwapTradeQuoteContext.Provider value={tradeQuote}>
        <SwapRouteContext.Provider value={routeInfo}>
          <RouteAllowanceContext.Provider value={allowances}>
            <RouteComparisonContext.Provider value={comparison}>
              {children}
            </RouteComparisonContext.Provider>
          </RouteAllowanceContext.Provider>
        </SwapRouteContext.Provider>
      </SwapTradeQuoteContext.Provider>
    </SwapQuoteContext.Provider>
  );
}

// F7 스펙 §4.2 견적 상태. `quote`는 `status`가 `success`일 때만 `null`이 아니고, `wrap`이면 `amountOut`이 있다.
export function useSwapQuote(): SwapQuoteState {
  const value = useContext(SwapQuoteContext);
  if (!value) throw new Error("useSwapQuote must be used within SwapQuoteProvider");
  return value;
}

// 지정 방향과 방향별 실효 금액(exact-output §4.3). `amountInMaximum`은 `exact-out` 견적 `success`일 때만 값이 있다.
export function useSwapTradeQuote(): SwapTradeQuoteInfo {
  const value = useContext(SwapTradeQuoteContext);
  if (!value) throw new Error("useSwapTradeQuote must be used within SwapQuoteProvider");
  return value;
}

// 선택 경로 표시 정보(zerox-quote §4.4). 견적 상태가 `success`가 아니면 `null`이다.
export function useSwapRoute(): SwapRouteInfo {
  const value = useContext(SwapRouteContext);
  if (value === undefined) throw new Error("useSwapRoute must be used within SwapQuoteProvider");
  return value;
}

// 두 대상 allowance 상태. `TokenAllowanceProvider`가 선택 경로 대상을 고르는 데 쓴다.
export function useRouteAllowances(): RouteAllowanceStates {
  const value = useContext(RouteAllowanceContext);
  if (!value) throw new Error("useRouteAllowances must be used within SwapQuoteProvider");
  return value;
}

// 두 경로의 견적 결과(route-panel §4.2). 견적 상태가 `success`가 아니면 `null`이다.
export function useRouteComparison(): RouteComparison {
  const value = useContext(RouteComparisonContext);
  if (value === undefined) {
    throw new Error("useRouteComparison must be used within SwapQuoteProvider");
  }
  return value;
}
