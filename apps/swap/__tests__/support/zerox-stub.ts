import { type Address, type Hex, encodeFunctionData, parseAbi } from "viem";

import type { HoldGate } from "./rpc-balance-stub";
import type { RpcFetchStub, StubCall } from "./rpc-fetch-stub";

// T-9(zerox-quote) 0x 프록시 응답 스텁.
// mock 경계: 전역 fetch URL 라우팅 스텁에 앱의 0x 프록시(`/api/0x/<체인>/price|quote?...`) 응답을 더한 것이다.
// 프록시 라우트 자체(판정 순서·헤더·상류 전달)는 거치지 않으며 실제 0x 응답 형태를 증명하지 못한다.
// 응답 본문 형태는 T-1 (a)에서 확인한 0x v2 allowance-holder 형태를 따른다.
// - `liquidityAvailable: false` 응답은 `liquidityAvailable`·`zid`만 가진다
// - `allowanceTarget`은 보내는 토큰이 ETH이면 null
// - `route.fills[].proportionBps`는 문자열, `route.tokens`는 `{ address, symbol }`이고 보내는·받는 토큰을 포함한다
// - `/price`에는 `transaction`이 없고 `/quote`에만 `transaction { to, data, gas, gasPrice, value }`가 있다
// 기본 응답은 503(키 없음)이다(DoD-28: 기존 테스트는 `ZEROX_API_KEY`가 없는 환경이 된다).
// exact-output §4.2: 쿼리에 `buyAmount`가 있으면(받는 금액 지정) `buyAmount`는 쿼리 값 그대로, `sellAmount`는 옵션 값,
// `maxSellAmount`는 옵션 값(생략하면 sellAmount, null이면 필드 없음)이다. 쿼리에 `buyAmount`가 없으면(exact-in) 본문은 이전과 같다.

export const ZEROX_PROXY_PREFIX = "/api/0x/";

// 0x 요청의 ETH 주소 표기(스펙 §4.1)
export const STUB_ZEROX_NATIVE_ADDRESS: Address = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
// AllowanceHolder 주소(T-1 (a): Ethereum·Base·Arbitrum 동일)
export const STUB_ALLOWANCE_HOLDER: Address = "0x0000000000001fF3684f28c67538d4D072C22734";
// §4.2 허용 목록 밖 주소 표본
export const STUB_ZEROX_OUTSIDE_ADDRESS: Address = "0x000000000000000000000000000000000000bEEF";

export const STUB_ZEROX_ZID: Hex =
  "0x7a65726f78737475620000000000000000000000000000000000000000000000";
export const STUB_ZEROX_BLOCK_NUMBER = "20000000";
export const STUB_ZEROX_GAS = "200000";
export const STUB_ZEROX_GAS_PRICE = "1000000000";
export const STUB_ZEROX_FILL_SOURCE = "Stub_Source";

// 기본 `transaction.data`를 만드는 가짜 실행기 호출 형태(E2E 가짜 실행기 `fakeSwap` selector `0xdf57da0e`와 같은 ABI)
export const stubZeroxExecutorAbi = parseAbi([
  "function fakeSwap(address sellToken, uint256 sellAmount, address buyToken, uint256 buyAmount) payable",
]);

export type ZeroxEndpoint = "price" | "quote";

export type ZeroxRequest = {
  // 받은 순서(0부터)
  seq: number;
  // fetch에 넘긴 URL 원문
  url: string;
  // 경로(쿼리 제외)
  path: string;
  // 경로의 체인 ID. 숫자가 아니면 undefined
  chainId: number | undefined;
  // 경로의 엔드포인트. price·quote가 아니면 undefined
  endpoint: ZeroxEndpoint | undefined;
  // 파싱한 쿼리(같은 이름이 여러 번이면 마지막 값)
  query: Record<string, string>;
  // 쿼리 문자열 원문(`?` 제외)
  rawQuery: string;
  // 받은 시각(`Date.now()`, 가짜 타이머에서는 가짜 시계)
  at: number;
  // 응답 전 pending, 2xx 응답이면 ok, 그 밖 응답·네트워크 오류·abort면 failed
  status: "pending" | "ok" | "failed";
  // 응답한 HTTP 상태. 응답 전이거나 네트워크 오류·abort면 undefined
  responseStatus: number | undefined;
  signal: AbortSignal | undefined;
};

export type ZeroxReply =
  | { kind: "json"; status: number; body: unknown }
  | { kind: "network-error"; message: string };

// 요청마다 응답을 정한다. 응답 시점(붙잡기·지연이 끝난 뒤)의 규칙으로 응답한다.
export type ZeroxResponder = (request: ZeroxRequest) => ZeroxReply;
export type ZeroxRequestMatcher = (request: ZeroxRequest) => boolean;

export type ZeroxFill = { from: string; to: string; source: string; proportionBps: string };
export type ZeroxRouteToken = { address: string; symbol: string };
export type ZeroxTransaction = {
  to: string;
  data: string;
  gas: string;
  gasPrice: string;
  value: string;
};

export type ZeroxLiquidityOptions = {
  // 받는 양(raw). 보내는 금액 지정(쿼리에 sellAmount) 요청에는 필수다.
  // 받는 금액 지정(쿼리에 buyAmount) 요청에는 쓰지 않고 쿼리의 buyAmount를 그대로 돌려준다
  // (불일치 표본은 `zeroxLiquidityBody` 결과를 고쳐 `zeroxReply.json`으로 돌려준다).
  buyAmount?: bigint | string;
  // 최소 받는 양(raw). 생략하면 보내는 금액 지정은 buyAmount × (1,000,000 − 요청 slippagePpm) / 1,000,000
  // (slippagePpm이 없으면 0), 받는 금액 지정은 buyAmount와 같다
  minBuyAmount?: bigint | string;
  // 응답의 토큰. 생략하면 요청 쿼리 값 그대로(EC-6 불일치 표본은 값을 넣는다)
  sellToken?: string;
  buyToken?: string;
  // 응답의 보내는 금액(raw).
  // - 보내는 금액 지정: 생략하면 요청 쿼리 sellAmount 그대로
  // - 받는 금액 지정: 예상 보낼 양으로 필수다. 문자열이면 그 값 그대로(형식 오류 표본 포함)
  sellAmount?: bigint | string;
  // 받는 금액 지정 응답의 최대 지불량(raw). 생략하면 sellAmount와 같고, 문자열이면 그 값 그대로(형식 오류 표본 포함),
  // null이면 필드 자체를 넣지 않는다. 보내는 금액 지정 응답에는 쓰지 않는다
  maxSellAmount?: bigint | string | null;
  // 생략하면 보내는 토큰이 ETH이면 null, 그 밖에는 `STUB_ALLOWANCE_HOLDER`
  allowanceTarget?: string | null;
  // 경유 토큰. `tokens`·`fills`를 생략했을 때 기본 경로를 만든다(보내는 토큰 → 경유 토큰들 → 받는 토큰)
  via?: readonly ZeroxRouteToken[];
  // `route.fills`. 생략하면 기본 경로의 구간마다 하나씩 proportionBps "10000"
  fills?: readonly ZeroxFill[];
  // `route.tokens`. 생략하면 보내는 토큰, 경유 토큰들, 받는 토큰 순서
  tokens?: readonly ZeroxRouteToken[];
  // `/quote`의 `transaction` 덮어쓰기. `/price` 응답에는 쓰지 않는다
  transaction?: Partial<ZeroxTransaction>;
  // 응답 최상위 `gas`·`gasPrice`(0x 응답 필드. 앱은 수수료에 쓰지 않는다)
  gas?: string;
  gasPrice?: string;
  zid?: string;
  // 응답 최상위 `blockNumber`(route-panel EC-04). 생략하면 `STUB_ZEROX_BLOCK_NUMBER`,
  // 문자열이면 그 값 그대로(형식 오류 표본 포함), null이면 필드 자체를 넣지 않는다
  blockNumber?: string | null;
};

export type ZeroxDelay = {
  // 이후 요청에 지연을 적용하지 않는다. 이미 지연 중인 요청은 그대로 기다린다.
  remove(): void;
};

export type ZeroxStub = {
  // 규칙(`respondWhen`)에 맞지 않는 요청의 응답. 기본은 `zeroxReply.noKey()`(503)
  setDefault(responder: ZeroxResponder): void;
  // 조건에 맞는 요청에 이 응답을 쓴다. 나중에 등록한 규칙을 먼저 검사한다. 조건이 null이면 모든 요청이다.
  // 돌려준 함수를 부르면 그 규칙을 지운다.
  respondWhen(matcher: ZeroxRequestMatcher | null, responder: ZeroxResponder): () => void;
  // 모든 규칙을 지운다(기본 응답은 그대로).
  clearRules(): void;
  // 조건에 맞는 요청의 응답을 `release()` 전까지 붙잡는다. 조건을 생략하면 모든 0x 요청이다.
  // 붙잡힌 동안 요청이 abort되면 그 사유로 실패한다.
  hold(matcher?: ZeroxRequestMatcher): HoldGate;
  // 조건에 맞는 요청의 응답을 `ms`만큼 늦춘다(setTimeout, 가짜 타이머를 따른다). 조건을 생략하면 모든 0x 요청이다.
  // 지연 중 요청이 abort되면 그 사유로 실패한다.
  delay(ms: number, matcher?: ZeroxRequestMatcher): ZeroxDelay;
  // 받은 요청(받은 순서). 조건을 주면 맞는 요청만.
  requests(matcher?: ZeroxRequestMatcher): ZeroxRequest[];
  // 조건에 맞는 다음 요청이 들어오면 resolve한다. 이미 들어온 요청은 기다리지 않는다.
  nextRequest(matcher?: ZeroxRequestMatcher): Promise<ZeroxRequest>;
  // 규칙·붙잡기·지연·기록을 비우고 기본 응답을 503으로 되돌린다. 붙잡힌 요청은 풀어 준다.
  reset(): void;
};

function toBigInt(value: bigint | string): bigint {
  return typeof value === "bigint" ? value : BigInt(value);
}

// 양의 정수 문자열이 아니면(형식 오류 표본) `transaction.data` 인코딩에는 0을 쓴다.
function toEncodableBigInt(value: string): bigint {
  return /^\d+$/.test(value) ? BigInt(value) : 0n;
}

function sameAddress(a: string | undefined, b: string | undefined): boolean {
  return a !== undefined && b !== undefined && a.toLowerCase() === b.toLowerCase();
}

export function isZeroxProxyUrl(url: string): boolean {
  return new URL(url, "http://localhost").pathname.startsWith(ZEROX_PROXY_PREFIX);
}

export function parseZeroxRequestUrl(
  url: string,
): Pick<ZeroxRequest, "url" | "path" | "chainId" | "endpoint" | "query" | "rawQuery"> {
  const parsed = new URL(url, "http://localhost");
  const segments = parsed.pathname.slice(ZEROX_PROXY_PREFIX.length).split("/");
  const chainId = /^\d+$/.test(segments[0] ?? "") ? Number(segments[0]) : undefined;
  const endpoint =
    segments.length === 2 && (segments[1] === "price" || segments[1] === "quote")
      ? segments[1]
      : undefined;
  return {
    url,
    path: parsed.pathname,
    chainId,
    endpoint,
    query: Object.fromEntries(parsed.searchParams),
    rawQuery: parsed.search.replace(/^\?/, ""),
  };
}

// 유동성 있는 응답 본문. 엔드포인트가 quote일 때만 `transaction`을 넣는다.
export function zeroxLiquidityBody(
  request: Pick<ZeroxRequest, "endpoint" | "query">,
  options: ZeroxLiquidityOptions,
): Record<string, unknown> {
  const { query } = request;
  if (query.buyAmount !== undefined) {
    return zeroxExactOutLiquidityBody(request, options, query.buyAmount);
  }
  if (options.buyAmount === undefined) {
    throw new Error("zerox-stub: buyAmount option is required for sellAmount (exact-in) requests");
  }
  const sellToken = options.sellToken ?? query.sellToken ?? "";
  const buyToken = options.buyToken ?? query.buyToken ?? "";
  const sellAmount = toBigInt(options.sellAmount ?? query.sellAmount ?? "0");
  const buyAmount = toBigInt(options.buyAmount);
  const slippagePpm = BigInt(query.slippagePpm ?? "0");
  const minBuyAmount =
    options.minBuyAmount === undefined
      ? (buyAmount * (1_000_000n - slippagePpm)) / 1_000_000n
      : toBigInt(options.minBuyAmount);
  const nativeIn = sameAddress(sellToken, STUB_ZEROX_NATIVE_ADDRESS);
  const via = options.via ?? [];
  const path: ZeroxRouteToken[] = [
    { address: sellToken, symbol: "SELL" },
    ...via,
    { address: buyToken, symbol: "BUY" },
  ];
  const fills =
    options.fills ??
    path.slice(1).map((to, index) => ({
      from: path[index]!.address,
      to: to.address,
      source: STUB_ZEROX_FILL_SOURCE,
      proportionBps: "10000",
    }));

  const body: Record<string, unknown> = {
    blockNumber: options.blockNumber === undefined ? STUB_ZEROX_BLOCK_NUMBER : options.blockNumber,
    buyAmount: buyAmount.toString(),
    buyToken,
    sellAmount: sellAmount.toString(),
    sellToken,
    minBuyAmount: minBuyAmount.toString(),
    liquidityAvailable: true,
    allowanceTarget:
      options.allowanceTarget === undefined
        ? nativeIn
          ? null
          : STUB_ALLOWANCE_HOLDER
        : options.allowanceTarget,
    fees: { integratorFee: null, zeroExFee: null, gasFee: null },
    gas: options.gas ?? STUB_ZEROX_GAS,
    gasPrice: options.gasPrice ?? STUB_ZEROX_GAS_PRICE,
    issues: {
      allowance: null,
      balance: null,
      simulationIncomplete: false,
      invalidSourcesPassed: [],
    },
    route: { fills: [...fills], tokens: [...(options.tokens ?? path)] },
    totalNetworkFee: null,
    zid: options.zid ?? STUB_ZEROX_ZID,
  };
  if (options.blockNumber === null) {
    delete body.blockNumber;
  }

  if (request.endpoint === "quote") {
    const data = encodeFunctionData({
      abi: stubZeroxExecutorAbi,
      functionName: "fakeSwap",
      args: [
        (/^0x[0-9a-fA-F]{40}$/.test(sellToken) ? sellToken : STUB_ZEROX_NATIVE_ADDRESS) as Address,
        sellAmount,
        (/^0x[0-9a-fA-F]{40}$/.test(buyToken) ? buyToken : STUB_ZEROX_NATIVE_ADDRESS) as Address,
        buyAmount,
      ],
    });
    body.transaction = {
      to: STUB_ALLOWANCE_HOLDER,
      data,
      gas: STUB_ZEROX_GAS,
      gasPrice: STUB_ZEROX_GAS_PRICE,
      value: nativeIn ? sellAmount.toString() : "0",
      ...options.transaction,
    } satisfies ZeroxTransaction;
  }
  return body;
}

// 받는 금액 지정(쿼리에 buyAmount) 응답 본문(exact-output §4.2). 필드 구성은 보내는 금액 지정 응답에 `maxSellAmount`를 더한 것이다.
// - `buyAmount`는 쿼리 값 그대로, `sellAmount`는 옵션 값(필수), `maxSellAmount`는 옵션(생략 시 sellAmount, null이면 필드 없음)
// - `/quote`의 `transaction.data`는 `fakeSwap(sellToken, sellAmount, buyToken, buyAmount)`, ETH 보내기면 `value`는 sellAmount
function zeroxExactOutLiquidityBody(
  request: Pick<ZeroxRequest, "endpoint" | "query">,
  options: ZeroxLiquidityOptions,
  requestBuyAmount: string,
): Record<string, unknown> {
  const { query } = request;
  if (options.sellAmount === undefined) {
    throw new Error("zerox-stub: sellAmount option is required for buyAmount (exact-out) requests");
  }
  const sellToken = options.sellToken ?? query.sellToken ?? "";
  const buyToken = options.buyToken ?? query.buyToken ?? "";
  const sellAmount = options.sellAmount.toString();
  const maxSellAmount =
    options.maxSellAmount === undefined ? sellAmount : options.maxSellAmount?.toString();
  const buyAmount = requestBuyAmount;
  const minBuyAmount =
    options.minBuyAmount === undefined ? buyAmount : options.minBuyAmount.toString();
  const nativeIn = sameAddress(sellToken, STUB_ZEROX_NATIVE_ADDRESS);
  const via = options.via ?? [];
  const path: ZeroxRouteToken[] = [
    { address: sellToken, symbol: "SELL" },
    ...via,
    { address: buyToken, symbol: "BUY" },
  ];
  const fills =
    options.fills ??
    path.slice(1).map((to, index) => ({
      from: path[index]!.address,
      to: to.address,
      source: STUB_ZEROX_FILL_SOURCE,
      proportionBps: "10000",
    }));

  const body: Record<string, unknown> = {
    blockNumber: options.blockNumber === undefined ? STUB_ZEROX_BLOCK_NUMBER : options.blockNumber,
    buyAmount,
    buyToken,
    sellAmount,
    sellToken,
    maxSellAmount,
    minBuyAmount,
    liquidityAvailable: true,
    allowanceTarget:
      options.allowanceTarget === undefined
        ? nativeIn
          ? null
          : STUB_ALLOWANCE_HOLDER
        : options.allowanceTarget,
    fees: { integratorFee: null, zeroExFee: null, gasFee: null },
    gas: options.gas ?? STUB_ZEROX_GAS,
    gasPrice: options.gasPrice ?? STUB_ZEROX_GAS_PRICE,
    issues: {
      allowance: null,
      balance: null,
      simulationIncomplete: false,
      invalidSourcesPassed: [],
    },
    route: { fills: [...fills], tokens: [...(options.tokens ?? path)] },
    totalNetworkFee: null,
    zid: options.zid ?? STUB_ZEROX_ZID,
  };
  if (options.blockNumber === null) {
    delete body.blockNumber;
  }
  if (maxSellAmount === undefined) {
    delete body.maxSellAmount;
  }

  if (request.endpoint === "quote") {
    const data = encodeFunctionData({
      abi: stubZeroxExecutorAbi,
      functionName: "fakeSwap",
      args: [
        (/^0x[0-9a-fA-F]{40}$/.test(sellToken) ? sellToken : STUB_ZEROX_NATIVE_ADDRESS) as Address,
        toEncodableBigInt(sellAmount),
        (/^0x[0-9a-fA-F]{40}$/.test(buyToken) ? buyToken : STUB_ZEROX_NATIVE_ADDRESS) as Address,
        toEncodableBigInt(buyAmount),
      ],
    });
    body.transaction = {
      to: STUB_ALLOWANCE_HOLDER,
      data,
      gas: STUB_ZEROX_GAS,
      gasPrice: STUB_ZEROX_GAS_PRICE,
      value: nativeIn ? sellAmount : "0",
      ...options.transaction,
    } satisfies ZeroxTransaction;
  }
  return body;
}

// 응답 생성기 모음. 각 함수는 `setDefault`·`respondWhen`에 넣을 responder를 돌려준다.
export const zeroxReply = {
  // 유동성 있는 응답(200). 옵션은 값 또는 요청별 함수
  liquidity(
    options: ZeroxLiquidityOptions | ((request: ZeroxRequest) => ZeroxLiquidityOptions),
  ): ZeroxResponder {
    return (request) => ({
      kind: "json",
      status: 200,
      body: zeroxLiquidityBody(request, typeof options === "function" ? options(request) : options),
    });
  },

  // 유동성 없음(200). 본문은 `liquidityAvailable`·`zid`만
  noLiquidity(zid: string = STUB_ZEROX_ZID): ZeroxResponder {
    return () => ({ kind: "json", status: 200, body: { liquidityAvailable: false, zid } });
  },

  // §4.2 허용 목록 밖 주소 응답(200, EC-7). 대상 필드만 `STUB_ZEROX_OUTSIDE_ADDRESS`로 바꾼다.
  // `transaction.to`는 quote 응답에만 있다.
  outsideAllowlist(
    field: "allowanceTarget" | "transaction.to",
    options: ZeroxLiquidityOptions | ((request: ZeroxRequest) => ZeroxLiquidityOptions),
  ): ZeroxResponder {
    return zeroxReply.liquidity((request) => {
      const base = typeof options === "function" ? options(request) : options;
      return field === "allowanceTarget"
        ? { ...base, allowanceTarget: STUB_ZEROX_OUTSIDE_ADDRESS }
        : { ...base, transaction: { ...base.transaction, to: STUB_ZEROX_OUTSIDE_ADDRESS } };
    });
  },

  // 프록시 오류 응답(§4.1 오류 응답 형태 `{ error }`)
  status(status: number, message = `stub: 0x proxy ${status}`): ZeroxResponder {
    return () => ({ kind: "json", status, body: { error: message } });
  },
  // 503 키 없음
  noKey(): ZeroxResponder {
    return zeroxReply.status(503, "stub: 0x API key not configured");
  },
  // 502 상류 오류(상류 HTTP 오류·429 포함)
  upstreamError(): ZeroxResponder {
    return zeroxReply.status(502, "stub: 0x upstream error");
  },
  // 504 시간 초과
  timeout(): ZeroxResponder {
    return zeroxReply.status(504, "stub: 0x upstream timeout");
  },

  // 임의 JSON 응답
  json(body: unknown, status = 200): ZeroxResponder {
    return () => ({ kind: "json", status, body });
  },

  // 응답 없이 네트워크 오류
  networkError(message = "fetch failed"): ZeroxResponder {
    return () => ({ kind: "network-error", message });
  },
};

// 요청 조건 모음
export const matchZerox = {
  endpoint(endpoint: ZeroxEndpoint): ZeroxRequestMatcher {
    return (request) => request.endpoint === endpoint;
  },
  chain(chainId: number): ZeroxRequestMatcher {
    return (request) => request.chainId === chainId;
  },
  // 주어진 쿼리 값이 모두 같다. 주소 쿼리(sellToken·buyToken·taker)는 대소문자를 무시한다.
  query(partial: Record<string, string>): ZeroxRequestMatcher {
    return (request) =>
      Object.entries(partial).every(([key, value]) => {
        const actual = request.query[key];
        return key === "sellToken" || key === "buyToken" || key === "taker"
          ? sameAddress(actual, value)
          : actual === value;
      });
  },
  // `seq` 이상으로 받은 요청
  since(seq: number): ZeroxRequestMatcher {
    return (request) => request.seq >= seq;
  },
  and(...matchers: ZeroxRequestMatcher[]): ZeroxRequestMatcher {
    return (request) => matchers.every((matcher) => matcher(request));
  },
};

type Gate = {
  matcher: ZeroxRequestMatcher;
  held: number;
  promise: Promise<void>;
  resolve: () => void;
};

function abortable<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

// `fetchStub`에 0x 프록시 접두어(`/api/0x/`) 매처 라우트를 등록한다. 정확 URL 라우트가 우선이다.
// `fetchStub.reset()`은 이 라우트도 지우므로, 그 뒤에는 다시 설치한다.
export function installZeroxStub(fetchStub: RpcFetchStub): ZeroxStub {
  let recorded: ZeroxRequest[] = [];
  let defaultResponder: ZeroxResponder = zeroxReply.noKey();
  let rules: { matcher: ZeroxRequestMatcher; responder: ZeroxResponder }[] = [];
  let gates: Gate[] = [];
  let delays: { ms: number; matcher: ZeroxRequestMatcher }[] = [];
  let waiters: { matcher: ZeroxRequestMatcher; resolve: (request: ZeroxRequest) => void }[] = [];

  function respondTo(request: ZeroxRequest): ZeroxReply {
    for (let index = rules.length - 1; index >= 0; index -= 1) {
      const rule = rules[index]!;
      if (rule.matcher(request)) return rule.responder(request);
    }
    return defaultResponder(request);
  }

  async function handle(call: StubCall): Promise<Response> {
    const request: ZeroxRequest = {
      seq: recorded.length,
      ...parseZeroxRequestUrl(call.url),
      at: Date.now(),
      status: "pending",
      responseStatus: undefined,
      signal: call.signal,
    };
    recorded.push(request);
    const matched = waiters.filter((waiter) => waiter.matcher(request));
    waiters = waiters.filter((waiter) => !matched.includes(waiter));
    for (const waiter of matched) {
      waiter.resolve(request);
    }

    try {
      for (const gate of gates.filter((candidate) => candidate.matcher(request))) {
        gate.held += 1;
        await abortable(gate.promise, call.signal);
      }
      const delayMs = delays
        .filter((entry) => entry.matcher(request))
        .reduce((total, entry) => total + entry.ms, 0);
      if (delayMs > 0) {
        await abortable(
          new Promise<void>((resolve) => {
            setTimeout(resolve, delayMs);
          }),
          call.signal,
        );
      }
      if (call.signal?.aborted) {
        throw call.signal.reason;
      }
    } catch (error) {
      request.status = "failed";
      throw error;
    }

    const reply = respondTo(request);
    if (reply.kind === "network-error") {
      request.status = "failed";
      throw new TypeError(reply.message);
    }
    request.status = reply.status >= 200 && reply.status < 300 ? "ok" : "failed";
    request.responseStatus = reply.status;
    return new Response(JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  }

  fetchStub.routeMatch(isZeroxProxyUrl, handle);

  return {
    setDefault(responder) {
      defaultResponder = responder;
    },
    respondWhen(matcher, responder) {
      const rule = { matcher: matcher ?? (() => true), responder };
      rules.push(rule);
      return () => {
        rules = rules.filter((candidate) => candidate !== rule);
      };
    },
    clearRules() {
      rules = [];
    },
    hold(matcher) {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => {
        resolve = r;
      });
      const gate: Gate = { matcher: matcher ?? (() => true), held: 0, promise, resolve };
      gates.push(gate);
      return {
        release() {
          gates = gates.filter((candidate) => candidate !== gate);
          gate.resolve();
        },
        get heldCount() {
          return gate.held;
        },
      };
    },
    delay(ms, matcher) {
      const entry = { ms, matcher: matcher ?? (() => true) };
      delays.push(entry);
      return {
        remove() {
          delays = delays.filter((candidate) => candidate !== entry);
        },
      };
    },
    requests(matcher) {
      return matcher ? recorded.filter(matcher) : [...recorded];
    },
    nextRequest(matcher) {
      return new Promise((resolve) => {
        waiters.push({ matcher: matcher ?? (() => true), resolve });
      });
    },
    reset() {
      for (const gate of gates) {
        gate.resolve();
      }
      gates = [];
      delays = [];
      rules = [];
      waiters = [];
      recorded = [];
      defaultResponder = zeroxReply.noKey();
    },
  };
}
