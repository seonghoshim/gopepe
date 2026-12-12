import type { Address } from "viem";

import { mainnet } from "viem/chains";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SlippageBps } from "@/lib/slippage";

import { PINNED_TOKENS_BY_CHAIN, type Token } from "@/config/tokens";
import { readZeroExQuote } from "@/lib/read-zerox-quote";
import {
  type ZeroExBuyQuoteRequest,
  buildZeroExBuyQuoteRequest,
  getZeroExQuoteUrl,
} from "@/lib/zerox-quote";

import { installRpcFetchStub } from "../support/rpc-fetch-stub";
import {
  STUB_ALLOWANCE_HOLDER,
  STUB_ZEROX_OUTSIDE_ADDRESS,
  type ZeroxLiquidityOptions,
  type ZeroxStub,
  installZeroxStub,
  parseZeroxRequestUrl,
  zeroxLiquidityBody,
} from "../support/zerox-stub";

// 이 파일은 받는 금액 지정(exact-out) 0x 요청 URL과 0x 프록시 200 응답의 해석(사용 가능·불가)만 다룬다.
// mock 경계: 전역 fetch의 0x 프록시 응답만 스텁하고, URL 생성·fetch 호출·응답 검증(readZeroExQuote)은 실제 코드다.
// "사용 가능"은 읽기 결과 ok, "사용 불가"는 unavailable(F13 EC-5 이후 규칙 대상)이다.

const CHAIN_ID = mainnet.id;
const TAKER: Address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
// F13 DoD-8: 50bps → 5000ppm.
const SLIPPAGE_BPS: SlippageBps = 50;
const SPEC_SLIPPAGE_PPM = "5000";
const AMOUNT_OUT = 1_000_000n;
// 표본 응답 밖 토큰(Ethereum DAI 주소 리터럴).
const DAI: Address = "0x6B175474E89094C44Da98b954EedeAC495271d0F";

function pinnedOf(symbol: string): Token {
  const token = PINNED_TOKENS_BY_CHAIN[CHAIN_ID].find((candidate) => candidate.symbol === symbol);
  if (!token) throw new Error(`체인 ${CHAIN_ID}의 고정 토큰 ${symbol}가 없다`);
  return token;
}

function buyRequest(
  taker: Address | null,
  tokenInSymbol = "WETH",
  tokenOutSymbol = "USDC",
): ZeroExBuyQuoteRequest {
  return buildZeroExBuyQuoteRequest({
    chainId: CHAIN_ID,
    tokenIn: pinnedOf(tokenInSymbol),
    tokenOut: pinnedOf(tokenOutSymbol),
    amountOutRaw: AMOUNT_OUT,
    slippageBps: SLIPPAGE_BPS,
    taker,
  });
}

// 요청 URL로 받는 금액 지정 200 응답 본문을 만들고 필드를 덮어쓴다(undefined 값은 필드 삭제).
function bodyFor(
  request: ZeroExBuyQuoteRequest,
  options: ZeroxLiquidityOptions,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const body = {
    ...zeroxLiquidityBody(parseZeroxRequestUrl(getZeroExQuoteUrl(request)), options),
    ...overrides,
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete body[key];
  }
  return body;
}

let zerox: ZeroxStub;

beforeEach(() => {
  zerox = installZeroxStub(installRpcFetchStub());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function readWithBody(request: ZeroExBuyQuoteRequest, body: unknown) {
  zerox.reset();
  zerox.setDefault(() => ({ kind: "json", status: 200, body }));
  return await readZeroExQuote(request);
}

describe("0x 받는 금액 지정 견적 — buyAmount로 요청하고 응답의 보낼 양과 최대 지불량을 검증한다", () => {
  /**
   * @spec AC-009
   * @ac AC-009
   * @given 연결 계정, 지정 받는 금액 1000000, 슬리피지 50bps
   * @when 0x 요청 URL을 만든다
   * @then 경로가 /quote이고 쿼리에 buyAmount=1000000, taker=계정, slippagePpm이 F13 DoD-8 값이며 sellAmount 키가 없다
   */
  it("[AC-009] 연결 상태 요청은 /quote에 buyAmount와 taker를 넣고 sellAmount를 넣지 않는다", async () => {
    const request = buyRequest(TAKER);
    zerox.setDefault(() => ({ kind: "json", status: 200, body: {} }));

    await readZeroExQuote(request);

    const sent = zerox.requests();
    expect(sent).toHaveLength(1);
    const [wire] = sent;
    expect(wire!.path).toBe(`/api/0x/${CHAIN_ID}/quote`);
    expect(wire!.endpoint).toBe("quote");
    expect(wire!.query.buyAmount).toBe("1000000");
    expect(wire!.query.taker?.toLowerCase()).toBe(TAKER.toLowerCase());
    expect(wire!.query.slippagePpm).toBe(SPEC_SLIPPAGE_PPM);
    expect(Object.hasOwn(wire!.query, "sellAmount")).toBe(false);
  });

  /**
   * @spec AC-009
   * @ac AC-009
   * @given 미연결, 지정 받는 금액 1000000
   * @when 0x 요청 URL을 만든다
   * @then 경로가 /price이고 쿼리에 buyAmount=1000000이 있고 taker와 sellAmount 키가 없다
   */
  it("[AC-009] 미연결 요청은 /price에 buyAmount를 넣고 taker와 sellAmount를 넣지 않는다", async () => {
    const request = buyRequest(null);
    zerox.setDefault(() => ({ kind: "json", status: 200, body: {} }));

    await readZeroExQuote(request);

    const sent = zerox.requests();
    expect(sent).toHaveLength(1);
    const [wire] = sent;
    expect(wire!.path).toBe(`/api/0x/${CHAIN_ID}/price`);
    expect(wire!.endpoint).toBe("price");
    expect(wire!.query.buyAmount).toBe("1000000");
    expect(Object.hasOwn(wire!.query, "taker")).toBe(false);
    expect(Object.hasOwn(wire!.query, "sellAmount")).toBe(false);
  });

  /**
   * @spec AC-009 AC-013
   * @ac AC-009 AC-013
   * @given buyAmount가 요청과 같고 sellAmount=100, maxSellAmount=101인 200 응답
   * @when 응답을 해석한다
   * @then 0x 결과가 사용 가능이고 예상 보낼 양 100, 최대 지불량 101이다
   */
  it("[AC-009][AC-013] 정상 응답에서 예상 보낼 양과 최대 지불량을 읽는다", async () => {
    for (const taker of [TAKER, null]) {
      const request = buyRequest(taker);
      const label = `/${request.endpoint}`;
      const body = bodyFor(request, { sellAmount: 100n, maxSellAmount: 101n });
      expect(body.buyAmount, label).toBe("1000000");

      const result = await readWithBody(request, body);

      expect(result.status, label).toBe("ok");
      if (result.status !== "ok") continue;
      expect(result.quote.amountIn, label).toBe(100n);
      expect(result.quote.amountInMaximum, label).toBe(101n);
      expect(result.quote.amountOut, label).toBe(AMOUNT_OUT);
    }
  });

  /**
   * @spec AC-009 AC-010 EC-05
   * @ac AC-009 AC-010
   * @given 표본 ① buyAmount가 요청과 다름 ② sellAmount가 0 ③ sellAmount가 정수 문자열이 아님 ④ maxSellAmount가 없음 ⑤ maxSellAmount < sellAmount ⑥ maxSellAmount가 정수 문자열이 아님('1.5')
   * @when 각 응답을 해석한다
   * @then 모든 표본에서 0x 결과가 사용 불가(F13 EC-5 이후 규칙 대상)이고 예상 보낼 양과 최대 지불량이 없다
   */
  it("[AC-009][AC-010] 응답 검증 표본 6개는 0x 사용 불가로 본다", async () => {
    for (const taker of [TAKER, null]) {
      const request = buyRequest(taker);
      const samples: [string, Record<string, unknown>][] = [
        [
          "① buyAmount 다름",
          bodyFor(
            request,
            { sellAmount: 100n, maxSellAmount: 101n },
            { buyAmount: (AMOUNT_OUT + 1n).toString() },
          ),
        ],
        ["② sellAmount 0", bodyFor(request, { sellAmount: "0", maxSellAmount: 101n })],
        ["③ sellAmount 정수 아님", bodyFor(request, { sellAmount: "1.5", maxSellAmount: 101n })],
        ["④ maxSellAmount 없음", bodyFor(request, { sellAmount: 100n, maxSellAmount: null })],
        [
          "⑤ maxSellAmount < sellAmount",
          bodyFor(request, { sellAmount: 100n, maxSellAmount: 99n }),
        ],
        ["⑥ maxSellAmount 정수 아님", bodyFor(request, { sellAmount: 100n, maxSellAmount: "1.5" })],
      ];

      for (const [sampleLabel, body] of samples) {
        const label = `/${request.endpoint} ${sampleLabel}`;
        if (sampleLabel.startsWith("④")) {
          expect(Object.hasOwn(body, "maxSellAmount"), label).toBe(false);
        }

        const result = await readWithBody(request, body);

        // unavailable 결과에는 quote(예상 보낼 양·최대 지불량)가 없다.
        expect(result, label).toEqual({ status: "unavailable" });
      }
    }
  });

  /**
   * @spec AC-009
   * @ac AC-009
   * @given exact-out 요청(WETH→USDC)에 대한 200 응답 ① sellToken이 DAI ② buyToken이 DAI (F13 EC-6)
   * @when 응답을 해석한다
   * @then 두 표본 모두 0x 결과가 사용 불가이고 예상 보낼 양과 최대 지불량이 없다
   */
  it("[AC-009] 응답의 sellToken·buyToken이 요청과 다르면 사용 불가다", async () => {
    const request = buyRequest(TAKER, "WETH", "USDC");
    const samples: [string, Record<string, unknown>][] = [
      [
        "① sellToken DAI",
        bodyFor(request, { sellAmount: 100n, maxSellAmount: 101n, sellToken: DAI }),
      ],
      [
        "② buyToken DAI",
        bodyFor(request, { sellAmount: 100n, maxSellAmount: 101n, buyToken: DAI }),
      ],
    ];

    for (const [label, body] of samples) {
      const result = await readWithBody(request, body);

      expect(result, label).toEqual({ status: "unavailable" });
    }
  });

  /**
   * @spec AC-009
   * @ac AC-009
   * @given /quote 응답 ① ERC-20 보내기, allowanceTarget이 허용 목록 밖 ② ERC-20 보내기, transaction.to가 허용 목록 밖 ③ ETH 보내기, allowanceTarget이 허용 목록 밖이고 transaction.to는 허용 목록 안 (F13 EC-7)
   * @when 응답을 해석한다
   * @then ① ② 사용 불가 ③ 사용 가능이고 예상 보낼 양과 최대 지불량이 응답 값이다
   */
  it("[AC-009] 허용 목록 밖 allowanceTarget·transaction.to는 사용 불가이고 ETH 보내기는 allowanceTarget을 검사하지 않는다", async () => {
    const erc20 = buyRequest(TAKER, "WETH", "USDC");
    const eth = buyRequest(TAKER, "ETH", "USDC");
    const amounts = { sellAmount: 100n, maxSellAmount: 101n } as const;

    const outsideAllowance = await readWithBody(
      erc20,
      bodyFor(erc20, { ...amounts, allowanceTarget: STUB_ZEROX_OUTSIDE_ADDRESS }),
    );
    expect(outsideAllowance, "① ERC-20 allowanceTarget 목록 밖").toEqual({
      status: "unavailable",
    });

    const outsideTo = await readWithBody(
      erc20,
      bodyFor(erc20, { ...amounts, transaction: { to: STUB_ZEROX_OUTSIDE_ADDRESS } }),
    );
    expect(outsideTo, "② ERC-20 transaction.to 목록 밖").toEqual({ status: "unavailable" });

    const ethBody = bodyFor(eth, { ...amounts, allowanceTarget: STUB_ZEROX_OUTSIDE_ADDRESS });
    expect((ethBody.transaction as { to: string }).to).toBe(STUB_ALLOWANCE_HOLDER);
    const ethResult = await readWithBody(eth, ethBody);
    expect(ethResult.status, "③ ETH allowanceTarget 목록 밖").toBe("ok");
    if (ethResult.status === "ok") {
      expect(ethResult.quote.amountIn).toBe(100n);
      expect(ethResult.quote.amountInMaximum).toBe(101n);
    }
  });

  /**
   * @spec AC-009
   * @ac AC-009
   * @given 미연결 /price 200 응답, transaction 없음, 토큰·buyAmount 일치, ERC-20 보내기 allowanceTarget 허용 목록 안 (F13 EC-26)
   * @when 응답을 해석한다
   * @then 0x 결과가 사용 가능이고 예상 보낼 양이 sellAmount, 최대 지불량이 maxSellAmount다
   */
  it("[AC-009] transaction이 없는 /price 응답은 검증을 통과한다", async () => {
    const request = buyRequest(null, "WETH", "USDC");
    const body = bodyFor(request, { sellAmount: 250n, maxSellAmount: 260n });
    expect(Object.hasOwn(body, "transaction")).toBe(false);
    expect(body.allowanceTarget).toBe(STUB_ALLOWANCE_HOLDER);

    const result = await readWithBody(request, body);

    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.quote.amountIn).toBe(250n);
    expect(result.quote.amountInMaximum).toBe(260n);
  });
});
