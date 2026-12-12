import { type Address, type Hex, decodeFunctionData, maxUint256, parseAbi } from "viem";
import { describe, expect, it } from "vitest";

import type { SwapQuote, V3SwapQuote, ZeroExSwapQuote, ZeroExTransaction } from "@/lib/swap-quote";

import { PINNED_TOKENS_BY_CHAIN, type Token } from "@/config/tokens";
import { buildExactOutputBatchCalls } from "@/lib/batch-calls";
import {
  buildNetworkFeeTxRequest,
  buildZeroExNetworkFeeTxRequest,
  getExactOutputNetworkFeeValueWei,
} from "@/lib/network-fee";
import { planTradeQuote } from "@/lib/swap-quote";
import {
  buildExactOutputSwapTransactionRequest,
  buildUnwrapRequest,
  buildWrapRequest,
  encodeSwapTransactionCalldata,
  encodeWethCalldata,
} from "@/lib/swap-transaction";
import { buildZeroExSwapRequest } from "@/lib/zerox-transaction";

// 받는 금액 지정(exact-out) 트랜잭션 요청·배치·수수료 추정 요청·valueWei의 순수 규칙만 다룬다.
// 판정 방법: 정적 입력으로 요청을 만들고 calldata를 테스트 쪽 ABI 리터럴로 viem `decodeFunctionData` 디코드해
// 스펙 리터럴(주소·금액·호출 순서)과 비교한다. 기대값은 구현 출력에서 베끼지 않는다.
// mock 경계: 없음(순수 함수와 정적 표본만 쓴다). 실제 체인 실행은 포크 테스트가 맡는다.

const CHAIN_ID = 1;
// Ethereum 메인넷 주소 리터럴(Uniswap SwapRouter02, WETH9).
const SWAP_ROUTER02: Address = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";
const WETH9: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
// SwapRouter02 `Constants.ADDRESS_THIS`.
const ROUTER_SELF: Address = "0x0000000000000000000000000000000000000002";
const ACCOUNT: Address = "0x00000000000000000000000000000000000A11cE";

const AMOUNT_OUT = 2_000_000_000n;
const AMOUNT_IN_MAXIMUM = 1_005_000_000_000_000_000n;
const DEADLINE = 1_900_000_000n;

// 테스트 쪽 ABI 리터럴(SwapRouter02 IV3SwapRouter·IMulticallExtended·IPeripheryPayments, ERC-20, WETH9).
const routerAbi = parseAbi([
  "function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)",
  "function exactOutputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountOut, uint256 amountInMaximum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountIn)",
  "function refundETH() payable",
  "function unwrapWETH9(uint256 amountMinimum, address recipient) payable",
]);
const erc20Abi = parseAbi(["function approve(address spender, uint256 amount) returns (bool)"]);
const wethAbi = parseAbi(["function deposit() payable", "function withdraw(uint256 wad)"]);

function pinned(symbol: "ETH" | "WETH" | "USDC" | "USDT" | "DAI"): Token {
  const token = PINNED_TOKENS_BY_CHAIN[CHAIN_ID].find((candidate) => candidate.symbol === symbol);
  if (!token) throw new Error(`체인 ${CHAIN_ID}의 고정 토큰 ${symbol}가 없다`);
  return token;
}

function same(a: Address, b: Address): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

type DecodedCall = { functionName: string; args: readonly unknown[] | undefined };

// multicall(deadline, data[])를 디코드하고 내부 호출을 순서대로 디코드한다.
function decodeMulticall(data: Hex): { deadline: bigint; calls: DecodedCall[] } {
  const outer = decodeFunctionData({ abi: routerAbi, data });
  expect(outer.functionName).toBe("multicall");
  const [deadline, inner] = outer.args as readonly [bigint, readonly Hex[]];
  return {
    deadline,
    calls: inner.map((call) => {
      const decoded = decodeFunctionData({ abi: routerAbi, data: call });
      return { functionName: decoded.functionName, args: decoded.args };
    }),
  };
}

type ExactOutputSingleArgs = {
  tokenIn: Address;
  tokenOut: Address;
  fee: number;
  recipient: Address;
  amountOut: bigint;
  amountInMaximum: bigint;
  sqrtPriceLimitX96: bigint;
};

function exactOutputSingleArgs(call: DecodedCall | undefined): ExactOutputSingleArgs {
  if (call === undefined) throw new Error("exactOutputSingle 호출이 없다");
  expect(call.functionName).toBe("exactOutputSingle");
  return (call.args as readonly [ExactOutputSingleArgs])[0];
}

function v3Request(tokenIn: Token, tokenOut: Token) {
  return {
    chainId: CHAIN_ID,
    tokenIn,
    tokenOut,
    fee: 500,
    account: ACCOUNT,
    amountOut: AMOUNT_OUT,
    amountInMaximum: AMOUNT_IN_MAXIMUM,
    deadline: DEADLINE,
  } as const;
}

const ZEROX_TRANSACTION: ZeroExTransaction = {
  to: "0x0000000000001fF3684f28c67538d4D072C22734",
  data: "0x2213bc0b00000000000000000000000000000000000000000000000000000000000000aa",
  value: 1_010n,
};

function zeroExQuote(transaction: ZeroExTransaction | undefined): ZeroExSwapQuote {
  return {
    source: "0x",
    amountOut: AMOUNT_OUT,
    minBuyAmount: AMOUNT_OUT,
    fills: [],
    tokens: [],
    allowanceTarget: null,
    ...(transaction === undefined ? {} : { transaction }),
    priceImpactBps: null,
    amountIn: 990n,
    amountInMaximum: 1_000n,
  };
}

describe("받는 금액 지정 트랜잭션 — exactOutputSingle과 ETH 정산 호출을 최대 지불량 기준으로 만든다", () => {
  /**
   * @spec AC-021
   * @ac AC-021
   * @given WETH→USDC exact-out, 지정 받는 금액, 최대 지불량, 수수료 티어 500, deadline
   * @when 트랜잭션 요청을 만들고 calldata를 decode한다
   * @then multicall deadline이 입력과 같고 내부 호출이 exactOutputSingle 하나이며 amountOut·amountInMaximum·fee·recipient(계정)·sqrtPriceLimitX96=0이고 value가 0이다
   */
  it("[AC-021] ERC-20 V3 요청은 multicall(deadline)에 exactOutputSingle 하나를 담는다", () => {
    const usdc = pinned("USDC");
    const request = buildExactOutputSwapTransactionRequest(v3Request(pinned("WETH"), usdc));

    expect(same(request.to, SWAP_ROUTER02), "to").toBe(true);
    expect(request.value ?? 0n, "value").toBe(0n);

    const { deadline, calls } = decodeMulticall(encodeSwapTransactionCalldata(request));
    expect(deadline, "deadline").toBe(DEADLINE);
    expect(
      calls.map((call) => call.functionName),
      "내부 호출",
    ).toEqual(["exactOutputSingle"]);

    const params = exactOutputSingleArgs(calls[0]);
    expect(same(params.tokenIn, WETH9), "tokenIn").toBe(true);
    expect(same(params.tokenOut, usdc.address), "tokenOut").toBe(true);
    expect(params.fee, "fee").toBe(500);
    expect(same(params.recipient, ACCOUNT), "recipient").toBe(true);
    expect(params.amountOut, "amountOut").toBe(AMOUNT_OUT);
    expect(params.amountInMaximum, "amountInMaximum").toBe(AMOUNT_IN_MAXIMUM);
    expect(params.sqrtPriceLimitX96, "sqrtPriceLimitX96").toBe(0n);
  });

  /**
   * @spec AC-022
   * @ac AC-022
   * @given ETH→USDC exact-out V3
   * @when 트랜잭션 요청을 만들고 calldata를 decode한다
   * @then 내부 호출 순서가 [exactOutputSingle(tokenIn=WETH), refundETH()]이고 value가 최대 지불량이다
   */
  it("[AC-022] ETH 보내기 V3 요청은 value가 최대 지불량이고 exactOutputSingle 다음 refundETH를 붙인다", () => {
    const usdc = pinned("USDC");
    const request = buildExactOutputSwapTransactionRequest(v3Request(pinned("ETH"), usdc));

    expect(same(request.to, SWAP_ROUTER02), "to").toBe(true);
    expect(request.value, "value").toBe(AMOUNT_IN_MAXIMUM);

    const { deadline, calls } = decodeMulticall(encodeSwapTransactionCalldata(request));
    expect(deadline, "deadline").toBe(DEADLINE);
    expect(
      calls.map((call) => call.functionName),
      "내부 호출 순서",
    ).toEqual(["exactOutputSingle", "refundETH"]);

    const params = exactOutputSingleArgs(calls[0]);
    expect(same(params.tokenIn, WETH9), "tokenIn").toBe(true);
    expect(same(params.tokenOut, usdc.address), "tokenOut").toBe(true);
    expect(same(params.recipient, ACCOUNT), "recipient").toBe(true);
    expect(params.amountOut, "amountOut").toBe(AMOUNT_OUT);
    expect(params.amountInMaximum, "amountInMaximum").toBe(AMOUNT_IN_MAXIMUM);
    expect(params.sqrtPriceLimitX96, "sqrtPriceLimitX96").toBe(0n);
  });

  /**
   * @spec AC-023
   * @ac AC-023
   * @given USDC→ETH exact-out V3
   * @when 트랜잭션 요청을 만들고 calldata를 decode한다
   * @then 내부 호출 순서가 [exactOutputSingle(recipient=라우터, tokenOut=WETH), unwrapWETH9(지정 받는 금액, 계정)]이고 value가 0이다
   */
  it("[AC-023] ETH 받기 V3 요청은 recipient를 라우터로 두고 unwrapWETH9(지정 받는 금액, 계정)를 붙인다", () => {
    const usdc = pinned("USDC");
    const request = buildExactOutputSwapTransactionRequest(v3Request(usdc, pinned("ETH")));

    expect(same(request.to, SWAP_ROUTER02), "to").toBe(true);
    expect(request.value ?? 0n, "value").toBe(0n);

    const { deadline, calls } = decodeMulticall(encodeSwapTransactionCalldata(request));
    expect(deadline, "deadline").toBe(DEADLINE);
    expect(
      calls.map((call) => call.functionName),
      "내부 호출 순서",
    ).toEqual(["exactOutputSingle", "unwrapWETH9"]);

    const params = exactOutputSingleArgs(calls[0]);
    expect(same(params.tokenIn, usdc.address), "tokenIn").toBe(true);
    expect(same(params.tokenOut, WETH9), "tokenOut").toBe(true);
    expect(same(params.recipient, ROUTER_SELF), "recipient").toBe(true);
    expect(params.amountOut, "amountOut").toBe(AMOUNT_OUT);
    expect(params.amountInMaximum, "amountInMaximum").toBe(AMOUNT_IN_MAXIMUM);

    const unwrap = calls[1];
    if (unwrap === undefined) throw new Error("unwrapWETH9 호출이 없다");
    const [amountMinimum, recipient] = unwrap.args as readonly [bigint, Address];
    expect(amountMinimum, "unwrapWETH9 amountMinimum").toBe(AMOUNT_OUT);
    expect(same(recipient, ACCOUNT), "unwrapWETH9 recipient").toBe(true);
  });

  /**
   * @spec AC-025 AC-020
   * @ac AC-025 AC-020
   * @given 0 초기화 대상 토큰, allowance가 최대 지불량 미만, 배치 지원
   * @when 배치 호출 목록을 만든다
   * @then 호출 순서가 approve(0)·approve(maxUint256)·multicall(exactOutputSingle)이다
   */
  it("[AC-025][AC-020] 원자 배치는 0 초기화·승인·스왑 순서이고 비교 금액은 최대 지불량이다", () => {
    const usdt = pinned("USDT");
    const amountInMaximum = 1_005n;
    const swap = {
      tokenOut: pinned("WETH"),
      fee: 500,
      account: ACCOUNT,
      amountOut: AMOUNT_OUT,
      amountInMaximum,
      deadline: DEADLINE,
    } as const;
    // 예상 보낼 양(1000) 이상이지만 최대 지불량(1005) 미만인 allowance도 0 초기화 대상이다.
    for (const allowance of [1n, 1_000n, amountInMaximum - 1n]) {
      const label = `allowance ${allowance}`;

      const calls = buildExactOutputBatchCalls({
        chainId: CHAIN_ID,
        token: usdt.address,
        allowance,
        swap,
      });

      expect(calls, `${label} 호출 수`).toHaveLength(3);
      const [reset, approve, swapCall] = calls;
      expect(same(reset!.to, usdt.address), `${label} reset to`).toBe(true);
      expect(
        decodeFunctionData({ abi: erc20Abi, data: reset!.data }).args,
        `${label} reset`,
      ).toEqual([SWAP_ROUTER02, 0n]);
      expect(reset!.value ?? 0n, `${label} reset value`).toBe(0n);
      expect(same(approve!.to, usdt.address), `${label} approve to`).toBe(true);
      expect(
        decodeFunctionData({ abi: erc20Abi, data: approve!.data }).args,
        `${label} approve`,
      ).toEqual([SWAP_ROUTER02, maxUint256]);
      expect(approve!.value ?? 0n, `${label} approve value`).toBe(0n);

      expect(same(swapCall!.to, SWAP_ROUTER02), `${label} swap to`).toBe(true);
      expect(swapCall!.value ?? 0n, `${label} swap value`).toBe(0n);
      const { deadline, calls: inner } = decodeMulticall(swapCall!.data);
      expect(deadline, `${label} deadline`).toBe(DEADLINE);
      expect(
        inner.map((call) => call.functionName),
        `${label} swap 내부`,
      ).toEqual(["exactOutputSingle"]);
      const params = exactOutputSingleArgs(inner[0]);
      expect(same(params.tokenIn, usdt.address), `${label} tokenIn`).toBe(true);
      expect(params.amountOut, `${label} amountOut`).toBe(AMOUNT_OUT);
      expect(params.amountInMaximum, `${label} amountInMaximum`).toBe(amountInMaximum);
    }

    // 대조: allowance 0이면 초기화 없이 [approve(max), swap]이다.
    const fresh = buildExactOutputBatchCalls({
      chainId: CHAIN_ID,
      token: usdt.address,
      allowance: 0n,
      swap,
    });
    expect(fresh, "allowance 0 호출 수").toHaveLength(2);
    expect(decodeFunctionData({ abi: erc20Abi, data: fresh[0]!.data }).args).toEqual([
      SWAP_ROUTER02,
      maxUint256,
    ]);
  });

  /**
   * @spec AC-025
   * @ac AC-025
   * @given V3·0x·ETH 보내기·ETH 받기 exact-out 표본
   * @when 수수료 추정 요청과 전송 요청을 만든다
   * @then 각 표본에서 두 요청의 to·data·value가 같다
   */
  it("[AC-025] 수수료 추정 요청은 실제 보낼 요청과 같다", () => {
    const v3Samples = [
      { label: "V3 ERC-20", tokenIn: pinned("WETH"), tokenOut: pinned("USDC") },
      { label: "V3 ETH 보내기", tokenIn: pinned("ETH"), tokenOut: pinned("USDC") },
      { label: "V3 ETH 받기", tokenIn: pinned("USDC"), tokenOut: pinned("ETH") },
    ];
    for (const sample of v3Samples) {
      const input = v3Request(sample.tokenIn, sample.tokenOut);

      const estimate = buildNetworkFeeTxRequest({ kind: "swap", tradeType: "exact-out", ...input });
      const send = buildExactOutputSwapTransactionRequest(input);
      const sendData = encodeSwapTransactionCalldata(send);

      expect(estimate.to, `${sample.label} to`).toBe(send.to);
      expect(estimate.data, `${sample.label} data`).toBe(sendData);
      expect(estimate.value ?? 0n, `${sample.label} value`).toBe(send.value ?? 0n);
      // 추정 요청도 exactOutputSingle이다(exact-in 요청으로 추정하지 않는다).
      expect(decodeMulticall(estimate.data).calls[0]?.functionName, `${sample.label} 호출`).toBe(
        "exactOutputSingle",
      );
    }

    // 0x ETH 보내기·ERC-20 보내기: 응답 transaction 그대로.
    for (const transaction of [ZEROX_TRANSACTION, { ...ZEROX_TRANSACTION, value: 0n }]) {
      const label = `0x value ${transaction.value}`;

      const estimate = buildZeroExNetworkFeeTxRequest({ kind: "swap", transaction });
      const send = buildZeroExSwapRequest(transaction);

      expect(estimate.to, `${label} to`).toBe(send.to);
      expect(estimate.data, `${label} data`).toBe(send.data);
      expect(estimate.value ?? 0n, `${label} value`).toBe(send.value);
      expect(send, `${label} 응답 transaction`).toEqual(transaction);
    }
  });

  /**
   * @spec AC-025 AC-029
   * @ac AC-025 AC-029
   * @given exact-out 표본 ① V3 ETH 보내기 ② 0x ETH 보내기(/quote) ③ 0x ETH 보내기(/price, 응답 전) ④ wrap ⑤ ERC-20 보내기
   * @when valueWei를 구한다
   * @then ① 최대 지불량 ② transaction.value ③ maxSellAmount ④ 지정 받는 금액 ⑤ 0이다
   */
  it("[AC-025][AC-029] 수수료 valueWei는 실제 보낼 트랜잭션의 value다", () => {
    const v3Quote: V3SwapQuote = {
      source: "v3",
      amountOut: AMOUNT_OUT,
      fee: 500,
      priceImpactBps: 0,
      amountIn: 1_000n,
    };
    const v3EthSend = buildExactOutputSwapTransactionRequest(
      v3Request(pinned("ETH"), pinned("USDC")),
    );

    const samples: {
      label: string;
      kind: "swap" | "wrap";
      isEthIn: boolean;
      quote: SwapQuote | null;
      amountInMaximum: bigint | null;
      amountOutRaw: bigint;
      expected: bigint;
    }[] = [
      {
        label: "① V3 ETH 보내기",
        kind: "swap",
        isEthIn: true,
        quote: v3Quote,
        amountInMaximum: AMOUNT_IN_MAXIMUM,
        amountOutRaw: AMOUNT_OUT,
        expected: AMOUNT_IN_MAXIMUM,
      },
      {
        label: "② 0x ETH 보내기 /quote",
        kind: "swap",
        isEthIn: true,
        quote: zeroExQuote(ZEROX_TRANSACTION),
        amountInMaximum: 1_000n,
        amountOutRaw: AMOUNT_OUT,
        expected: 1_010n,
      },
      {
        label: "③ 0x ETH 보내기 /price",
        kind: "swap",
        isEthIn: true,
        quote: zeroExQuote(undefined),
        amountInMaximum: 1_000n,
        amountOutRaw: AMOUNT_OUT,
        expected: 1_000n,
      },
      {
        label: "④ wrap",
        kind: "wrap",
        isEthIn: true,
        quote: null,
        amountInMaximum: null,
        amountOutRaw: 1_000n,
        expected: 1_000n,
      },
      {
        label: "⑤ ERC-20 보내기",
        kind: "swap",
        isEthIn: false,
        quote: v3Quote,
        amountInMaximum: AMOUNT_IN_MAXIMUM,
        amountOutRaw: AMOUNT_OUT,
        expected: 0n,
      },
    ];

    for (const sample of samples) {
      const valueWei = getExactOutputNetworkFeeValueWei({
        kind: sample.kind,
        isEthIn: sample.isEthIn,
        quote: sample.quote,
        amountInMaximum: sample.amountInMaximum,
        amountOutRaw: sample.amountOutRaw,
      });
      expect(valueWei, sample.label).toBe(sample.expected);
    }

    // ①·② 값이 실제 보낼 요청의 value와 같다.
    expect(v3EthSend.value, "① 전송 value").toBe(AMOUNT_IN_MAXIMUM);
    expect(buildZeroExSwapRequest(ZEROX_TRANSACTION).value, "② 전송 value").toBe(1_010n);
  });

  /**
   * @spec AC-026
   * @ac AC-026
   * @given ETH→WETH, WETH→ETH exact-out, 지정 받는 금액 1000
   * @when 요청을 만든다
   * @then deposit value가 1000이고 withdraw 인자가 1000이다
   */
  it("[AC-026] wrap·unwrap 요청 금액은 지정 받는 금액이다", () => {
    const amountOutRaw = 1_000n;
    const pairs = [
      { label: "ETH→WETH", tokenIn: pinned("ETH"), tokenOut: pinned("WETH") },
      { label: "WETH→ETH", tokenIn: pinned("WETH"), tokenOut: pinned("ETH") },
    ];

    for (const pair of pairs) {
      // exact-out 견적 판정: 보내는 칸은 비어 있고 지정 받는 금액만 있다.
      const plan = planTradeQuote({
        chainId: CHAIN_ID,
        tokenIn: pair.tokenIn,
        tokenOut: pair.tokenOut,
        tradeType: "exact-out",
        amountInRaw: null,
        amountOutRaw,
      });
      expect(plan, `${pair.label} 견적 판정`).toEqual({ status: "wrap", amountOut: amountOutRaw });
      if (plan.status !== "wrap") continue;

      if (pair.label === "ETH→WETH") {
        const request = buildWrapRequest({ chainId: CHAIN_ID, amountInRaw: plan.amountOut });
        const estimate = buildNetworkFeeTxRequest({
          kind: "wrap",
          chainId: CHAIN_ID,
          amountInRaw: plan.amountOut,
        });

        expect(same(request.to, WETH9), "deposit to").toBe(true);
        expect(request.value, "deposit value").toBe(1_000n);
        expect(
          decodeFunctionData({ abi: wethAbi, data: encodeWethCalldata(request) }).functionName,
        ).toBe("deposit");
        expect(estimate.value, "deposit 추정 value").toBe(1_000n);
        expect(estimate.data, "deposit 추정 data").toBe(encodeWethCalldata(request));
      } else {
        const request = buildUnwrapRequest({ chainId: CHAIN_ID, amountInRaw: plan.amountOut });
        const decoded = decodeFunctionData({ abi: wethAbi, data: encodeWethCalldata(request) });

        expect(same(request.to, WETH9), "withdraw to").toBe(true);
        expect(decoded.functionName, "withdraw").toBe("withdraw");
        expect(decoded.args, "withdraw 인자").toEqual([1_000n]);
        expect(request.value ?? 0n, "withdraw value").toBe(0n);
      }
    }
  });
});
