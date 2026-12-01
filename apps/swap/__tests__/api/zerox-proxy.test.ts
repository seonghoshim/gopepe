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

// 골격(T-11). 0x 프록시 라우트(GET /api/0x/[chainId]/price·quote)를 직접 호출해 프록시 응답 쪽 결과만 다룬다.
// mock 경계: 전역 fetch(0x 상류), env stub, 가짜 타이머. 실제 0x 상류는 다루지 않는다(스펙 §2 비목표).
// 프록시 응답을 앱이 0x 사용 불가로 보는 결과(EC-2·EC-5 앱 쪽)는 통합 테스트(T-12)가 맡는다.

// 스펙 EC-2의 상류 시간 제한.
const TIMEOUT_MS = 5_000;
// 스펙 §4.1의 상류 기본 URL과 허용 쿼리.
const UPSTREAM_BASE = "https://api.0x.org/swap/allowance-holder";
const ALLOWED_QUERY_NAMES = ["sellToken", "buyToken", "sellAmount", "slippagePpm", "taker"];

// 0x API 키는 현실적인 길이(32자)의 가짜 값이다.
const API_KEY = "zeroxKey0123456789abcdefghijklmn";

const SITE_HOST = "app.example.com";
const SITE_ORIGIN = "https://app.example.com";

const ETHEREUM = 1;
const SUPPORTED_CHAIN_IDS = [1, 8453, 42161] as const;
const UNSUPPORTED_CHAIN_ID = 10;

const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const TAKER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const OTHER_ADDRESS = "0x1111111111111111111111111111111111111111";

type Endpoint = "price" | "quote";
const ENDPOINTS: Endpoint[] = ["price", "quote"];
const ROUTES = { price: GET_PRICE, quote: GET_QUOTE };

type Query = Record<string, string>;

const VALID_QUERY: Query = {
  sellToken: USDC,
  buyToken: WETH,
  sellAmount: "1000000000",
  slippagePpm: "5000",
  taker: TAKER,
};

// 0x v2 응답 형태의 상류 본문.
const UPSTREAM_BODY = {
  allowanceTarget: "0x0000000000001fF3684f28c67538d4D072C22734",
  buyAmount: "400000000000000000",
  buyToken: WETH,
  liquidityAvailable: true,
  minBuyAmount: "398000000000000000",
  route: {
    fills: [{ from: USDC, to: WETH, source: "Uniswap_V3", proportionBps: "10000" }],
    tokens: [
      { address: USDC, symbol: "USDC" },
      { address: WETH, symbol: "WETH" },
    ],
  },
  sellAmount: "1000000000",
  sellToken: USDC,
  zid: "0x1234567890abcdef12345678",
};

function sameSiteHeaders(): Record<string, string> {
  return { host: SITE_HOST, origin: SITE_ORIGIN };
}

function withoutKey(query: Query, name: string): Query {
  const { [name]: _omitted, ...rest } = query;
  return rest;
}

function callZeroEx(
  endpoint: Endpoint,
  chainId: number,
  query: Query = VALID_QUERY,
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

// 상류 요청 헤더. 전역 fetch 스텁에 넘어온 인자에서 읽는다.
function upstreamHeaders(): Headers[] {
  return vi
    .mocked(globalThis.fetch)
    .mock.calls.filter(([input]) =>
      isUpstreamUrl(input instanceof Request ? input.url : String(input)),
    )
    .map(([input, init]) =>
      input instanceof Request ? input.headers : new Headers(init?.headers),
    );
}

function queryNames(url: URL): string[] {
  return [...new Set(url.searchParams.keys())].sort();
}

function expectOnlyAllowedAndChainId(url: URL, label: string) {
  for (const name of queryNames(url)) {
    expect([...ALLOWED_QUERY_NAMES, "chainId"], `${label} / ${name}`).toContain(name);
  }
  expect(url.searchParams.getAll("chainId"), label).toHaveLength(1);
}

function headersText(response: Response): string {
  return [...response.headers.entries()].map(([name, value]) => `${name}: ${value}`).join("\n");
}

async function expectNoApiKey(response: Response, label: string) {
  expect(await response.text(), label).not.toContain(API_KEY);
  expect(headersText(response), label).not.toContain(API_KEY);
}

// handler가 불리면 resolve하는 상류 라우트를 건다.
function routeUpstreamAndWait(handler: StubHandler): Promise<void> {
  return new Promise((resolve) => {
    routeUpstream((call) => {
      resolve();
      return handler(call);
    });
  });
}

function stubBaseEnv() {
  vi.stubEnv("ZEROX_API_KEY", API_KEY);
  // 상류는 실제 0x URL이다(E2E 빌드 분기 밖).
  vi.stubEnv("NEXT_PUBLIC_E2E_MOCK", undefined);
}

// 표본 반복 사이에도 스텁, 환경 변수, 타이머를 초기화한다.
function resetSample() {
  vi.useRealTimers();
  stub.reset();
  vi.unstubAllEnvs();
  stubBaseEnv();
}

beforeEach(() => {
  stub = installRpcFetchStub();
  stubBaseEnv();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("0x 프록시 — 같은 사이트의 허용 쿼리만 API 키를 붙여 0x로 전달하고 키를 서버 밖으로 내보내지 않는다", () => {
  describe("같은 사이트 요청만 받는다", () => {
    /**
     * @spec DoD-25
     * @given 같은 사이트 표본(Origin이 Host와 일치, Host는 다르지만 Origin이 X-Forwarded-Host와 일치, Origin 없이 Sec-Fetch-Site가 same-origin)과 엔드포인트(price, quote)를 하나씩 반복해 유효한 쿼리로 요청하고 ZEROX_API_KEY가 있다. Origin 표본 2종은 RPC 프록시 테스트와 같다
     * @when GET /api/0x/[chainId]/price 또는 /quote를 호출한다
     * @then 상류로 요청을 전달한다
     * @then 상태 200을 돌려준다
     */
    it("[DoD-25] Origin이 Host 또는 X-Forwarded-Host와 일치하거나, Origin 없이 Sec-Fetch-Site가 same-origin이면 같은 사이트로 보고 전달한다", async () => {
      const samples: [string, Record<string, string>][] = [
        ["Origin = Host", sameSiteHeaders()],
        [
          "Origin = X-Forwarded-Host",
          { host: "10.0.0.5:3000", "x-forwarded-host": SITE_HOST, origin: SITE_ORIGIN },
        ],
        [
          "Origin 없음 + Sec-Fetch-Site same-origin",
          { host: SITE_HOST, "sec-fetch-site": "same-origin" },
        ],
      ];
      for (const [sampleLabel, headers] of samples) {
        for (const endpoint of ENDPOINTS) {
          resetSample();
          const label = `${sampleLabel} / ${endpoint}`;
          routeUpstream(reply.json(UPSTREAM_BODY));

          const response = await callZeroEx(endpoint, ETHEREUM, VALID_QUERY, headers);

          expect(upstreamUrls(), label).toHaveLength(1);
          expect(response.status, label).toBe(200);
        }
      }
    });

    /**
     * @spec DoD-25
     * @given 거절 표본(RPC 프록시 테스트와 같은 Origin 거절 표본 중 Origin이 있는 6종(Host·X-Forwarded-Host와 모두 다른 사이트의 Origin, 같은 사이트 호스트를 부분 문자열로 포함한 Origin, 같은 사이트 호스트로 끝나는 다른 도메인 Origin, 포트가 다른 Origin, null Origin, 형식 오류 Origin), 다른 사이트 Origin과 Sec-Fetch-Site same-origin이 함께 있음, Origin과 Sec-Fetch-Site가 모두 없음, Origin 없이 Sec-Fetch-Site가 same-site·cross-site·none)과 엔드포인트(price, quote)를 하나씩 반복해 그 외에는 유효한 요청을 보낸다
     * @when GET /api/0x/[chainId]/price 또는 /quote를 호출한다
     * @then 상태 403을 돌려준다
     * @then 상류 호출이 0회다
     */
    it("[DoD-25] 다른 사이트 Origin, Origin과 Sec-Fetch-Site가 모두 없는 요청, Origin 없이 same-origin이 아닌 Sec-Fetch-Site 요청은 403을 돌려주고 상류로 전달하지 않는다", async () => {
      const samples: { label: string; origin?: string; secFetchSite?: string }[] = [
        { label: "다른 사이트 Origin", origin: "https://other-site.test" },
        { label: "부분 문자열 Origin", origin: "https://app.example.com.evil.test" },
        { label: "접미 일치 Origin", origin: "https://evilapp.example.com" },
        { label: "포트가 다른 Origin", origin: "https://app.example.com:8443" },
        { label: "null Origin", origin: "null" },
        { label: "형식 오류 Origin", origin: "app.example.com" },
        {
          label: "다른 사이트 Origin + Sec-Fetch-Site same-origin",
          origin: "https://other-site.test",
          secFetchSite: "same-origin",
        },
        { label: "Origin·Sec-Fetch-Site 모두 없음" },
        { label: "Origin 없음 + Sec-Fetch-Site same-site", secFetchSite: "same-site" },
        { label: "Origin 없음 + Sec-Fetch-Site cross-site", secFetchSite: "cross-site" },
        { label: "Origin 없음 + Sec-Fetch-Site none", secFetchSite: "none" },
      ];
      for (const sample of samples) {
        for (const endpoint of ENDPOINTS) {
          resetSample();
          const label = `${sample.label} / ${endpoint}`;
          routeUpstream(reply.json(UPSTREAM_BODY));
          const headers: Record<string, string> = {
            host: SITE_HOST,
            "x-forwarded-host": SITE_HOST,
          };
          if (sample.origin !== undefined) {
            headers.origin = sample.origin;
          }
          if (sample.secFetchSite !== undefined) {
            headers["sec-fetch-site"] = sample.secFetchSite;
          }

          const response = await callZeroEx(endpoint, ETHEREUM, VALID_QUERY, headers);

          expect(response.status, label).toBe(403);
          expect(stub.calls(), label).toHaveLength(0);
        }
      }
    });
  });

  describe("허용 쿼리만 인증·버전 헤더를 붙여 상류로 전달한다", () => {
    /**
     * @spec DoD-26 DoD-27 DoD-31
     * @given 서버 환경 변수 ZEROX_API_KEY가 있고, 같은 사이트에서 체인 경로 표본(Ethereum 1, Base 8453, Arbitrum 42161)과 엔드포인트(price, quote)를 하나씩 반복해 허용 쿼리(sellToken, buyToken, sellAmount, slippagePpm, taker)를 모두 담아 요청한다
     * @when GET /api/0x/[chainId]/price 또는 /quote를 호출한다
     * @then 상류 URL은 엔드포인트에 따라 https://api.0x.org/swap/allowance-holder/price 또는 /quote다
     * @then 상류 URL에 허용 쿼리 다섯 개가 요청 값 그대로 있다
     * @then 상류 쿼리 chainId가 경로의 체인 ID와 같다
     * @then 상류 URL에 허용 쿼리 5개와 경로에서 온 chainId 외의 쿼리가 없다
     * @then 상류 요청의 0x-api-key 헤더가 ZEROX_API_KEY 값이다
     * @then 상류 요청의 0x-version 헤더가 v2다
     * @then 상태 200과 상류 0x 응답 JSON을 그대로 돌려준다
     */
    it("[DoD-26][DoD-27][DoD-31] 허용 쿼리를 경로의 체인 ID, 인증·버전 헤더와 함께 0x 상류로 전달하고 0x 응답을 그대로 돌려준다", async () => {
      for (const chainId of SUPPORTED_CHAIN_IDS) {
        for (const endpoint of ENDPOINTS) {
          resetSample();
          const label = `chain ${chainId} / ${endpoint}`;
          routeUpstream(reply.json(UPSTREAM_BODY));

          const response = await callZeroEx(endpoint, chainId);

          const urls = upstreamUrls();
          expect(urls, label).toHaveLength(1);
          const [url] = urls;
          expect(`${url.origin}${url.pathname}`, label).toBe(`${UPSTREAM_BASE}/${endpoint}`);
          for (const name of ALLOWED_QUERY_NAMES) {
            expect(url.searchParams.getAll(name), `${label} / ${name}`).toEqual([
              VALID_QUERY[name],
            ]);
          }
          expect(url.searchParams.getAll("chainId"), label).toEqual([String(chainId)]);
          expect(queryNames(url), label).toEqual([...ALLOWED_QUERY_NAMES, "chainId"].sort());

          const [headers] = upstreamHeaders();
          expect(headers.get("0x-api-key"), label).toBe(API_KEY);
          expect(headers.get("0x-version"), label).toBe("v2");

          expect(response.status, label).toBe(200);
          expect(await response.json(), label).toEqual(UPSTREAM_BODY);
        }
      }
    });

    /**
     * @spec DoD-26
     * @given 같은 사이트에서 유효한 허용 쿼리와 함께 허용 밖 쿼리 표본(swapFeeBps, swapFeeRecipient, excludedSources, 임의 이름의 쿼리, 클라이언트가 보낸 chainId(경로와 다른 값))을 담아 엔드포인트(price, quote)를 하나씩 반복해 요청하고 ZEROX_API_KEY가 있다
     * @when GET /api/0x/[chainId]/price 또는 /quote를 호출한다
     * @then 요청을 거절하지 않고 상류로 전달한다
     * @then 상류 URL에 허용 쿼리 5개와 경로에서 온 chainId 외의 쿼리가 없다
     * @then 상류 chainId는 경로 값이다
     */
    it("[DoD-26] 허용 밖 쿼리는 거절하지 않고 상류 URL에서 뺀다", async () => {
      const extras: [string, Query][] = [
        ["swapFeeBps", { swapFeeBps: "100" }],
        ["swapFeeRecipient", { swapFeeRecipient: OTHER_ADDRESS }],
        ["excludedSources", { excludedSources: "Uniswap_V3" }],
        ["임의 이름", { someUnknownParam: "value" }],
        ["클라이언트 chainId", { chainId: String(UNSUPPORTED_CHAIN_ID) }],
      ];
      for (const [extraLabel, extra] of extras) {
        for (const endpoint of ENDPOINTS) {
          resetSample();
          const label = `${extraLabel} / ${endpoint}`;
          routeUpstream(reply.json(UPSTREAM_BODY));

          const response = await callZeroEx(endpoint, ETHEREUM, { ...VALID_QUERY, ...extra });

          expect(response.status, label).toBe(200);
          const urls = upstreamUrls();
          expect(urls, label).toHaveLength(1);
          const [url] = urls;
          expectOnlyAllowedAndChainId(url, label);
          expect(url.searchParams.get("chainId"), label).toBe(String(ETHEREUM));
        }
      }
    });

    /**
     * @spec DoD-26
     * @given 같은 사이트에서 선택 쿼리 경계 표본(price에 taker 없음, slippagePpm이 "0", slippagePpm 없음)을 하나씩 반복해 그 외에는 유효한 요청을 보내고 ZEROX_API_KEY가 있다
     * @when GET /api/0x/[chainId]/price 또는 /quote를 호출한다
     * @then 상태 400이 아니고 상류로 전달한다
     * @then 상류 URL에 허용 쿼리 5개와 경로에서 온 chainId 외의 쿼리가 없다
     */
    it("[DoD-26] price의 taker 생략과 0 이상 정수 slippagePpm은 쿼리 오류가 아니다", async () => {
      const samples: { label: string; endpoints: Endpoint[]; query: Query }[] = [
        {
          label: "price taker 없음",
          endpoints: ["price"],
          query: withoutKey(VALID_QUERY, "taker"),
        },
        {
          label: "slippagePpm 0",
          endpoints: ENDPOINTS,
          query: { ...VALID_QUERY, slippagePpm: "0" },
        },
        {
          label: "slippagePpm 없음",
          endpoints: ENDPOINTS,
          query: withoutKey(VALID_QUERY, "slippagePpm"),
        },
      ];
      for (const sample of samples) {
        for (const endpoint of sample.endpoints) {
          resetSample();
          const label = `${sample.label} / ${endpoint}`;
          routeUpstream(reply.json(UPSTREAM_BODY));

          const response = await callZeroEx(endpoint, ETHEREUM, sample.query);

          expect(response.status, label).not.toBe(400);
          const urls = upstreamUrls();
          expect(urls, label).toHaveLength(1);
          expectOnlyAllowedAndChainId(urls[0], label);
        }
      }
    });

    /**
     * @spec DoD-26
     * @given 같은 사이트에서 §4.1 쿼리 오류 표본(sellToken·buyToken·sellAmount 각각 누락, quote의 taker 누락, sellToken·buyToken·taker 각각이 0x와 hex 40자가 아님(0x 없음, hex 39자, hex 41자, hex 아닌 문자), sellAmount가 양의 정수 문자열이 아님(0, 음수, 소수, 지수 표기, 숫자 아닌 문자, 빈 문자열), slippagePpm이 0 이상의 정수 문자열이 아님(음수, 소수, 숫자 아닌 문자, 빈 문자열))을 하나씩 반복해 요청하고 ZEROX_API_KEY가 있다. quote의 taker 누락 표본은 quote 엔드포인트로만, 나머지 표본은 price·quote 두 엔드포인트로 각각 보낸다
     * @when GET /api/0x/[chainId]/price 또는 /quote를 호출한다
     * @then 상태 400을 돌려준다
     * @then 상류 호출이 0회다
     */
    it("[DoD-26] §4.1 쿼리 오류는 400을 돌려주고 상류로 전달하지 않는다", async () => {
      const hex40 = "a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
      const badAddresses: [string, string][] = [
        ["0x 없음", hex40],
        ["hex 39자", `0x${hex40.slice(1)}`],
        ["hex 41자", `0x${hex40}0`],
        ["hex 아닌 문자", `0x${hex40.slice(1)}g`],
      ];
      const samples: { label: string; endpoints: Endpoint[]; query: Query }[] = [
        ...["sellToken", "buyToken", "sellAmount"].map((name) => ({
          label: `${name} 누락`,
          endpoints: ENDPOINTS,
          query: withoutKey(VALID_QUERY, name),
        })),
        {
          label: "quote taker 누락",
          endpoints: ["quote"],
          query: withoutKey(VALID_QUERY, "taker"),
        },
        ...["sellToken", "buyToken", "taker"].flatMap((name) =>
          badAddresses.map(([form, value]) => ({
            label: `${name} ${form}`,
            endpoints: ENDPOINTS,
            query: { ...VALID_QUERY, [name]: value },
          })),
        ),
        ...["0", "-1", "1.5", "1e18", "abc", ""].map((value) => ({
          label: `sellAmount "${value}"`,
          endpoints: ENDPOINTS,
          query: { ...VALID_QUERY, sellAmount: value },
        })),
        ...["-1", "0.5", "abc", ""].map((value) => ({
          label: `slippagePpm "${value}"`,
          endpoints: ENDPOINTS,
          query: { ...VALID_QUERY, slippagePpm: value },
        })),
      ];
      for (const sample of samples) {
        for (const endpoint of sample.endpoints) {
          resetSample();
          const label = `${sample.label} / ${endpoint}`;
          routeUpstream(reply.json(UPSTREAM_BODY));

          const response = await callZeroEx(endpoint, ETHEREUM, sample.query);

          expect(response.status, label).toBe(400);
          expect(stub.calls(), label).toHaveLength(0);
        }
      }
    });
  });

  describe("거절 조건이 겹치면 체인, Origin, 쿼리, 키, 상류 순서로 판정한다", () => {
    /**
     * @spec DoD-25
     * @given 지원하지 않는 chainId에 다른 사이트 Origin을 함께 담아 요청한다
     * @when GET /api/0x/[chainId]/quote를 호출한다
     * @then 상태 404를 돌려준다
     * @then 상류 호출이 0회다
     */
    it("[DoD-25] 체인 판정이 Origin 판정보다 먼저다", async () => {
      routeUpstream(reply.json(UPSTREAM_BODY));

      const response = await callZeroEx("quote", UNSUPPORTED_CHAIN_ID, VALID_QUERY, {
        host: SITE_HOST,
        origin: "https://other-site.test",
      });

      expect(response.status).toBe(404);
      expect(stub.calls()).toHaveLength(0);
    });

    /**
     * @spec DoD-25 DoD-26
     * @given 지원 체인에 다른 사이트 Origin과 쿼리 오류(sellAmount 누락)를 함께 담아 요청한다
     * @when GET /api/0x/[chainId]/quote를 호출한다
     * @then 상태 403을 돌려준다
     * @then 상류 호출이 0회다
     */
    it("[DoD-25][DoD-26] Origin 판정이 쿼리 판정보다 먼저다", async () => {
      routeUpstream(reply.json(UPSTREAM_BODY));

      const response = await callZeroEx("quote", ETHEREUM, withoutKey(VALID_QUERY, "sellAmount"), {
        host: SITE_HOST,
        origin: "https://other-site.test",
      });

      expect(response.status).toBe(403);
      expect(stub.calls()).toHaveLength(0);
    });

    /**
     * @spec DoD-26 EC-5
     * @given 같은 사이트에서 지원 체인에 쿼리 오류(sellAmount 누락)를 담아 요청하고 ZEROX_API_KEY가 없다
     * @when GET /api/0x/[chainId]/quote를 호출한다
     * @then 상태 400을 돌려준다
     * @then 상류 호출이 0회다
     */
    it("[DoD-26][EC-5] 쿼리 판정이 키 판정보다 먼저다", async () => {
      vi.stubEnv("ZEROX_API_KEY", undefined);
      routeUpstream(reply.json(UPSTREAM_BODY));

      const response = await callZeroEx("quote", ETHEREUM, withoutKey(VALID_QUERY, "sellAmount"));

      expect(response.status).toBe(400);
      expect(stub.calls()).toHaveLength(0);
    });
  });

  describe("0x를 쓸 수 없으면 원인별 오류 상태를 돌려준다", () => {
    /**
     * @spec EC-5
     * @given 같은 사이트에서 유효한 쿼리로 요청하고, 키 표본(ZEROX_API_KEY 없음, 빈 값)을 하나씩 반복한다
     * @when GET /api/0x/[chainId]/price 또는 /quote를 호출한다
     * @then 상태 503을 돌려준다
     * @then 상류 호출이 0회다
     */
    it("[EC-5] 키가 없으면 503을 돌려주고 상류로 전달하지 않는다", async () => {
      const keys: [string, string | undefined][] = [
        ["없음", undefined],
        ["빈 값", ""],
      ];
      for (const [keyLabel, key] of keys) {
        for (const endpoint of ENDPOINTS) {
          resetSample();
          const label = `키 ${keyLabel} / ${endpoint}`;
          vi.stubEnv("ZEROX_API_KEY", key);
          routeUpstream(reply.json(UPSTREAM_BODY));

          const response = await callZeroEx(endpoint, ETHEREUM);

          expect(response.status, label).toBe(503);
          expect(stub.calls(), label).toHaveLength(0);
        }
      }
    });

    /**
     * @spec EC-5
     * @given ZEROX_API_KEY가 있고 같은 사이트에서 유효한 쿼리로 요청하며, 상류 실패 표본(4xx, 5xx, 429, 네트워크 오류, 상태 200의 비JSON 본문)을 하나씩 반복한다. 상류 오류 본문에는 키 값을 넣은 표본을 포함한다
     * @when GET /api/0x/[chainId]/price 또는 /quote를 호출한다
     * @then 상태 502를 돌려준다
     * @then 응답 본문과 헤더에 ZEROX_API_KEY 값이 없다
     */
    it("[EC-5] 상류 HTTP 오류·429·네트워크 오류·비JSON 응답은 502를 돌려주고 키를 노출하지 않는다", async () => {
      const failures: [string, StubHandler][] = [
        [
          "4xx",
          reply.json(
            { name: "INPUT_INVALID", message: `bad request for key ${API_KEY}` },
            { status: 400 },
          ),
        ],
        ["401 키 포함", reply.text(`invalid 0x-api-key: ${API_KEY}`, 401)],
        ["5xx", reply.text(`upstream failure ${API_KEY}`, 500)],
        ["429", reply.json({ name: "RATE_LIMITED", key: API_KEY }, { status: 429 })],
        ["네트워크 오류", reply.networkError(`connect failed with key ${API_KEY}`)],
        ["200 비JSON", reply.text(`<html>${API_KEY}</html>`, 200, "text/html")],
      ];
      for (const [failureLabel, handler] of failures) {
        for (const endpoint of ENDPOINTS) {
          resetSample();
          const label = `${failureLabel} / ${endpoint}`;
          routeUpstream(handler);

          const response = await callZeroEx(endpoint, ETHEREUM);

          expect(upstreamUrls(), label).toHaveLength(1);
          expect(response.status, label).toBe(502);
          await expectNoApiKey(response, label);
        }
      }
    });

    /**
     * @spec EC-2 EC-5
     * @given ZEROX_API_KEY가 있고 같은 사이트에서 유효한 쿼리로 요청하며, 상류가 응답하지 않은 채 가짜 타이머로 5초를 넘긴다
     * @when GET /api/0x/[chainId]/price 또는 /quote를 호출한다
     * @then 상태 504를 돌려준다
     * @then 응답 본문과 헤더에 ZEROX_API_KEY 값이 없다
     */
    it("[EC-2][EC-5] 상류 요청이 5초를 넘기면 504를 돌려준다", async () => {
      const stalls: [string, StubHandler][] = [
        ["응답 없음", reply.hang()],
        ["본문 지연", reply.stallBody()],
      ];
      for (const [stallLabel, handler] of stalls) {
        for (const endpoint of ENDPOINTS) {
          resetSample();
          const label = `${stallLabel} / ${endpoint}`;
          vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
          const called = routeUpstreamAndWait(handler);
          let settled = false;
          const pending = callZeroEx(endpoint, ETHEREUM).finally(() => {
            settled = true;
          });
          await called;

          await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
          expect(settled, `${label} (5초 직전)`).toBe(false);
          await vi.advanceTimersByTimeAsync(1);
          const response = await pending;
          vi.useRealTimers();

          expect(response.status, label).toBe(504);
          await expectNoApiKey(response, label);
        }
      }
    });

    /**
     * @spec EC-2
     * @given ZEROX_API_KEY가 있고 같은 사이트에서 유효한 쿼리로 요청하며, 상류가 가짜 타이머로 5초가 되기 직전에 성공 응답한다
     * @when GET /api/0x/[chainId]/price 또는 /quote를 호출한다
     * @then 상태 504가 아니라 200과 상류 0x 응답 JSON을 그대로 돌려준다
     */
    it("[EC-2] 상류가 5초 안에 응답하면 시간 초과로 보지 않는다", async () => {
      for (const endpoint of ENDPOINTS) {
        resetSample();
        const label = endpoint;
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const called = routeUpstreamAndWait(
          () =>
            new Promise<Response>((resolve) => {
              setTimeout(() => resolve(Response.json(UPSTREAM_BODY)), TIMEOUT_MS - 1);
            }),
        );
        const pending = callZeroEx(endpoint, ETHEREUM);
        await called;

        await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
        const response = await pending;
        vi.useRealTimers();

        expect(response.status, label).toBe(200);
        expect(await response.json(), label).toEqual(UPSTREAM_BODY);
      }
    });
  });
});
