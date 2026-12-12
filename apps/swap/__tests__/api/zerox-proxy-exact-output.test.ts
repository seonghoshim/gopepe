// @vitest-environment node
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as GET_PRICE } from "@/app/api/0x/[chainId]/price/route";
import { GET as GET_QUOTE } from "@/app/api/0x/[chainId]/quote/route";

import {
  installRpcFetchStub,
  reply,
  type RpcFetchStub,
  type StubHandler,
} from "../support/rpc-fetch-stub";

// 0x 프록시 라우트(GET /api/0x/[chainId]/price·quote)를 직접 호출해 buyAmount(받는 금액 지정) 쿼리 처리만 다룬다.
// mock 경계: 전역 fetch(0x 상류), env stub. 실제 0x 상류는 다루지 않는다.
// 헬퍼는 __tests__/api/zerox-proxy.test.ts와 같은 방식이다(그 파일은 헬퍼를 export하지 않는다).

// Spec §4.1의 상류 기본 URL.
const UPSTREAM_BASE = "https://api.0x.org/swap/allowance-holder";

// 0x API 키는 현실적인 길이(32자)의 가짜 값이다.
const API_KEY = "zeroxKey0123456789abcdefghijklmn";

const SITE_HOST = "app.example.com";
const SITE_ORIGIN = "https://app.example.com";

const ETHEREUM = 1;
const BASE = 8453;
const UNSUPPORTED_CHAIN_ID = 10;

const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const TAKER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

const BUY_AMOUNT = "1000000";

type Endpoint = "price" | "quote";
const ENDPOINTS: Endpoint[] = ["price", "quote"];
const ROUTES = { price: GET_PRICE, quote: GET_QUOTE };

type Query = Record<string, string>;

// WETH를 보내고 USDC 1 USDC(1000000)를 받는 받는 금액 지정 요청.
const BUY_QUERY: Query = {
  sellToken: WETH,
  buyToken: USDC,
  buyAmount: BUY_AMOUNT,
  slippagePpm: "5000",
  taker: TAKER,
};

// 0x v2 받는 금액 지정 응답 형태의 상류 본문.
const UPSTREAM_BODY = {
  allowanceTarget: "0x0000000000001fF3684f28c67538d4D072C22734",
  buyAmount: BUY_AMOUNT,
  buyToken: USDC,
  liquidityAvailable: true,
  maxSellAmount: "400000000000000",
  route: {
    fills: [{ from: WETH, to: USDC, source: "Uniswap_V3", proportionBps: "10000" }],
    tokens: [
      { address: WETH, symbol: "WETH" },
      { address: USDC, symbol: "USDC" },
    ],
  },
  sellAmount: "398000000000000",
  sellToken: WETH,
  zid: "0x1234567890abcdef12345678",
};

function sameSiteHeaders(): Record<string, string> {
  return { host: SITE_HOST, origin: SITE_ORIGIN };
}

function callZeroEx(
  endpoint: Endpoint,
  chainId: number,
  query: Query,
  headers: Record<string, string> = sameSiteHeaders(),
): Promise<Response> {
  const id = String(chainId);
  const search = new URLSearchParams(query).toString();
  const request = new NextRequest(`${SITE_ORIGIN}/api/0x/${id}/${endpoint}?${search}`, {
    method: "GET",
    headers,
  });
  return ROUTES[endpoint](request, { params: Promise.resolve({ chainId: id }) });
}

function isUpstreamUrl(url: string): boolean {
  return url.startsWith(`${UPSTREAM_BASE}/`);
}

let stub: RpcFetchStub;

function routeUpstream(handler: StubHandler) {
  stub.routeMatch(isUpstreamUrl, handler);
}

function upstreamUrls(): URL[] {
  return stub
    .calls()
    .filter((call) => isUpstreamUrl(call.url))
    .map((call) => new URL(call.url));
}

function stubBaseEnv() {
  vi.stubEnv("ZEROX_API_KEY", API_KEY);
  // 상류는 실제 0x URL이다(E2E 빌드 분기 밖).
  vi.stubEnv("NEXT_PUBLIC_E2E_MOCK", undefined);
}

// 표본 반복 사이에도 스텁과 환경 변수를 초기화한다.
function resetSample() {
  stub.reset();
  vi.unstubAllEnvs();
  stubBaseEnv();
}

beforeEach(() => {
  stub = installRpcFetchStub();
  stubBaseEnv();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("0x 프록시 buyAmount — 보내는 양과 받는 양 중 정확히 하나만 허용해 업스트림에 전달한다", () => {
  /**
   * @spec AC-027
   * @ac AC-027
   * @given 유효한 chainId·토큰·buyAmount=1000000 요청, 업스트림 fetch 스텁
   * @when 프록시 라우트를 호출한다
   * @then 업스트림 URL 쿼리에 buyAmount=1000000이 있고 sellAmount가 없으며 응답이 업스트림 본문을 전달한다
   */
  it("[AC-027] buyAmount 요청은 업스트림 쿼리에 그대로 전달된다", async () => {
    for (const endpoint of ENDPOINTS) {
      resetSample();
      const label = endpoint;
      routeUpstream(reply.json(UPSTREAM_BODY));

      const response = await callZeroEx(endpoint, ETHEREUM, BUY_QUERY);

      const urls = upstreamUrls();
      expect(urls, label).toHaveLength(1);
      const [url] = urls;
      expect(`${url.origin}${url.pathname}`, label).toBe(`${UPSTREAM_BASE}/${endpoint}`);
      expect(url.searchParams.getAll("buyAmount"), label).toEqual([BUY_AMOUNT]);
      expect(url.searchParams.has("sellAmount"), label).toBe(false);

      expect(response.status, label).toBe(200);
      expect(await response.json(), label).toEqual(UPSTREAM_BODY);
    }
  });

  /**
   * @spec AC-027
   * @ac AC-027
   * @given ① 둘 다 있음 ② 둘 다 없음
   * @when 프록시 라우트를 호출한다
   * @then 두 경우 모두 400이고 업스트림 fetch가 호출되지 않는다
   */
  it("[AC-027] sellAmount와 buyAmount가 둘 다 있거나 둘 다 없으면 400이다", async () => {
    const { buyAmount: _omitted, ...withoutAmount } = BUY_QUERY;
    const samples: [string, Query][] = [
      ["둘 다 있음", { ...BUY_QUERY, sellAmount: "1000000000" }],
      ["둘 다 없음", withoutAmount],
    ];
    for (const [sampleLabel, query] of samples) {
      for (const endpoint of ENDPOINTS) {
        resetSample();
        const label = `${sampleLabel} / ${endpoint}`;
        routeUpstream(reply.json(UPSTREAM_BODY));

        const response = await callZeroEx(endpoint, ETHEREUM, query);

        expect(response.status, label).toBe(400);
        expect(stub.calls(), label).toHaveLength(0);
      }
    }
  });

  /**
   * @spec AC-027
   * @ac AC-027
   * @given buyAmount ① '0' ② '-1' ③ '1.5' ④ 'abc' ⑤ ''
   * @when 프록시 라우트를 호출한다
   * @then 모두 400이고 업스트림 fetch가 호출되지 않는다
   */
  it("[AC-027] buyAmount가 양의 정수 문자열이 아니면 400이다", async () => {
    const invalidAmounts = ["0", "-1", "1.5", "abc", ""];
    for (const buyAmount of invalidAmounts) {
      for (const endpoint of ENDPOINTS) {
        resetSample();
        const label = `buyAmount '${buyAmount}' / ${endpoint}`;
        routeUpstream(reply.json(UPSTREAM_BODY));

        const response = await callZeroEx(endpoint, ETHEREUM, { ...BUY_QUERY, buyAmount });

        expect(response.status, label).toBe(400);
        expect(stub.calls(), label).toHaveLength(0);
      }
    }
  });

  /**
   * @spec AC-027
   * @ac AC-027
   * @given 모두 buyAmount='1.5'(쿼리 오류)인 요청 ① 경로 chainId가 미지원 체인 ② 지원 체인, Origin이 허용 목록 밖 ③ 지원 체인·허용 Origin, ZEROX_API_KEY 없음
   * @when 프록시 라우트를 호출한다
   * @then ① 404 ② 403 ③ 400(쿼리 검사가 키 검사보다 먼저)이고 세 경우 모두 업스트림 fetch가 호출되지 않는다
   */
  it("[AC-027] buyAmount 쿼리 오류는 체인 → Origin → 쿼리 → 키 순서로 판정한다", async () => {
    const invalidQuery: Query = { ...BUY_QUERY, buyAmount: "1.5" };
    const otherSiteHeaders = { host: SITE_HOST, origin: "https://other-site.test" };
    const samples: {
      label: string;
      chainId: number;
      headers: Record<string, string>;
      withoutKey: boolean;
      status: number;
    }[] = [
      {
        label: "미지원 체인",
        chainId: UNSUPPORTED_CHAIN_ID,
        headers: sameSiteHeaders(),
        withoutKey: false,
        status: 404,
      },
      {
        label: "허용 밖 Origin",
        chainId: ETHEREUM,
        headers: otherSiteHeaders,
        withoutKey: false,
        status: 403,
      },
      {
        label: "키 없음",
        chainId: ETHEREUM,
        headers: sameSiteHeaders(),
        withoutKey: true,
        status: 400,
      },
    ];
    for (const sample of samples) {
      for (const endpoint of ENDPOINTS) {
        resetSample();
        const label = `${sample.label} / ${endpoint}`;
        if (sample.withoutKey) {
          vi.stubEnv("ZEROX_API_KEY", undefined);
        }
        routeUpstream(reply.json(UPSTREAM_BODY));

        const response = await callZeroEx(endpoint, sample.chainId, invalidQuery, sample.headers);

        expect(response.status, label).toBe(sample.status);
        expect(stub.calls(), label).toHaveLength(0);
      }
    }
  });

  /**
   * @spec AC-027
   * @ac AC-027
   * @given 지원 체인·허용 Origin·키 있음, 쿼리 sellToken·buyToken·buyAmount=1000000에 허용되지 않은 키 foo=bar와 chainId=8453을 더한 요청, 업스트림 fetch 스텁
   * @when 프록시 라우트를 호출한다
   * @then 응답이 200이고 상류 URL 쿼리에 buyAmount=1000000과 경로의 chainId가 있으며 foo와 클라이언트 chainId 값 8453이 없다
   */
  it("[AC-027] 허용되지 않은 쿼리 키는 버리고 buyAmount는 상류에 전달한다", async () => {
    const query: Query = {
      sellToken: WETH,
      buyToken: USDC,
      buyAmount: BUY_AMOUNT,
      foo: "bar",
      chainId: String(BASE),
    };
    // quote는 taker가 필수이므로 taker만 더한다(허용 쿼리, 판정 대상 아님).
    const queries: Record<Endpoint, Query> = { price: query, quote: { ...query, taker: TAKER } };
    for (const endpoint of ENDPOINTS) {
      resetSample();
      const label = endpoint;
      routeUpstream(reply.json(UPSTREAM_BODY));

      const response = await callZeroEx(endpoint, ETHEREUM, queries[endpoint]);

      expect(response.status, label).toBe(200);
      const urls = upstreamUrls();
      expect(urls, label).toHaveLength(1);
      const [url] = urls;
      expect(url.searchParams.getAll("buyAmount"), label).toEqual([BUY_AMOUNT]);
      expect(url.searchParams.getAll("chainId"), label).toEqual([String(ETHEREUM)]);
      expect(url.searchParams.has("foo"), label).toBe(false);
      expect(url.searchParams.getAll("chainId"), label).not.toContain(String(BASE));
    }
  });
});
