// zerox-quote E2E 0x 상류 스텁 서버(T-17, 계획 T-1 (c) ① 확정).
// Playwright webServer가 `bun e2e/support/zerox-stub-server.ts`로 띄우고, E2E 빌드 앱의 0x 프록시가
// 상류(`config/zerox-proxy.ts` E2E 분기 `http://127.0.0.1:${E2E_ZEROX_STUB_PORT}/swap/allowance-holder`)로 부른다.
// 브라우저 요청을 가로채지 않는다(`page.route` 금지). 실제 0x 응답 형태는 증명하지 못한다.
//
// - `GET /swap/allowance-holder/{price|quote}`: 규칙이 없으면 유동성 없음 `{ liquidityAvailable: false, zid }`(기존 E2E는 V3 동작 그대로).
//   규칙(sellToken·buyToken 일치)이 있으면 요청 쿼리를 echo한 성공 응답을 만들고, `/quote`에만 `transaction`을 싣는다.
//   `transaction`은 AllowanceHolder 주소(러너가 가짜 실행기를 심는다)로 `fakeSwap(sellToken, sellAmount, buyToken, buyAmount)`를 부른다.
//   보내는 토큰이 ETH(0xEeee…)이면 `allowanceTarget`은 null이고 `value`는 sellAmount다.
// - 받는 금액 지정(exact-output §4.2, 쿼리에 buyAmount): `buyAmount`·`minBuyAmount`는 쿼리 buyAmount 그대로, `sellAmount`는 규칙 값(필수),
//   `maxSellAmount`는 규칙 값(생략하면 sellAmount, null이면 필드 없음)이다. `fakeSwap`의 sellAmount와 ETH 보내기 `value`는 sellAmount다.
//   규칙에 sellAmount가 없으면 500으로 응답한다. 쿼리에 buyAmount가 없으면(exact-in) 응답은 이전과 같다.
// - 제어: `POST /__control/rules`(JSON 규칙 배열로 교체), `DELETE /__control`(규칙·기록 초기화), `GET /__control/requests`(기록).
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";

import { type Address, encodeFunctionData, parseAbi } from "viem";

import { E2E_ZEROX_STUB_PORT } from "../../config/e2e";

const PORT = Number(process.env.ZEROX_STUB_PORT ?? E2E_ZEROX_STUB_PORT);

// 0x AllowanceHolder(Ethereum·Base·Arbitrum 동일, 계획 T-1 (a)). 리터럴이며 제품 config를 거치지 않는다.
const ALLOWANCE_HOLDER: Address = "0x0000000000001fF3684f28c67538d4D072C22734";
const NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const ZID = "0xe2e";

// 가짜 실행기 진입점(소스: `e2e/support/zerox.ts`의 FakeZeroExExecutor 주석).
const fakeSwapAbi = parseAbi([
  "function fakeSwap(address sellToken,uint256 sellAmount,address buyToken,uint256 buyAmount) payable",
]);

export type ZeroExStubFill = { from: string; to: string; source: string; proportionBps: string };
export type ZeroExStubRouteToken = { address: string; symbol: string };

export type ZeroExStubRule = {
  sellToken: string;
  buyToken: string;
  buyAmount: string;
  minBuyAmount: string;
  fills?: ZeroExStubFill[];
  tokens?: ZeroExStubRouteToken[];
  // 상류 HTTP 오류 표본용 상태 코드.
  status?: number;
  // 받는 금액 지정(쿼리에 buyAmount) 요청의 예상 보낼 양. 그 요청에는 필수이고, 보내는 금액 지정 요청에는 쓰지 않는다.
  sellAmount?: string;
  // 받는 금액 지정 요청의 최대 지불량. 생략하면 sellAmount, null이면 필드 없음. 보내는 금액 지정 요청에는 쓰지 않는다.
  maxSellAmount?: string | null;
};

export type ZeroExStubRequest = {
  path: string;
  query: Record<string, string>;
  headers: Record<string, string | null>;
};

let rules: ZeroExStubRule[] = [];
let requests: ZeroExStubRequest[] = [];

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function readHeader(req: IncomingMessage, name: string): string | null {
  const value = req.headers[name];
  if (value === undefined) return null;
  return Array.isArray(value) ? value.join(",") : value;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function respondQuote(res: ServerResponse, kind: "price" | "quote", query: URLSearchParams): void {
  const sellToken = (query.get("sellToken") ?? "").toLowerCase();
  const buyToken = (query.get("buyToken") ?? "").toLowerCase();
  const sellAmount = query.get("sellAmount") ?? "0";
  const rule = rules.find(
    (candidate) =>
      candidate.sellToken.toLowerCase() === sellToken &&
      candidate.buyToken.toLowerCase() === buyToken,
  );
  if (!rule) {
    sendJson(res, 200, { liquidityAvailable: false, zid: ZID });
    return;
  }
  if (rule.status !== undefined) {
    res.writeHead(rule.status, { "content-type": "text/plain" });
    res.end("stub error");
    return;
  }
  const exactOutBuyAmount = query.get("buyAmount");
  if (exactOutBuyAmount !== null) {
    respondExactOutQuote(res, kind, rule, sellToken, buyToken, exactOutBuyAmount);
    return;
  }

  const nativeIn = sellToken === NATIVE;
  const body: Record<string, unknown> = {
    blockNumber: "0",
    buyAmount: rule.buyAmount,
    buyToken,
    sellAmount,
    sellToken,
    minBuyAmount: rule.minBuyAmount,
    liquidityAvailable: true,
    allowanceTarget: nativeIn ? null : ALLOWANCE_HOLDER,
    fees: { integratorFee: null, zeroExFee: null, gasFee: null },
    issues: {
      allowance: null,
      balance: null,
      simulationIncomplete: false,
      invalidSourcesPassed: [],
    },
    route: {
      fills: rule.fills ?? [
        { from: sellToken, to: buyToken, source: "E2E_Stub", proportionBps: "10000" },
      ],
      tokens: rule.tokens ?? [
        { address: sellToken, symbol: "SELL" },
        { address: buyToken, symbol: "BUY" },
      ],
    },
    totalNetworkFee: null,
    zid: ZID,
  };
  if (kind === "quote") {
    body.transaction = {
      to: ALLOWANCE_HOLDER,
      data: encodeFunctionData({
        abi: fakeSwapAbi,
        functionName: "fakeSwap",
        args: [
          sellToken as Address,
          BigInt(sellAmount),
          buyToken as Address,
          BigInt(rule.buyAmount),
        ],
      }),
      // 앱이 싣지 않아야 하는 값(zerox-quote DoD-19). 실제 응답처럼 둔다.
      gas: "1",
      gasPrice: "1",
      value: nativeIn ? sellAmount : "0",
    };
  }
  sendJson(res, 200, body);
}

// 받는 금액 지정 응답. 필드 구성은 보내는 금액 지정 응답에 `maxSellAmount`를 더한 것이다.
function respondExactOutQuote(
  res: ServerResponse,
  kind: "price" | "quote",
  rule: ZeroExStubRule,
  sellToken: string,
  buyToken: string,
  buyAmount: string,
): void {
  if (rule.sellAmount === undefined) {
    res.writeHead(500, { "content-type": "text/plain" });
    res.end("stub rule missing sellAmount for buyAmount request");
    return;
  }
  const sellAmount = rule.sellAmount;
  const maxSellAmount = rule.maxSellAmount === undefined ? sellAmount : rule.maxSellAmount;
  const nativeIn = sellToken === NATIVE;
  const body: Record<string, unknown> = {
    blockNumber: "0",
    buyAmount,
    buyToken,
    sellAmount,
    sellToken,
    maxSellAmount,
    minBuyAmount: buyAmount,
    liquidityAvailable: true,
    allowanceTarget: nativeIn ? null : ALLOWANCE_HOLDER,
    fees: { integratorFee: null, zeroExFee: null, gasFee: null },
    issues: {
      allowance: null,
      balance: null,
      simulationIncomplete: false,
      invalidSourcesPassed: [],
    },
    route: {
      fills: rule.fills ?? [
        { from: sellToken, to: buyToken, source: "E2E_Stub", proportionBps: "10000" },
      ],
      tokens: rule.tokens ?? [
        { address: sellToken, symbol: "SELL" },
        { address: buyToken, symbol: "BUY" },
      ],
    },
    totalNetworkFee: null,
    zid: ZID,
  };
  if (maxSellAmount === null) {
    delete body.maxSellAmount;
  }
  if (kind === "quote") {
    body.transaction = {
      to: ALLOWANCE_HOLDER,
      data: encodeFunctionData({
        abi: fakeSwapAbi,
        functionName: "fakeSwap",
        args: [sellToken as Address, BigInt(sellAmount), buyToken as Address, BigInt(buyAmount)],
      }),
      // 앱이 싣지 않아야 하는 값(zerox-quote DoD-19). 실제 응답처럼 둔다.
      gas: "1",
      gasPrice: "1",
      value: nativeIn ? sellAmount : "0",
    };
  }
  sendJson(res, 200, body);
}

const server = createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
    if (url.pathname === "/__control/rules" && req.method === "POST") {
      rules = JSON.parse(await readBody(req)) as ZeroExStubRule[];
      sendJson(res, 200, { ok: true });
      return;
    }
    if (url.pathname === "/__control" && req.method === "DELETE") {
      rules = [];
      requests = [];
      sendJson(res, 200, { ok: true });
      return;
    }
    if (url.pathname === "/__control/requests" && req.method === "GET") {
      sendJson(res, 200, requests);
      return;
    }
    const match = url.pathname.match(/^\/swap\/allowance-holder\/(price|quote)$/);
    if (!match || req.method !== "GET") {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
      return;
    }
    requests.push({
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: {
        "0x-api-key": readHeader(req, "0x-api-key"),
        "0x-version": readHeader(req, "0x-version"),
      },
    });
    respondQuote(res, match[1] as "price" | "quote", url.searchParams);
  })().catch(() => {
    if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain" });
    res.end("stub failure");
  });
});

server.listen(PORT, "127.0.0.1");
