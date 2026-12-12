"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";

import type { SupportedChainId } from "@/config/chains";
import type { Token } from "@/config/tokens";
import type { SlippageBps } from "@/lib/slippage";

import { SWAP_QUOTE_REFETCH_INTERVAL_MS } from "@/hooks/use-swap-quote-read";
import { useWalletRestore } from "@/hooks/use-wallet-restore";
import { type ZeroExReadResult, readZeroExQuote } from "@/lib/read-zerox-quote";
import {
  type ZeroExAnyQuoteRequest,
  buildZeroExBuyQuoteRequest,
  buildZeroExQuoteRequest,
  isZeroExBuyQuoteRequest,
} from "@/lib/zerox-quote";

export const ZEROX_QUOTE_QUERY_KEY = "zerox-quote";

export type ZeroExQuoteReadInput = {
  // 입력이 바뀔 때마다 올라가는 값. 이전 입력의 늦은 응답이 다른 키에만 쌓이게 한다(EC-3).
  revision: number;
  chainId: SupportedChainId;
  // 치환 전 선택 토큰(ETH는 ETH 주소 그대로). 0x 요청에서는 0x ETH 표기로 바꾼다.
  tokenIn: Pick<Token, "address">;
  tokenOut: Pick<Token, "address">;
  // F4 슬리피지. `slippagePpm`으로 바꿔 싣는다(DoD-8).
  slippageBps: SlippageBps;
} & (
  | {
      // 보내는 금액 지정. 생략하면 `exact-in`이다.
      tradeType?: "exact-in";
      amountInRaw: bigint;
    }
  | {
      // 받는 금액 지정. `buyAmount`로 요청한다(exact-output 스펙 AC-009).
      tradeType: "exact-out";
      amountOutRaw: bigint;
    }
);

export type ZeroExQuoteReadResult = {
  // 이 입력(키)으로 읽은 마지막 결과. 다시 읽는 중이어도 남는다.
  data: ZeroExReadResult | undefined;
  // 취소 밖의 예기치 않은 throw. 읽기 실패는 `data`의 `unavailable`·`no-key`로 온다.
  isError: boolean;
  // 이번 렌더의 0x 요청. 비활성(입력 없음·`enabled` 거짓·지갑 복원 중)이면 `null`이다.
  // 받는 금액 지정이면 `ZeroExBuyQuoteRequest`다(`isZeroExBuyQuoteRequest`로 나눈다).
  request: ZeroExAnyQuoteRequest | null;
};

/**
 * 0x 견적 조회. 지갑 복원 중에는 읽지 않고(DoD-30), 연결이면 `/quote`(`taker` = 연결 계정, DoD-1),
 * 미연결이면 `/price`를 읽는다(DoD-4). `input`이 없거나 `enabled`가 거짓이면 읽지 않는다.
 * 실패해도 다시 시도하지 않고 V3와 같은 15초 주기(탭이 숨겨진 동안 제외, DoD-5·6)와 창 포커스 복귀(DoD-29)에 다시 읽는다.
 *
 * `tradeType`이 `exact-out`이면 `buyAmount`(지정 받는 금액)로 요청하고, 키의 보내는 금액 자리에 `buy:${buyAmount}`를 둔다.
 * 주기·포커스·복원 규칙은 같다(exact-output 스펙 AC-009·012).
 *
 * 주기 타이머와 포커스 리스너가 호출마다 생기므로 한 번만 호출한다.
 */
export function useZeroExQuoteRead(
  input: ZeroExQuoteReadInput | null,
  enabled: boolean,
): ZeroExQuoteReadResult {
  const wallet = useWalletRestore();
  const restoring = wallet.status === "restoring";
  const active = input !== null && enabled && !restoring;

  const taker = wallet.status === "connected" ? (wallet.address ?? null) : null;
  let request: ZeroExAnyQuoteRequest | null = null;
  if (input !== null && active) {
    request =
      input.tradeType === "exact-out"
        ? buildZeroExBuyQuoteRequest({
            chainId: input.chainId,
            tokenIn: input.tokenIn,
            tokenOut: input.tokenOut,
            amountOutRaw: input.amountOutRaw,
            slippageBps: input.slippageBps,
            taker,
          })
        : buildZeroExQuoteRequest({
            chainId: input.chainId,
            tokenIn: input.tokenIn,
            tokenOut: input.tokenOut,
            amountInRaw: input.amountInRaw,
            slippageBps: input.slippageBps,
            taker,
          });
  }

  // queryKey에는 bigint를 넣지 않는다(기본 해시가 JSON 직렬화다).
  const queryKey =
    input !== null && request !== null
      ? [
          ZEROX_QUOTE_QUERY_KEY,
          input.revision,
          request.chainId,
          request.endpoint,
          request.sellToken.toLowerCase(),
          request.buyToken.toLowerCase(),
          isZeroExBuyQuoteRequest(request)
            ? `buy:${request.buyAmount.toString()}`
            : request.sellAmount.toString(),
          request.slippagePpm,
          request.taker === null ? null : request.taker.toLowerCase(),
        ]
      : [ZEROX_QUOTE_QUERY_KEY, null];

  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => {
      if (!request) throw new Error("zerox quote query is disabled");
      return readZeroExQuote(request, signal);
    },
    enabled: active,
    // 지난 입력의 결과는 다시 쓰지 않는다(키에 revision이 있다).
    gcTime: 0,
    // 실패하면 다시 시도하지 않고 다음 주기에 읽는다.
    retry: false,
    refetchInterval: SWAP_QUOTE_REFETCH_INTERVAL_MS,
    refetchIntervalInBackground: false,
    // 포커스 복귀는 아래 window `focus` 리스너 하나로만 처리한다.
    refetchOnWindowFocus: false,
  });

  const { refetch } = query;

  useEffect(() => {
    if (!active) return;
    const onFocus = () => {
      // 이미 읽는 중이면 그 요청을 그대로 쓴다.
      void refetch({ cancelRefetch: false });
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [active, refetch]);

  if (!active) return { data: undefined, isError: false, request: null };
  return { data: query.data, isError: query.isError, request };
}
