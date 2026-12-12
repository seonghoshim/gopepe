import {
  type Address,
  type Hex,
  createClient,
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  multicall3Abi,
} from "viem";
import { mainnet } from "viem/chains";
import { describe, expect, it } from "vitest";

import type { SupportedChainId } from "@/config/chains";
import type { FeeTier } from "@/config/uniswap-v3";

import { PINNED_TOKENS_BY_CHAIN, type Token } from "@/config/tokens";
import { quoterV2Abi, uniswapV3PoolAbi } from "@/config/uniswap-v3";
import { getExactOutputQuoteContracts, readExactOutputSwapQuote } from "@/lib/read-swap-quote";
import {
  type ExactOutputFeeTierQuoteResult,
  type ExactOutputFeeTierQuoteResults,
  type ExactOutputQuoteRequest,
  type FeeTierQuoteResults,
  type PoolSlot0Results,
  buildExactOutputSwapQuote,
  buildSwapQuote,
  calculatePriceImpactBps,
  getPoolAddress,
  planTradeQuote,
  selectExactOutputFeeTier,
} from "@/lib/swap-quote";
import type { TokenBalanceClient } from "@/lib/token-balances";

// 이 파일은 받는 금액 지정(exact-out) V3 견적의 순수 규칙(견적 계획, 티어 요청·선택·제외, 가격 영향 입력)과
// 읽기 함수의 slot0 실패 처리만 다룬다. 기대값은 스펙·골격 리터럴로 두고 구현 출력에서 베끼지 않는다.
// 읽기 함수의 mock 경계: viem 클라이언트의 EIP-1193 transport만 스텁하고, multicall 인코딩·디코딩과 견적 함수는 실제 코드다.

const CHAIN_ID: SupportedChainId = mainnet.id;

// 방향 표본 주소 쌍. 수치로 TOKEN_LOW < TOKEN_HIGH라 TOKEN_LOW → TOKEN_HIGH는 zeroForOne 참이다.
const TOKEN_LOW: Address = "0xa000000000000000000000000000000000000000";
const TOKEN_HIGH: Address = "0xB000000000000000000000000000000000000000";

// TickMath 상수에서 온 QuoterV2 zeroForOne 방향 한계값(MIN_SQRT_RATIO + 1). 제품 config가 아니라 리터럴이다.
const LIMIT_ZERO_FOR_ONE = 4295128740n;
// 한계값이 아닌 견적 후 가격(유동성 소진 아님).
const NORMAL_SQRT_PRICE_AFTER = 1n << 96n;

// Ethereum 주소 리터럴(Uniswap·Circle 배포 문서). 제품 config로 기대값을 만들지 않는다.
const SPEC_WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const SPEC_USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

const FEES: readonly FeeTier[] = [100, 500, 3000, 10000];

function pinnedOf(symbol: string): Token {
  const token = PINNED_TOKENS_BY_CHAIN[CHAIN_ID].find((candidate) => candidate.symbol === symbol);
  if (!token) throw new Error(`체인 ${CHAIN_ID}의 고정 토큰 ${symbol}가 없다`);
  return token;
}

const lower = (address: string) => address.toLowerCase();

// 표본 표기: bigint는 성공(보낼 양, 한계값이 아닌 견적 후 가격), "revert"는 revert, "exhausted"는 한계값에 닿은 성공.
type TierSample = bigint | "revert" | { exhausted: bigint };

function exactOutQuotesOf(
  samples: readonly [TierSample, TierSample, TierSample, TierSample],
): ExactOutputFeeTierQuoteResults {
  const toResult = (sample: TierSample): ExactOutputFeeTierQuoteResult => {
    if (sample === "revert") return { status: "revert" };
    if (typeof sample === "object") {
      return { status: "ok", amountIn: sample.exhausted, sqrtPriceX96After: LIMIT_ZERO_FOR_ONE };
    }
    return { status: "ok", amountIn: sample, sqrtPriceX96After: NORMAL_SQRT_PRICE_AFTER };
  };
  return {
    100: toResult(samples[0]),
    500: toResult(samples[1]),
    3000: toResult(samples[2]),
    10000: toResult(samples[3]),
  };
}

function slot0Of(prices: readonly [bigint, bigint, bigint, bigint]): PoolSlot0Results {
  return {
    100: { status: "ok", sqrtPriceX96: prices[0] },
    500: { status: "ok", sqrtPriceX96: prices[1] },
    3000: { status: "ok", sqrtPriceX96: prices[2] },
    10000: { status: "ok", sqrtPriceX96: prices[3] },
  };
}

// ─── 읽기 함수용 RPC 스텁 ───────────────────────────────────────────

type SubcallReply = { success: true; returnData: Hex } | { success: false; returnData: Hex };

type ExactOutRpcStubOptions = {
  // 티어별 `quoteExactOutputSingle` 결과(보낼 양). "revert"면 하위 호출 실패.
  quotes: Readonly<Record<FeeTier, bigint | "revert">>;
  // 티어별 풀 `slot0` 결과. "revert"면 하위 호출 실패.
  slot0: Readonly<Record<FeeTier, bigint | "revert">>;
  request: ExactOutputQuoteRequest;
};

// aggregate3 `eth_call`을 디코드해 하위 호출마다 표본 결과를 돌려주는 클라이언트.
// 풀 주소는 요청 토큰 쌍과 티어로 정해지는 CREATE2 주소(제품 연결 인터페이스 `getPoolAddress`)로 구분한다.
function createExactOutRpcClient({ quotes, slot0, request }: ExactOutRpcStubOptions) {
  const ethCalls: { to: string; data: Hex }[] = [];
  const poolFeeByAddress = new Map<string, FeeTier>(
    FEES.map((fee) => [
      lower(
        getPoolAddress({
          chainId: request.chainId,
          tokenA: request.tokenIn,
          tokenB: request.tokenOut,
          fee,
        }),
      ),
      fee,
    ]),
  );

  const replySubcall = (target: Address, callData: Hex): SubcallReply => {
    const poolFee = poolFeeByAddress.get(lower(target));
    if (poolFee !== undefined) {
      decodeFunctionData({ abi: uniswapV3PoolAbi, data: callData });
      const sample = slot0[poolFee];
      if (sample === "revert") return { success: false, returnData: "0x" };
      return {
        success: true,
        returnData: encodeFunctionResult({
          abi: uniswapV3PoolAbi,
          functionName: "slot0",
          result: [sample, 0, 0, 1, 1, 0, true],
        }),
      };
    }
    const decoded = decodeFunctionData({ abi: quoterV2Abi, data: callData });
    if (decoded.functionName !== "quoteExactOutputSingle") {
      throw new Error(`스텁: 예상하지 않은 하위 호출 ${decoded.functionName}`);
    }
    const fee = decoded.args[0].fee as FeeTier;
    const sample = quotes[fee];
    if (sample === "revert") return { success: false, returnData: "0x" };
    return {
      success: true,
      returnData: encodeFunctionResult({
        abi: quoterV2Abi,
        functionName: "quoteExactOutputSingle",
        result: [sample, NORMAL_SQRT_PRICE_AFTER, 1, 100_000n],
      }),
    };
  };

  const client = createClient({
    chain: mainnet,
    transport: custom({
      async request({ method, params }: { method: string; params?: unknown }) {
        if (method === "eth_chainId") return "0x1";
        if (method !== "eth_call") throw new Error(`스텁: 예상하지 않은 RPC ${method}`);
        const [call] = params as [{ to: string; data: Hex }];
        ethCalls.push(call);
        const decoded = decodeFunctionData({ abi: multicall3Abi, data: call.data });
        if (decoded.functionName !== "aggregate3") {
          throw new Error(`스텁: 예상하지 않은 multicall 함수 ${decoded.functionName}`);
        }
        const replies = decoded.args[0].map((subcall) =>
          replySubcall(subcall.target, subcall.callData),
        );
        return encodeFunctionResult({
          abi: multicall3Abi,
          functionName: "aggregate3",
          result: replies,
        });
      },
    }),
  }) as unknown as TokenBalanceClient;

  return { client, ethCalls };
}

describe("받는 금액 지정 V3 견적 — 지정 받는 금액을 가장 적게 보내는 수수료 티어로 채운다", () => {
  /**
   * @spec AC-018
   * @ac AC-018
   * @given exact-out planTradeQuote 입력 ① amountOutRaw null ② amountOutRaw 0n ③ tokenIn 또는 tokenOut 없음(amountOutRaw 1000000)
   * @when planTradeQuote를 호출한다
   * @then 세 표본 모두 status가 idle이다
   */
  it("[AC-018] 지정 받는 금액이 없거나 0이면 exact-out 견적 계획은 idle이다", () => {
    const weth = pinnedOf("WETH");
    const usdc = pinnedOf("USDC");
    const samples: [string, Token | null, Token | null, bigint | null][] = [
      ["① amountOutRaw null", weth, usdc, null],
      ["② amountOutRaw 0n", weth, usdc, 0n],
      ["③ tokenIn 없음", null, usdc, 1_000_000n],
      ["③ tokenOut 없음", weth, null, 1_000_000n],
    ];

    for (const [label, tokenIn, tokenOut, amountOutRaw] of samples) {
      const plan = planTradeQuote({
        chainId: CHAIN_ID,
        tokenIn,
        tokenOut,
        tradeType: "exact-out",
        // 보내는 칸 금액이 있어도 exact-out 판정에 쓰지 않는다.
        amountInRaw: 5_000n,
        amountOutRaw,
      });

      expect(plan.status, label).toBe("idle");
    }
  });

  /**
   * @spec AC-026
   * @ac AC-026
   * @given exact-out, amountOutRaw 1000 ① ETH→WETH ② WETH→ETH
   * @when planTradeQuote를 호출한다
   * @then 두 표본 모두 status가 wrap이고 amountOut이 1000n이다
   */
  it("[AC-026] ETH와 WETH이면 exact-out 견적 계획은 wrap이고 금액은 지정 받는 금액이다", () => {
    const eth = pinnedOf("ETH");
    const weth = pinnedOf("WETH");
    // 입력 전제: 고정 WETH가 Ethereum WETH 주소다.
    expect(lower(weth.address)).toBe(lower(SPEC_WETH));

    for (const [label, tokenIn, tokenOut] of [
      ["① ETH→WETH", eth, weth],
      ["② WETH→ETH", weth, eth],
    ] as const) {
      const plan = planTradeQuote({
        chainId: CHAIN_ID,
        tokenIn,
        tokenOut,
        tradeType: "exact-out",
        amountInRaw: null,
        amountOutRaw: 1000n,
      });

      expect(plan, label).toEqual({ status: "wrap", amountOut: 1000n });
    }
  });

  /**
   * @spec AC-008
   * @ac AC-008
   * @given 지정 받는 금액 1000000(USDC raw), 보내는 토큰 WETH, 받는 토큰 USDC
   * @when exact-out V3 견적 요청 계획을 만든다
   * @then 요청이 100·500·3000·10000 티어 4개이고 각 요청의 함수가 quoteExactOutputSingle, amount가 1000000, tokenIn·tokenOut이 WETH·USDC다
   */
  it("[AC-008] 4개 수수료 티어 각각에 지정 받는 금액으로 quoteExactOutputSingle 요청을 만든다", () => {
    const weth = pinnedOf("WETH");
    const usdc = pinnedOf("USDC");
    expect(lower(usdc.address)).toBe(lower(SPEC_USDC));

    const plan = planTradeQuote({
      chainId: CHAIN_ID,
      tokenIn: weth,
      tokenOut: usdc,
      tradeType: "exact-out",
      amountInRaw: null,
      amountOutRaw: 1_000_000n,
    });
    if (plan.status !== "quote-exact-out") {
      throw new Error(`견적 계획이 quote-exact-out이 아니다: ${plan.status}`);
    }

    const contracts = getExactOutputQuoteContracts(plan.request);

    expect(contracts.map((contract) => contract.args[0].fee)).toEqual([100, 500, 3000, 10000]);
    for (const contract of contracts) {
      const [params] = contract.args;
      const label = `티어 ${params.fee}`;
      expect(contract.functionName, label).toBe("quoteExactOutputSingle");
      expect(params.amount, label).toBe(1_000_000n);
      expect(lower(params.tokenIn), label).toBe(lower(SPEC_WETH));
      expect(lower(params.tokenOut), label).toBe(lower(SPEC_USDC));
    }
  });

  /**
   * @spec AC-008
   * @ac AC-008
   * @given 4개 티어 응답 amountIn이 서로 다르고 3000 티어가 가장 작다
   * @when 티어를 고른다
   * @then 선택 티어가 3000이고 예상 보낼 양이 그 티어 amountIn이다
   */
  it("[AC-008] 성공한 티어 중 amountIn이 가장 작은 티어를 고른다", () => {
    const selected = selectExactOutputFeeTier({
      tokenIn: TOKEN_LOW,
      tokenOut: TOKEN_HIGH,
      quotes: exactOutQuotesOf([1_200n, 1_100n, 1_050n, 1_300n]),
    });

    expect(selected).toEqual({ fee: 3000, amountIn: 1_050n });
  });

  /**
   * @spec AC-008
   * @ac AC-008
   * @given 500과 3000 티어의 amountIn이 같고 가장 작다
   * @when 티어를 고른다
   * @then 선택 티어가 500이다
   */
  it("[AC-008] amountIn이 같으면 낮은 수수료 티어를 고른다", () => {
    const selected = selectExactOutputFeeTier({
      tokenIn: TOKEN_LOW,
      tokenOut: TOKEN_HIGH,
      quotes: exactOutQuotesOf([1_200n, 1_000n, 1_000n, 1_300n]),
    });

    expect(selected?.fee).toBe(500);
    expect(selected?.amountIn).toBe(1_000n);
  });

  /**
   * @spec AC-008
   * @ac AC-008
   * @given 100 티어 revert, 500 티어 amountIn 0, 3000 티어는 amountIn이 가장 작은 성공 응답이지만 sqrtPriceX96After가 isLiquidityExhausted로 판정되는 값, 10000 티어는 정상(amountIn이 3000 티어보다 큼)
   * @when 티어를 고른다
   * @then 선택 티어가 10000이다
   */
  it("[AC-008] revert, amountIn 0 이하, 유동성 소진 티어는 후보에서 뺀다", () => {
    const selected = selectExactOutputFeeTier({
      tokenIn: TOKEN_LOW,
      tokenOut: TOKEN_HIGH,
      quotes: exactOutQuotesOf(["revert", 0n, { exhausted: 900n }, 2_000n]),
    });

    expect(selected).toEqual({ fee: 10000, amountIn: 2_000n });
  });

  /**
   * @spec AC-008 EC-01
   * @ac AC-008
   * @given 4개 티어 모두 revert 또는 amountIn 0
   * @when 티어를 고른다
   * @then V3 결과 상태가 no-route이고 예상 보낼 양이 없다
   */
  it("[AC-008] 후보가 없으면 V3 결과는 no-route다", () => {
    const samples: [string, ExactOutputFeeTierQuoteResults][] = [
      ["모두 revert", exactOutQuotesOf(["revert", "revert", "revert", "revert"])],
      ["모두 amountIn 0", exactOutQuotesOf([0n, 0n, 0n, 0n])],
      ["revert와 amountIn 0 섞임", exactOutQuotesOf(["revert", 0n, "revert", 0n])],
    ];
    const q96 = 1n << 96n;

    for (const [label, quotes] of samples) {
      expect(
        selectExactOutputFeeTier({ tokenIn: TOKEN_LOW, tokenOut: TOKEN_HIGH, quotes }),
        label,
      ).toBeNull();

      const result = buildExactOutputSwapQuote({
        tokenIn: TOKEN_LOW,
        tokenOut: TOKEN_HIGH,
        amountOut: 1_000_000n,
        quotes,
        slot0: slot0Of([q96, q96, q96, q96]),
      });

      expect(result, label).toEqual({ status: "no-route", quote: null });
    }
  });

  /**
   * @spec AC-016
   * @ac AC-016
   * @given 선택 티어 amountIn, 지정 받는 금액, slot0 sqrtPriceX96이 정해진 V3 결과
   * @when 가격 영향을 계산한다
   * @then 결과가 같은 amountIn을 보내는 금액, 지정 받는 금액을 받는 금액으로 넣은 exact-in 계산 결과와 같다
   */
  it("[AC-016] 가격 영향 계산에 예상 보낼 양을 보내는 금액으로 넣는다", () => {
    // 지정 받는 금액 3980000, 3000 티어가 가장 적게 보낸다(1000000). 3000 티어 풀 slot0 sqrtPriceX96 = 2^97
    // (slot0 가격으로 받을 양 = 보내는 양 × 4). 다른 티어 풀은 가격을 달리 둬 선택 티어 slot0을 쓰는지 구분한다.
    const amountOut = 3_980_000n;
    const selectedAmountIn = 1_000_000n;
    const q96 = 1n << 96n;
    const slot0 = slot0Of([q96, 3n * q96, 1n << 97n, 1n << 98n]);

    const result = buildExactOutputSwapQuote({
      tokenIn: TOKEN_LOW,
      tokenOut: TOKEN_HIGH,
      amountOut,
      quotes: exactOutQuotesOf([1_100_000n, 1_200_000n, selectedAmountIn, 1_300_000n]),
      slot0,
    });
    if (result.status !== "success") throw new Error(`견적이 success가 아니다: ${result.status}`);

    expect(result.quote.fee).toBe(3000);
    expect(result.quote.amountIn).toBe(selectedAmountIn);
    expect(result.quote.amountOut).toBe(amountOut);

    // 같은 입력의 exact-in 계산: 보내는 금액 = 예상 보낼 양, 3000 티어 수령량 = 지정 받는 금액.
    const exactInQuotes: FeeTierQuoteResults = {
      100: { status: "revert" },
      500: { status: "revert" },
      3000: { status: "ok", amountOut, sqrtPriceX96After: NORMAL_SQRT_PRICE_AFTER },
      10000: { status: "revert" },
    };
    const exactIn = buildSwapQuote({
      tokenIn: TOKEN_LOW,
      tokenOut: TOKEN_HIGH,
      amountIn: selectedAmountIn,
      quotes: exactInQuotes,
      slot0,
    });
    if (exactIn.status !== "success") throw new Error("exact-in 비교 견적이 success가 아니다");

    expect(result.quote.priceImpactBps).toBe(exactIn.quote.priceImpactBps);
    expect(result.quote.priceImpactBps).toBe(
      calculatePriceImpactBps({
        tokenIn: TOKEN_LOW,
        tokenOut: TOKEN_HIGH,
        sqrtPriceX96: 1n << 97n,
        fee: 3000,
        amountIn: selectedAmountIn,
        amountOut,
      }),
    );
    // 스펙 F3 DoD-16 식: (1000000 × 4 − 3980000) / (1000000 × 4) × 10000 − 3000 / 100 = 50 − 30 = 20.
    expect(result.quote.priceImpactBps).toBeCloseTo(20, 6);
  });

  /**
   * @spec AC-016
   * @ac AC-016
   * @given 선택 티어 quoteExactOutputSingle은 성공했고 그 풀의 slot0 읽기가 실패한다(F3 EC-16 근거)
   * @when exact-out V3 견적을 읽는다
   * @then 견적 읽기 함수가 throw하고 결과를 돌려주지 않는다
   */
  it("[AC-016] slot0 읽기에 실패하면 읽기 함수가 throw한다", async () => {
    const request: ExactOutputQuoteRequest = {
      chainId: CHAIN_ID,
      tokenIn: TOKEN_LOW,
      tokenOut: TOKEN_HIGH,
      amountOut: 1_000_000n,
      zeroForOne: true,
    };
    const q96 = 1n << 96n;
    // 3000 티어가 가장 적게 보내는 선택 티어다.
    const quotes = { 100: 1_200n, 500: 1_100n, 3000: 1_000n, 10000: 1_300n } as const;

    // 대조: slot0이 모두 성공하면 같은 응답으로 3000 티어 success를 돌려준다.
    const control = createExactOutRpcClient({
      request,
      quotes,
      slot0: { 100: q96, 500: q96, 3000: q96, 10000: q96 },
    });
    const controlResult = await readExactOutputSwapQuote(control.client, request);
    expect(controlResult.status).toBe("success");
    expect(controlResult.quote?.fee).toBe(3000);
    expect(controlResult.quote?.amountIn).toBe(1_000n);

    const failing = createExactOutRpcClient({
      request,
      quotes,
      slot0: { 100: q96, 500: q96, 3000: "revert", 10000: q96 },
    });

    let returned: unknown = undefined;
    await expect(
      (async () => {
        returned = await readExactOutputSwapQuote(failing.client, request);
      })(),
    ).rejects.toThrow(Error);
    expect(returned).toBeUndefined();
    // 요청은 aggregate3 eth_call 한 번이었다.
    expect(failing.ethCalls).toHaveLength(1);
  });
});
