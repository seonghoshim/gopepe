import type { Address, Hex } from "viem";

import { type Page, expect } from "@playwright/test";
import {
  BaseError,
  ContractFunctionRevertedError,
  ExecutionRevertedError,
  createPublicClient,
  encodeFunctionData,
  formatUnits,
  http,
  parseAbi,
} from "viem";
import { mainnet } from "viem/chains";

import { E2E_ANVIL_PORT } from "../../config/e2e";
import {
  DIRECT_QUOTE_FEE_TIERS,
  type DirectQuoteFeeTier,
  QUOTER_V2_ADDRESS,
  QUOTE_WARM_UP_TIMEOUT_MS,
} from "./anvil";
import { chainSelect, connectWithMock, openApp } from "./app";
import { amountInput, selectToken } from "./swap-form";
import { type ExpectedTransaction, ZEROX_ALLOWANCE_HOLDER } from "./zerox";

// exact-output E2E 보조(Phase 5).
// 경계: 러너→anvil 직접 견적(QuoterV2 `quoteExactOutputSingle`, 기대값·예열용)과 화면 조작. 브라우저 요청은 가로채지 않는다.
// 기대값은 제품 config를 거치지 않는 리터럴·러너 계산이다.

const ANVIL_URL = `http://127.0.0.1:${E2E_ANVIL_PORT}`;

// 예열을 겸하므로 cold 포크의 첫 견적 시간을 덮는다(`anvil.ts` QUOTE_WARM_UP_TIMEOUT_MS와 같은 근거).
const anvilExactOutputClient = createPublicClient({
  chain: mainnet,
  transport: http(ANVIL_URL, { timeout: QUOTE_WARM_UP_TIMEOUT_MS - 20_000, retryCount: 0 }),
});

// 출처: Uniswap v3-periphery `IQuoterV2.quoteExactOutputSingle`.
const quoterV2ExactOutputAbi = parseAbi([
  "struct QuoteExactOutputSingleParams { address tokenIn; address tokenOut; uint256 amount; uint24 fee; uint160 sqrtPriceLimitX96; }",
  "function quoteExactOutputSingle(QuoteExactOutputSingleParams params) returns (uint256 amountIn, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);

function isRevert(error: unknown): boolean {
  return (
    error instanceof BaseError &&
    error.walk(
      (cause) =>
        cause instanceof ContractFunctionRevertedError || cause instanceof ExecutionRevertedError,
    ) !== null
  );
}

export type DirectExactOutputTierQuote = { fee: DirectQuoteFeeTier; amountIn: bigint };

// 러너가 anvil의 QuoterV2 `quoteExactOutputSingle`을 수수료 티어마다 직접 호출해 성공한 티어의 필요 입력량을 돌려준다.
// 앱 요청과 분리된 기대값용이며, 같은 풀 상태를 포크에 올리는 예열도 겸한다. revert 티어는 빼고, 그 밖의 실패는 던진다.
export async function quoteExactOutputEachTierDirectly(
  tokenIn: Address,
  tokenOut: Address,
  amountOut: bigint,
): Promise<DirectExactOutputTierQuote[]> {
  const results = await Promise.all(
    DIRECT_QUOTE_FEE_TIERS.map(async (fee): Promise<DirectExactOutputTierQuote | null> => {
      try {
        const { result } = await anvilExactOutputClient.simulateContract({
          address: QUOTER_V2_ADDRESS,
          abi: quoterV2ExactOutputAbi,
          functionName: "quoteExactOutputSingle",
          args: [{ tokenIn, tokenOut, amount: amountOut, fee, sqrtPriceLimitX96: 0n }],
        });
        return { fee, amountIn: result[0] };
      } catch (error) {
        if (isRevert(error)) return null;
        throw error;
      }
    }),
  );
  return results.filter((quote): quote is DirectExactOutputTierQuote => quote !== null);
}

// 성공한 티어 중 가장 적은 필요 입력량. 성공 티어가 없으면 실패로 단정한다.
export async function readMinimumExactOutputAmountIn(
  tokenIn: Address,
  tokenOut: Address,
  amountOut: bigint,
): Promise<bigint> {
  const quotes = await quoteExactOutputEachTierDirectly(tokenIn, tokenOut, amountOut);
  expect(quotes.length, "러너 quoteExactOutputSingle 성공 티어 수").toBeGreaterThan(0);
  return quotes
    .map((quote) => quote.amountIn)
    .reduce((min, amountIn) => (amountIn < min ? amountIn : min));
}

// ─── 0x 기대값 ─────────────────────────────────────────────────────

const fakeSwapAbi = parseAbi([
  "function fakeSwap(address sellToken,uint256 sellAmount,address buyToken,uint256 buyAmount) payable",
]);

// 스텁 규칙이 받는 금액 지정 `/quote` 응답에 싣는 `transaction`을 러너 쪽에서 독립적으로 계산한다
// (`zerox-stub-server.ts` 받는 금액 지정 규칙: fakeSwap(sellToken, 규칙 sellAmount, buyToken, 쿼리 buyAmount),
// ETH 보내기면 value = sellAmount, 아니면 0).
export function expectedExactOutputZeroExTransaction(params: {
  sellToken: Address;
  sellAmount: bigint;
  buyToken: Address;
  buyAmount: bigint;
  nativeIn: boolean;
}): ExpectedTransaction {
  const data: Hex = encodeFunctionData({
    abi: fakeSwapAbi,
    functionName: "fakeSwap",
    args: [params.sellToken, params.sellAmount, params.buyToken, params.buyAmount],
  });
  return {
    to: ZEROX_ALLOWANCE_HOLDER,
    data,
    value: params.nativeIn ? params.sellAmount : 0n,
  };
}

// ─── 화면 ──────────────────────────────────────────────────────────

// 앱을 열고 mock 커넥터로 연결한 뒤 두 칸의 토큰을 목록에서 고르고 받는 칸에 금액을 입력한다. 선택 체인은 Ethereum이다.
export async function enterExactOutputSwap(
  page: Page,
  params: { tokenIn: Address; tokenOut: Address; amountOutRaw: bigint; decimalsOut: number },
): Promise<void> {
  await openApp(page);
  await connectWithMock(page);
  await expect(chainSelect(page)).toHaveAttribute("data-selected-chain-id", String(mainnet.id));

  await selectToken(page, "in", params.tokenIn);
  await selectToken(page, "out", params.tokenOut);

  const amount = formatUnits(params.amountOutRaw, params.decimalsOut);
  await amountInput(page, "out").fill(amount);
  await expect(amountInput(page, "out")).toHaveValue(amount);
}

// 금액 칸의 선택 범위와 값 길이.
export async function readAmountInputSelection(
  page: Page,
  side: "in" | "out",
): Promise<{ start: number | null; end: number | null; length: number }> {
  return amountInput(page, side).evaluate((element) => {
    const input = element as HTMLInputElement;
    return { start: input.selectionStart, end: input.selectionEnd, length: input.value.length };
  });
}
