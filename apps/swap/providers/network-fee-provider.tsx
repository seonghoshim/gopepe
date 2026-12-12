"use client";

import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";

import { NATIVE_ETH_ADDRESS } from "@/config/tokens";
import { useAmountOutMinimum } from "@/hooks/use-amount-out-minimum";
import {
  type NetworkFeeEstimateInput,
  useCachedTokenAllowance,
  useNetworkFeeEstimate,
  useNetworkFeeEthBalance,
  useNetworkFeeGasPrice,
} from "@/hooks/use-network-fee-reads";
import { useTokenUsdPrice } from "@/hooks/use-token-usd-price";
import { useWalletRestore } from "@/hooks/use-wallet-restore";
import {
  type NetworkFeeNote,
  type NetworkFeeState,
  type NetworkFeeTxRequest,
  buildNetworkFeeTxRequest,
  buildZeroExNetworkFeeTxRequest,
  getNetworkFeeKind,
  getNetworkFeeNote,
  getNetworkFeeSeverity,
  getExactOutputNetworkFeeValueWei,
  getNetworkFeeValueWei,
  isEthLikeToken,
  isEthShortage,
} from "@/lib/network-fee";
import { getPrimaryButtonState, getPrimaryButtonStateParams } from "@/lib/primary-button-state";
import { isZeroExSwapQuote } from "@/lib/swap-quote";
import { getApproveAmount, getSwapDeadline } from "@/lib/swap-transaction";
import { isNativeToken } from "@/lib/token-amount";
import { toUsdMicros } from "@/lib/token-usd-price";

import { useBatchCapability } from "./batch-capability-provider";
import { useSelectedChain } from "./selected-chain-provider";
import { useSwapExecution } from "./swap-execution-provider";
import { useSwapForm, useSwapFormBalances } from "./swap-form-provider";
import { useSwapQuote, useSwapTradeQuote } from "./swap-quote-provider";
import { useSwapUsdPrices } from "./swap-usd-price-provider";
import { type TokenAllowanceState, useTokenAllowance } from "./token-allowance-provider";

const IDLE: NetworkFeeState = { status: "idle" };

const NetworkFeeContext = createContext<NetworkFeeState | null>(null);
// 수수료 행 안내 줄. `NetworkFeeState`(F10 §4.1)를 바꾸지 않으려고 따로 둔다. `undefined`는 provider 밖이다.
const NetworkFeeNoteContext = createContext<NetworkFeeNote | null | undefined>(undefined);

/**
 * 주 버튼이 다음에 보낼 트랜잭션의 네트워크 수수료 상태(F10 스펙 §4.1)를 정한다.
 * - 주 버튼 상태는 `PrimaryButton`과 같은 입력(배치 가능 여부 포함)으로 다시 계산하고, `batch-ready`·`approve-required`·
 *   `swap-ready`·`wrap-ready`·`unwrap-ready`만 kind로 바꾼다(`batch-ready`는 approve, batch-calls §4.5). 그 밖(미연결,
 *   실행 phase 진행 중 포함)은 `idle`이고 F10 요청을 보내지 않는다(DoD-12, DoD-53, EC-7·8·9).
 * - 안내 줄(`useNetworkFeeNote()`)은 수수료 행이 있을 때 같은 주 버튼 상태로 정한다(batch-calls DoD-22·23).
 * - 추정 요청은 주 버튼이 보낼 트랜잭션과 같은 함수로 추정 시점에 한 번 조립한다(DoD-1~3, EC-14).
 * - 상태는 값 우선이다. 현재 키의 추정 값과 가스 가격 값이 있으면 `success`(다시 읽는 중·다시 읽기 실패 포함, EC-6),
 *   없고 어느 쪽이든 실패했으면 `error`, 그 밖에는 `loading`이다(EC-1·2·3).
 * - ETH 단가: 보내는·받는 칸이 ETH·WETH이면 그 칸 단가 상태를 쓰고, 아니면 여기서만 ETH 단가를 읽는다(DoD-14, DoD-41).
 * - ETH 잔액: 한쪽이 ETH면 그 칸 카드 잔액을 쓰고, 아니면 카드 잔액 키로 60초마다 읽는다(DoD-34, DoD-39).
 * 체인은 모두 선택 체인이다(EC-15).
 * 받는 금액 지정(`exact-out`, exact-output 스펙 AC-017·025·029)이면
 * - 주 버튼 상태는 `exactOut`(지정 받는 금액, 최대 지불량)으로 다시 계산한다.
 * - 추정 요청은 `buildNetworkFeeTxRequest`의 `exact-out` 변형(V3), 0x는 응답 `transaction` 그대로다.
 *   approve 비교 금액은 최대 지불량이다.
 * - 추정 키의 금액은 지정 받는 금액이다. 최대 지불량·예상 보낼 양·0x 견적은 `latestRef`로 읽어 갱신으로
 *   최대 지불량만 바뀌면 다시 추정하지 않는다(F10 DoD-35·36 대응).
 * - ETH 부족의 `valueWei`는 `getExactOutputNetworkFeeValueWei`로 매 렌더 다시 계산한다.
 * - 수수료 등급 비율은 예상 보낼 양(`useSwapTradeQuote().amountInRaw`) 기준이다.
 */
export function NetworkFeeProvider({ children }: { children: ReactNode }) {
  const { status: walletStatus, address: account } = useWalletRestore();
  const { phase } = useSwapExecution();
  const { available: batchAvailable } = useBatchCapability();
  const { chainId, tokenIn, tokenOut, amountInRaw: formAmountInRaw } = useSwapForm();
  const balances = useSwapFormBalances();
  const quote = useSwapQuote();
  const tradeQuote = useSwapTradeQuote();
  const isExactOut = tradeQuote.tradeType === "exact-out";
  // 받는 금액 지정일 때의 지정 받는 금액과 최대 지불량. `exact-in`이면 `null`이다.
  const amountOutRaw = isExactOut ? tradeQuote.amountOutRaw : null;
  const amountInMaximum = isExactOut ? tradeQuote.amountInMaximum : null;
  // 추정 키·요청의 금액. `exact-in`은 지정 보내는 금액, `exact-out`은 지정 받는 금액(wrap·unwrap 금액과 같다)이다.
  const amountInRaw = isExactOut ? amountOutRaw : formAmountInRaw;
  // 수수료 등급 비율의 분모. `exact-out`이면 예상 보낼 양(success면 `quote.amountIn`, wrap이면 지정 받는 금액)이다(AC-017).
  const ratioAmountRaw = isExactOut ? tradeQuote.amountInRaw : formAmountInRaw;
  const amountOutMinimum = useAmountOutMinimum();
  const allowanceContext = useTokenAllowance();
  const usdPrices = useSwapUsdPrices();
  const { selectedChainId } = useSelectedChain();

  // 선택 경로의 0x 견적. V3 경로이거나 견적이 `success`가 아니면 `null`이다(zerox-quote).
  const zeroExQuote =
    quote.status === "success" && isZeroExSwapQuote(quote.quote) ? quote.quote : null;

  // allowance는 쿼리 캐시의 렌더 시점 값을 우선한다. approve 영수증 뒤 캐시는 이미 새 값인데
  // context 알림이 다음 tick에 오면, 그 사이 렌더가 이전 allowance로 이전 kind·approve 금액의 키로 돌아가
  // 다시 추정하고 그 캐시 값을 보이게 된다(EC-13, EC-14). 키는 `TokenAllowanceProvider`가 고른 대상과 같다
  // (0x 경로는 `allowanceTarget`, 그 밖에는 SwapRouter02, zerox-quote EC-14).
  const zeroExAllowanceTarget = zeroExQuote?.allowanceTarget ?? null;
  const cachedAllowance = useCachedTokenAllowance(
    allowanceContext.status === "success" &&
      account !== undefined &&
      tokenIn !== null &&
      (zeroExQuote === null || zeroExAllowanceTarget !== null)
      ? {
          chainId: selectedChainId,
          owner: account,
          token: tokenIn.address,
          ...(zeroExAllowanceTarget !== null ? { spender: zeroExAllowanceTarget } : {}),
        }
      : null,
  );
  const allowance = useMemo<TokenAllowanceState>(
    () =>
      cachedAllowance === undefined || cachedAllowance === allowanceContext.allowance
        ? allowanceContext
        : { status: "success", allowance: cachedAllowance },
    [allowanceContext, cachedAllowance],
  );

  const primaryState = getPrimaryButtonState(
    getPrimaryButtonStateParams({
      walletStatus,
      phase,
      tokenIn,
      tokenOut,
      amountInRaw,
      balanceInRaw: balances.in,
      quote,
      amountOutMinimum,
      allowance,
      batchAvailable,
      ...(isExactOut ? { exactOut: { amountOutRaw, amountInMaximum } } : {}),
    }),
  );

  const stateKind = getNetworkFeeKind(primaryState);
  // `exact-out`의 approve·swap은 최대 지불량(approve 비교 금액, V3 `amountInMaximum`)이 있어야 조립할 수 있다.
  const exactOutReady =
    !isExactOut ||
    (((stateKind !== "approve" && stateKind !== "swap") || amountInMaximum !== null) &&
      ratioAmountRaw !== null);
  const kind =
    stateKind !== null &&
    account !== undefined &&
    tokenIn &&
    tokenOut &&
    amountInRaw !== null &&
    exactOutReady
      ? stateKind
      : null;
  const note = kind !== null ? getNetworkFeeNote(primaryState) : null;

  // 추정 시점의 최신 최소 수령량·최대 지불량·allowance·0x 견적(`transaction`·`allowanceTarget`).
  // 키에 넣지 않는다(DoD-35, exact-output AC-025).
  const latestRef = useRef({
    amountOutMinimum,
    amountInMaximum,
    allowance: allowance.allowance,
    zeroExQuote,
  });
  useLayoutEffect(() => {
    latestRef.current = {
      amountOutMinimum,
      amountInMaximum,
      allowance: allowance.allowance,
      zeroExQuote,
    };
  });

  let estimateInput: NetworkFeeEstimateInput | null = null;
  if (kind !== null && account !== undefined && tokenIn && tokenOut && amountInRaw !== null) {
    // approve 비교 금액. `exact-out`이면 최대 지불량이다(AC-020).
    const approveCompareRaw = isExactOut ? amountInMaximum : amountInRaw;
    const approveAmount =
      kind === "approve" && allowance.allowance !== null && approveCompareRaw !== null
        ? getApproveAmount({
            chainId,
            token: tokenIn.address,
            allowance: allowance.allowance,
            amountInRaw: approveCompareRaw,
          })
        : null;
    estimateInput = {
      chainId,
      account,
      kind,
      source: quote.status === "success" ? (zeroExQuote !== null ? "0x" : "v3") : null,
      tokenIn: tokenIn.address,
      tokenOut: tokenOut.address,
      feeTier:
        kind === "swap" && quote.status === "success" && !isZeroExSwapQuote(quote.quote)
          ? quote.quote.fee
          : null,
      amountInRaw,
      approveAmount,
      ...(isExactOut ? { exactOutAmountRaw: amountInRaw } : {}),
    };
  }

  const buildRequest = useCallback((input: NetworkFeeEstimateInput): NetworkFeeTxRequest => {
    const latest = latestRef.current;
    const isExactOutInput = input.exactOutAmountRaw !== undefined;
    switch (input.kind) {
      case "approve": {
        if (latest.allowance === null) throw new Error("allowance is not loaded");
        // approve 비교 금액. `exact-out`이면 추정 시점의 최대 지불량이다(exact-output AC-020·025).
        const compareRaw = isExactOutInput ? latest.amountInMaximum : input.amountInRaw;
        if (compareRaw === null) throw new Error("amount in maximum is not ready");
        // 0x 경로 approve는 응답 `allowanceTarget` 대상이다(zerox-quote DoD-18).
        if (input.source === "0x") {
          const allowanceTarget = latest.zeroExQuote?.allowanceTarget ?? null;
          if (allowanceTarget === null) throw new Error("0x allowance target is not ready");
          return buildZeroExNetworkFeeTxRequest({
            kind: "approve",
            chainId: input.chainId,
            token: input.tokenIn,
            allowanceTarget,
            allowance: latest.allowance,
            amountInRaw: compareRaw,
          });
        }
        return buildNetworkFeeTxRequest({
          kind: "approve",
          chainId: input.chainId,
          token: input.tokenIn,
          allowance: latest.allowance,
          amountInRaw: compareRaw,
        });
      }
      case "swap":
        // 0x 경로 swap은 응답 `transaction`(to·data·value)을 추정하고 응답 `gas`는 쓰지 않는다(zerox-quote DoD-22).
        if (input.source === "0x") {
          const transaction = latest.zeroExQuote?.transaction;
          if (transaction === undefined) throw new Error("0x transaction is not ready");
          return buildZeroExNetworkFeeTxRequest({ kind: "swap", transaction });
        }
        // `exact-out` V3는 실제 보낼 exactOutputSingle 트랜잭션이다(exact-output AC-025).
        if (input.exactOutAmountRaw !== undefined) {
          if (input.feeTier === null || latest.amountInMaximum === null) {
            throw new Error("swap quote is not ready");
          }
          return buildNetworkFeeTxRequest({
            kind: "swap",
            tradeType: "exact-out",
            chainId: input.chainId,
            tokenIn: { address: input.tokenIn },
            tokenOut: { address: input.tokenOut },
            fee: input.feeTier,
            account: input.account,
            amountOut: input.exactOutAmountRaw,
            amountInMaximum: latest.amountInMaximum,
            deadline: getSwapDeadline(Date.now()),
          });
        }
        if (input.feeTier === null || latest.amountOutMinimum === null) {
          throw new Error("swap quote is not ready");
        }
        return buildNetworkFeeTxRequest({
          kind: "swap",
          chainId: input.chainId,
          tokenIn: { address: input.tokenIn },
          tokenOut: { address: input.tokenOut },
          fee: input.feeTier,
          account: input.account,
          amountInRaw: input.amountInRaw,
          amountOutMinimum: latest.amountOutMinimum,
          deadline: getSwapDeadline(Date.now()),
        });
      case "wrap":
      case "unwrap":
        return buildNetworkFeeTxRequest({
          kind: input.kind,
          chainId: input.chainId,
          amountInRaw: input.amountInRaw,
        });
    }
  }, []);

  const estimate = useNetworkFeeEstimate(estimateInput, buildRequest);
  const gasPrice = useNetworkFeeGasPrice(chainId, kind !== null);

  // ETH 단가 출처. ETH·WETH 칸이 있으면 그 칸의 단가(같은 WETH 단가 키)를 쓴다.
  const isEthLikeIn = tokenIn !== null && isEthLikeToken(chainId, tokenIn);
  const isEthLikeOut = tokenOut !== null && isEthLikeToken(chainId, tokenOut);
  const ownEthPrice = useTokenUsdPrice(
    chainId,
    kind !== null && !isEthLikeIn && !isEthLikeOut ? NATIVE_ETH_ADDRESS : undefined,
  );
  const ethPrice = isEthLikeIn ? usdPrices.in : isEthLikeOut ? usdPrices.out : ownEthPrice;

  // ETH 잔액 출처. ETH 칸이 있으면 그 칸의 카드 잔액을 쓰고 따로 읽지 않는다(DoD-34).
  const isEthIn = tokenIn !== null && isNativeToken(tokenIn);
  const isEthOut = tokenOut !== null && isNativeToken(tokenOut);
  const ownEthBalance = useNetworkFeeEthBalance(
    chainId,
    kind !== null && account !== undefined && !isEthIn && !isEthOut ? account : null,
  );
  const ethBalance = isEthIn ? balances.in : isEthOut ? balances.out : ownEthBalance;

  const inPrice = usdPrices.in;

  const value = useMemo<NetworkFeeState>(() => {
    if (kind === null || amountInRaw === null || ratioAmountRaw === null) return IDLE;

    // `exact-out`은 실제 보낼 트랜잭션의 value다(V3 최대 지불량, 0x `transaction.value`, wrap 지정 금액, AC-025·029).
    const valueWei = isExactOut
      ? getExactOutputNetworkFeeValueWei({
          kind,
          isEthIn,
          quote: quote.status === "success" ? quote.quote : null,
          amountInMaximum,
          amountOutRaw,
        })
      : getNetworkFeeValueWei({ kind, isEthIn, amountInRaw });

    if (estimate.data !== undefined && gasPrice.data !== undefined) {
      const feeWei = estimate.data.gas * gasPrice.data + (estimate.data.l1Fee ?? 0n);
      const usdMicros = ethPrice.status === "success" ? toUsdMicros(feeWei, ethPrice.price) : null;
      const amountInUsdMicros =
        inPrice.status === "success" ? toUsdMicros(ratioAmountRaw, inPrice.price) : null;
      const { severity, ratioPercent } = getNetworkFeeSeverity({
        feeWei,
        feeUsdMicros: usdMicros,
        amountInRaw: ratioAmountRaw,
        amountInUsdMicros,
        isEthLikeIn,
      });
      return {
        status: "success",
        kind,
        feeWei,
        usdMicros,
        severity,
        ratioPercent,
        ethShortage: isEthShortage({ ethBalance, feeWei, valueWei }),
      };
    }

    const ethShortage = isEthShortage({ ethBalance, feeWei: null, valueWei });
    if (estimate.isError || gasPrice.isError) return { status: "error", kind, ethShortage };
    return { status: "loading", kind, ethShortage };
  }, [
    kind,
    amountInRaw,
    ratioAmountRaw,
    isExactOut,
    quote,
    amountInMaximum,
    amountOutRaw,
    isEthIn,
    isEthLikeIn,
    estimate.data,
    estimate.isError,
    gasPrice.data,
    gasPrice.isError,
    ethPrice,
    inPrice,
    ethBalance,
  ]);

  return (
    <NetworkFeeContext.Provider value={value}>
      <NetworkFeeNoteContext.Provider value={note}>{children}</NetworkFeeNoteContext.Provider>
    </NetworkFeeContext.Provider>
  );
}

// F10 스펙 §4.1 네트워크 수수료 상태.
export function useNetworkFee(): NetworkFeeState {
  const value = useContext(NetworkFeeContext);
  if (!value) throw new Error("useNetworkFee must be used within NetworkFeeProvider");
  return value;
}

// 수수료 행 안내 줄 종류(batch-calls 스펙 §4.3). 주 버튼이 `approve-required`면 `swap-pending`,
// `batch-ready`면 `batch`, 그 밖이나 수수료가 `idle`이면 `null`이다.
export function useNetworkFeeNote(): NetworkFeeNote | null {
  const value = useContext(NetworkFeeNoteContext);
  if (value === undefined)
    throw new Error("useNetworkFeeNote must be used within NetworkFeeProvider");
  return value;
}
