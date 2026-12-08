import type { Address } from "viem";

import { mainnet } from "viem/chains";
import { describe, expect, it } from "vitest";

import type { ZeroExFill, ZeroExRouteToken } from "@/lib/swap-quote";

import { CONTRACTS_BY_CHAIN } from "@/config/contracts";
import { NATIVE_ETH_ADDRESS } from "@/config/tokens";
import { ZEROX_ALLOWANCE_HOLDERS_BY_CHAIN } from "@/config/zerox";
import {
  buildV3RouteView,
  buildZeroExRouteView,
  countRouteHops,
  countZeroExSources,
  formatProportionBps,
  groupZeroExFills,
} from "@/lib/route-panel";
import { type ZeroExQuoteRequest, parseZeroExQuoteResponse } from "@/lib/zerox-quote";

// 경로 패널의 순수 계산(구간 묶기, 소스 막대, 비율 문구, 홉 수, 소스 수, 표시 모델)과 0x 응답 파서의 표시용 필드만 다룬다.
// 판정 방법: 정적 표본을 실제 함수에 넣고 결과를 스펙 리터럴과 비교한다. Mock은 쓰지 않는다. 기대값은 구현 출력에서 베끼지 않는다.

const CHAIN_ID = mainnet.id;
const WETH: Address = CONTRACTS_BY_CHAIN[CHAIN_ID].weth;
const ALLOWANCE_HOLDER: Address = ZEROX_ALLOWANCE_HOLDERS_BY_CHAIN[CHAIN_ID][0];

const DAI: Address = "0x6B175474E89094C44Da98b954EedeAC495271d0F";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const LINK: Address = "0x514910771AF9Ca656af840dff83E8264EcF986CA";
const TAKER: Address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

const SELL_AMOUNT = 1_000_000_000_000_000_000n;
const BUY_AMOUNT = 1_000_000n;
const MIN_BUY_AMOUNT = 995_000n;

type ResponseJson = Record<string, unknown>;

function lower(address: string): Address {
  return address.toLowerCase() as Address;
}

// 대소문자를 뒤집어 섞은 표기(같은 주소, 다른 표기).
function swapCase(address: string): Address {
  return `0x${Array.from(address.slice(2), (char) =>
    char === char.toLowerCase() ? char.toUpperCase() : char.toLowerCase(),
  ).join("")}` as Address;
}

function fill(from: string, to: string, source: string, proportionBps: string): ZeroExFill {
  return { from: from as Address, to: to as Address, source, proportionBps };
}

function quoteRequest(): ZeroExQuoteRequest {
  return {
    chainId: CHAIN_ID,
    endpoint: "quote",
    sellToken: DAI,
    buyToken: USDC,
    sellAmount: SELL_AMOUNT,
    slippagePpm: 5000,
    taker: TAKER,
  };
}

// F13 검증(토큰·금액 일치, 허용 목록)을 통과하는 0x v2 /quote 응답. blockNumber는 넣지 않는다.
function quoteResponse(
  request: ZeroExQuoteRequest,
  fills: ResponseJson[] = [
    { from: request.sellToken, to: request.buyToken, source: "Uniswap_V3", proportionBps: "10000" },
  ],
): ResponseJson {
  return {
    allowanceTarget: ALLOWANCE_HOLDER,
    buyAmount: BUY_AMOUNT.toString(),
    buyToken: request.buyToken,
    liquidityAvailable: true,
    minBuyAmount: MIN_BUY_AMOUNT.toString(),
    route: {
      fills,
      tokens: [
        { address: request.sellToken, symbol: "DAI" },
        { address: request.buyToken, symbol: "USDC" },
      ],
    },
    sellAmount: request.sellAmount.toString(),
    sellToken: request.sellToken,
    transaction: {
      to: ALLOWANCE_HOLDER,
      data: "0x2213bc0b",
      gas: "180000",
      gasPrice: "20000000000",
      value: "0",
    },
  };
}

describe("경로 패널 — 실행할 경로의 구간·DEX 비율·홉·소스 수를 계산한다", () => {
  /**
   * @spec AC-008
   * @ac AC-008
   * @given 0x fills가 DAI→WETH, DAI→USDC, WETH→USDC, DAI→WETH 순이고 주소 대소문자가 섞여 있다
   * @when fills를 구간으로 묶는다
   * @then 구간은 (DAI→WETH), (DAI→USDC), (WETH→USDC) 세 개이고 처음 나온 순서이며 from·to는 소문자다
   */
  it("[AC-008] fills를 (from, to) 구간으로 묶고 처음 나온 순서로 나열한다", () => {
    const fills = [
      fill(DAI, WETH, "Uniswap_V3", "3000"),
      fill(lower(DAI), swapCase(USDC), "Curve", "4000"),
      fill(swapCase(WETH), USDC, "Uniswap_V3", "3000"),
      fill(swapCase(DAI), lower(WETH), "Balancer_V2", "3000"),
    ];

    const segments = groupZeroExFills(fills);

    expect(segments.map(({ from, to }) => ({ from, to }))).toEqual([
      { from: lower(DAI), to: lower(WETH) },
      { from: lower(DAI), to: lower(USDC) },
      { from: lower(WETH), to: lower(USDC) },
    ]);
  });

  /**
   * @spec AC-009
   * @ac AC-009
   * @given 같은 구간에 Uniswap_V3 3000, Curve 2000, Uniswap_V3 1000 fill이 있고 다른 구간에도 Uniswap_V3 fill이 있다
   * @when 구간별 소스 막대를 만든다
   * @then 그 구간의 막대는 Uniswap_V3 4000, Curve 2000 순 두 개이고 다른 구간의 Uniswap_V3는 그 구간에 따로 남는다
   */
  it("[AC-009] 같은 구간의 같은 소스는 bps를 합치고 다른 구간과는 합치지 않는다", () => {
    const fills = [
      fill(DAI, USDC, "Uniswap_V3", "3000"),
      fill(DAI, WETH, "Uniswap_V3", "4000"),
      fill(DAI, USDC, "Curve", "2000"),
      fill(DAI, USDC, "Uniswap_V3", "1000"),
    ];

    const segments = groupZeroExFills(fills);

    const bars = (from: Address, to: Address) =>
      segments
        .find((segment) => segment.from === lower(from) && segment.to === lower(to))
        ?.sources.map(({ source, proportionBps }) => ({ source, proportionBps }));
    expect(bars(DAI, USDC)).toEqual([
      { source: "Uniswap_V3", proportionBps: 4000n },
      { source: "Curve", proportionBps: 2000n },
    ]);
    expect(bars(DAI, WETH)).toEqual([{ source: "Uniswap_V3", proportionBps: 4000n }]);
  });

  /**
   * @spec AC-009
   * @ac AC-009
   * @given bps 5000, 1250, 3333, 0, 10000
   * @when 비율 문구로 바꾼다
   * @then 50%, 12.5%, 33.33%, 0%, 100%다
   */
  it("[AC-009] bps를 소수점 최대 2자리, 끝의 0을 지운 %로 표시한다", () => {
    const samples: [bigint, string][] = [
      [5000n, "50%"],
      [1250n, "12.5%"],
      [3333n, "33.33%"],
      [0n, "0%"],
      [10000n, "100%"],
    ];
    for (const [bps, expected] of samples) {
      expect(formatProportionBps(bps), `${bps}bps`).toBe(expected);
    }
  });

  /**
   * @spec AC-009 EC-09
   * @ac AC-009 EC-09
   * @given 같은 구간에 정상 fill(Curve 4000)과 형식 오류 fill("12.5", "-1", "", "abc", "0x10" 표본)이 있고, 다른 구간에는 형식 오류 fill 하나만 있다
   * @when 구간별 소스 막대를 만든다
   * @then 형식 오류 fill의 비율만 0으로 합산되어 첫 구간 합계는 4000이고 단독 구간 막대는 0이며, 구간과 소스 이름은 정상 표본과 같다
   */
  it("[AC-009][EC-09] 형식 오류 proportionBps는 비율만 0으로 합산하고 구간·소스는 유지한다", () => {
    const fillsWith = (bps: string) => [
      fill(DAI, USDC, "Curve", "4000"),
      fill(DAI, USDC, "Uniswap_V3", bps),
      fill(DAI, WETH, "Balancer_V2", bps),
    ];
    const shape = (segments: ReturnType<typeof groupZeroExFills>) =>
      segments.map(({ from, to, sources }) => ({
        from,
        to,
        sources: sources.map((bar) => bar.source),
      }));
    const normal = groupZeroExFills(fillsWith("2000"));

    for (const bps of ["12.5", "-1", "", "abc", "0x10"]) {
      const label = `proportionBps ${JSON.stringify(bps)}`;

      const segments = groupZeroExFills(fillsWith(bps));

      expect(shape(segments), label).toEqual(shape(normal));
      const total = segments[0].sources.reduce((sum, bar) => sum + bar.proportionBps, 0n);
      expect(total, label).toBe(4000n);
      expect(
        segments[1].sources.map((bar) => bar.proportionBps),
        label,
      ).toEqual([0n]);
    }
  });

  /**
   * @spec AC-012
   * @ac AC-012
   * @given 구간 DAI→USDC, DAI→WETH, WETH→USDC(주소 대소문자 혼합)와 출발 DAI·도착 USDC, 그리고 직접 구간 DAI→USDC 하나뿐인 표본
   * @when 홉 수를 계산한다
   * @then 첫 표본은 2, 직접 구간 표본은 1이다
   */
  it("[AC-012] 홉 수는 토큰을 중복하지 않는 가장 긴 경로의 구간 수다", () => {
    const multi = countRouteHops({
      segments: [
        { from: DAI, to: lower(USDC) },
        { from: swapCase(DAI), to: WETH },
        { from: lower(WETH), to: swapCase(USDC) },
      ],
      from: DAI,
      to: USDC,
      weth: WETH,
    });
    const direct = countRouteHops({
      segments: [{ from: lower(DAI), to: lower(USDC) }],
      from: DAI,
      to: USDC,
      weth: WETH,
    });

    expect(multi).toBe(2);
    expect(direct).toBe(1);
  });

  /**
   * @spec AC-012
   * @ac AC-012
   * @given (1) ETH→USDC에 fills WETH→USDC, (2) ETH→USDC에 fills 0xEeee…(ETH 표기)→USDC, (3) DAI→ETH에 fills DAI→WETH, (4) ETH가 없는 페어 DAI→USDC에 fills DAI→WETH와 0xEeee…→USDC 표본
   * @when 홉 수를 계산한다
   * @then (1)·(2)·(3)은 1이고, (4)는 ETH와 WETH를 합치지 않아 경로가 이어지지 않으므로 null이다
   */
  it("[AC-012] 보내거나 받는 토큰이 ETH이면 ETH와 WETH를 같은 토큰으로 본다", () => {
    const samples: { label: string; from: Address; to: Address; fills: ZeroExFill[] }[] = [
      {
        label: "(1) ETH→USDC, WETH→USDC",
        from: NATIVE_ETH_ADDRESS,
        to: USDC,
        fills: [fill(WETH, USDC, "Uniswap_V3", "10000")],
      },
      {
        label: "(2) ETH→USDC, ETH 표기→USDC",
        from: NATIVE_ETH_ADDRESS,
        to: USDC,
        fills: [fill(lower(NATIVE_ETH_ADDRESS), USDC, "Uniswap_V3", "10000")],
      },
      {
        label: "(3) DAI→ETH, DAI→WETH",
        from: DAI,
        to: NATIVE_ETH_ADDRESS,
        fills: [fill(DAI, WETH, "Uniswap_V3", "10000")],
      },
      {
        label: "(4) DAI→USDC, DAI→WETH와 ETH 표기→USDC",
        from: DAI,
        to: USDC,
        fills: [
          fill(DAI, WETH, "Uniswap_V3", "10000"),
          fill(NATIVE_ETH_ADDRESS, USDC, "Uniswap_V3", "10000"),
        ],
      },
    ];
    const expected = [1, 1, 1, null];

    samples.forEach((sample, index) => {
      const hops = countRouteHops({
        segments: groupZeroExFills(sample.fills),
        from: sample.from,
        to: sample.to,
        weth: WETH,
      });

      expect(hops, sample.label).toBe(expected[index]);
    });
  });

  /**
   * @spec AC-012 EC-03
   * @ac AC-012 EC-03
   * @given (1) 출발 DAI·도착 USDC에 구간 DAI→WETH, LINK→USDC뿐인 표본, (2) 출발 DAI·도착 USDC에 구간 DAI→WETH, WETH→USDC, USDC→WETH(순환 포함) 표본
   * @when 홉 수를 계산한다
   * @then (1)은 null이고, (2)는 계산이 끝나 2다
   */
  it("[AC-012][EC-03] 경로를 이루지 못하면 홉 수가 없고 순환이 있어도 계산이 끝난다", () => {
    const disconnected = countRouteHops({
      segments: [
        { from: DAI, to: WETH },
        { from: LINK, to: USDC },
      ],
      from: DAI,
      to: USDC,
      weth: WETH,
    });
    const cyclic = countRouteHops({
      segments: [
        { from: DAI, to: WETH },
        { from: WETH, to: USDC },
        { from: USDC, to: WETH },
      ],
      from: DAI,
      to: USDC,
      weth: WETH,
    });

    expect(disconnected).toBeNull();
    expect(cyclic).toBe(2);
  });

  /**
   * @spec AC-013 EC-09
   * @ac AC-013 EC-09
   * @given 서로 다른 구간에 Uniswap_V3가 두 번, Curve·Balancer_V2가 한 번씩 나오고 그중 하나는 형식 오류 proportionBps다
   * @when 소스 수를 센다
   * @then 3이다
   */
  it("[AC-013][EC-09] 소스 수는 서로 다른 source 이름의 개수이고 형식 오류 fill도 센다", () => {
    const fills = [
      fill(DAI, WETH, "Uniswap_V3", "5000"),
      fill(DAI, USDC, "Curve", "5000"),
      fill(WETH, USDC, "Uniswap_V3", "5000"),
      fill(WETH, USDC, "Balancer_V2", "12.5"),
    ];

    expect(countZeroExSources(fills)).toBe(3);
  });

  /**
   * @spec AC-011 EC-08
   * @ac AC-011 EC-08
   * @given 0x 견적의 route.tokens에 DAI·USDC만 있고 fills에 route.tokens에 없는 주소가 경유 토큰으로 나온다
   * @when 0x 경로 영역 표시 모델을 만든다
   * @then 구간 제목은 DAI·USDC 심볼과 그 주소의 축약 표기(0x1234…abcd)를 쓰고, 구간의 from·to는 소문자 전체 주소다
   */
  it("[AC-011][EC-08] 0x 구간 심볼은 route.tokens에서 찾고 없으면 축약 주소를 쓴다", () => {
    const unknown: Address = "0x1234567890AbCdEf1234567890aBcDeF1234abcd";
    const tokens: ZeroExRouteToken[] = [
      { address: DAI, symbol: "DAI" },
      { address: USDC, symbol: "USDC" },
    ];

    const view = buildZeroExRouteView({
      quote: {
        fills: [
          fill(lower(DAI), unknown, "Uniswap_V3", "10000"),
          fill(unknown, swapCase(USDC), "Curve", "10000"),
        ],
        tokens,
      },
      tokenIn: { address: DAI },
      tokenOut: { address: USDC },
      weth: WETH,
    });

    expect(
      view.segments.map(({ from, to, fromSymbol, toSymbol }) => ({
        from,
        to,
        fromSymbol,
        toSymbol,
      })),
    ).toEqual([
      { from: lower(DAI), to: lower(unknown), fromSymbol: "DAI", toSymbol: "0x1234…abcd" },
      { from: lower(unknown), to: lower(USDC), fromSymbol: "0x1234…abcd", toSymbol: "USDC" },
    ]);
  });

  /**
   * @spec AC-010 AC-014
   * @ac AC-010 AC-014
   * @given 수수료 티어 500인 V3 견적과 사용자가 고른 ETH→USDC
   * @when V3 경로 영역 표시 모델을 만든다
   * @then 구간 하나(ETH 심볼 → USDC 심볼), 막대 하나(source "Uniswap V3", 이름 "Uniswap V3 (0.05%)", fee 500, bps 10000), 홉 1, 소스 1이고 블록이 없다
   */
  it("[AC-010][AC-014] V3 경로는 구간 하나·막대 하나·1홉·소스 1이고 블록이 없다", () => {
    const view = buildV3RouteView({
      quote: { fee: 500 },
      tokenIn: { address: NATIVE_ETH_ADDRESS, symbol: "ETH" },
      tokenOut: { address: USDC, symbol: "USDC" },
    });

    expect(view.segments).toHaveLength(1);
    const [segment] = view.segments;
    expect(segment.fromSymbol).toBe("ETH");
    expect(segment.toSymbol).toBe("USDC");
    expect(segment.sources).toEqual([
      { source: "Uniswap V3", name: "Uniswap V3 (0.05%)", fee: 500, proportionBps: 10000n },
    ]);
    expect(view.hops).toBe(1);
    expect(view.sourceCount).toBe(1);
    expect(view.blockNumber).toBeNull();
  });

  /**
   * @spec AC-014 EC-04
   * @ac AC-014 EC-04
   * @given F13 검증을 통과하는 0x 응답에 blockNumber가 "26535894", "0", 없음, 숫자 타입, "", "-1", "1.5", "0x10"인 표본
   * @when 0x 응답을 파싱한다
   * @then 모든 표본의 결과 status는 blockNumber가 없는 기준 응답과 같고, 앞의 두 표본만 blockNumber가 10진 문자열로 남는다
   */
  it("[AC-014][EC-04] blockNumber는 0 이상의 10진 정수 문자열일 때만 읽고 견적 판정은 바꾸지 않는다", () => {
    const request = quoteRequest();
    const baseline = parseZeroExQuoteResponse(quoteResponse(request), request);
    const samples: { label: string; blockNumber?: unknown; expected: string | undefined }[] = [
      { label: '"26535894"', blockNumber: "26535894", expected: "26535894" },
      { label: '"0"', blockNumber: "0", expected: "0" },
      { label: "없음", expected: undefined },
      { label: "숫자 타입", blockNumber: 26535894, expected: undefined },
      { label: '""', blockNumber: "", expected: undefined },
      { label: '"-1"', blockNumber: "-1", expected: undefined },
      { label: '"1.5"', blockNumber: "1.5", expected: undefined },
      { label: '"0x10"', blockNumber: "0x10", expected: undefined },
    ];

    expect(baseline.status).toBe("ok");
    for (const sample of samples) {
      const response = quoteResponse(request);
      if ("blockNumber" in sample) response.blockNumber = sample.blockNumber;

      const result = parseZeroExQuoteResponse(response, request);

      expect(result.status, sample.label).toBe(baseline.status);
      const blockNumber = result.status === "ok" ? result.quote.blockNumber : undefined;
      expect(blockNumber, sample.label).toBe(sample.expected);
    }
  });

  /**
   * @spec AC-009 EC-09
   * @ac AC-009 EC-09
   * @given F13 검증을 통과하는 0x 응답에서 fill 하나의 proportionBps만 "12.5"다
   * @when 0x 응답을 파싱한다
   * @then 결과 status는 ok이고 그 fill의 proportionBps 문자열이 그대로 남는다
   */
  it("[AC-009][EC-09] proportionBps 형식 오류는 0x 응답 검증 결과를 바꾸지 않는다", () => {
    const request = quoteRequest();
    const response = quoteResponse(request, [
      { from: DAI, to: WETH, source: "Uniswap_V3", proportionBps: "5000" },
      { from: WETH, to: USDC, source: "Uniswap_V3", proportionBps: "5000" },
      { from: DAI, to: USDC, source: "Curve", proportionBps: "12.5" },
    ]);

    const result = parseZeroExQuoteResponse(response, request);

    expect(result.status).toBe("ok");
    const fills = result.status === "ok" ? result.quote.fills : [];
    expect(fills.map((item) => item.proportionBps)).toEqual(["5000", "5000", "12.5"]);
  });
});
