import { type Address, maxUint256 } from "viem";

import type { SupportedChainId } from "@/config/chains";
import type { BatchCall } from "@/lib/batch-calls";
import type { ZeroExTransaction } from "@/lib/swap-quote";

import {
  type ApproveRequest,
  encodeApproveCalldata,
  getApproveAmount,
} from "@/lib/swap-transaction";

// ─── approve ───────────────────────────────────────────────────────

export type ZeroExApproveParams = {
  chainId: SupportedChainId;
  // 보내는 토큰(ERC-20) 주소.
  token: Address;
  // 0x 응답 `allowanceTarget`(검증된 허용 목록 주소).
  allowanceTarget: Address;
  // 현재 `allowanceTarget` 대상 allowance.
  allowance: bigint;
  amountInRaw: bigint;
};

/**
 * 0x 경로 approve 요청. spender는 `allowanceTarget`이고 금액은 기존 규칙(`getApproveAmount`)이다.
 * 초기화 대상 토큰에서 0 < allowance < 보내는 금액이면 `0n`, 그 밖에는 `maxUint256`이다(DoD-18).
 */
export function buildZeroExApproveRequest({
  chainId,
  token,
  allowanceTarget,
  allowance,
  amountInRaw,
}: ZeroExApproveParams): ApproveRequest {
  return {
    to: token,
    spender: allowanceTarget,
    amount: getApproveAmount({ chainId, token, allowance, amountInRaw }),
  };
}

// ─── swap ──────────────────────────────────────────────────────────

// 0x 스왑 전송 요청. 응답 `transaction`의 to·data·value만 그대로 싣는다(DoD-19).
export type ZeroExSwapRequest = ZeroExTransaction;

/**
 * 0x 스왑 전송 요청. 클릭 시점 견적의 `transaction` to·data·value 그대로다(DoD-19).
 */
export function buildZeroExSwapRequest(transaction: ZeroExTransaction): ZeroExSwapRequest {
  return { to: transaction.to, data: transaction.data, value: transaction.value };
}

// ─── 배치 calls ────────────────────────────────────────────────────

export type ZeroExBatchCallsParams = ZeroExApproveParams & {
  transaction: ZeroExTransaction;
};

/**
 * 0x 경로 배치 `calls`(DoD-21). approve는 `buildZeroExApproveRequest`와 같은 규칙이다.
 * - 0 초기화 대상 토큰이고 0 < allowance < 보내는 금액: [`approve(allowanceTarget, 0)`, `approve(allowanceTarget, maxUint256)`, 0x transaction]
 * - 그 밖: [`approve(allowanceTarget, maxUint256)`, 0x transaction]
 */
export function buildZeroExBatchCalls({
  transaction,
  ...approveParams
}: ZeroExBatchCallsParams): BatchCall[] {
  const approve = buildZeroExApproveRequest(approveParams);
  const calls: BatchCall[] = [];
  // `getApproveAmount`가 0을 고르는 경우가 초기화 대상의 부분 allowance다.
  if (approve.amount === 0n) {
    calls.push({ to: approve.to, data: encodeApproveCalldata(approve) });
  }
  calls.push({
    to: approve.to,
    data: encodeApproveCalldata({ spender: approve.spender, amount: maxUint256 }),
  });

  const swap = buildZeroExSwapRequest(transaction);
  calls.push({ to: swap.to, data: swap.data, value: swap.value });
  return calls;
}
