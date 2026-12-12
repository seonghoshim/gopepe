import { SUPPORTED_CHAIN_IDS, type SupportedChainId } from "@/config/chains";
import {
  ZEROX_ALLOWED_QUERY,
  ZEROX_API_VERSION,
  ZEROX_TIMEOUT_MS,
  type ZeroExEndpoint,
  getZeroExApiKey,
  getZeroExUpstreamBaseUrl,
} from "@/config/zerox-proxy";
import { isSameSiteRequest } from "@/lib/rpc-proxy";

const LOG_PREFIX = "[zerox-proxy]";

const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;
const POSITIVE_INTEGER_PATTERN = /^[1-9][0-9]*$/;
const NON_NEGATIVE_INTEGER_PATTERN = /^(0|[1-9][0-9]*)$/;

type UpstreamFailureKind = "network" | "timeout" | "http_429" | "http_error" | "invalid_json";

type UpstreamResult = { ok: true; text: string } | { ok: false; kind: UpstreamFailureKind };

/**
 * `GET /api/0x/[chainId]/price`, `GET /api/0x/[chainId]/quote` 처리.
 * 판정 순서: 체인(404), Origin(403), 쿼리(400), 키(503), 상류(502·504).
 */
export async function handleZeroExProxyRequest(
  request: Request,
  chainIdParam: string,
  endpoint: ZeroExEndpoint,
): Promise<Response> {
  const chainId = parseChainId(chainIdParam);
  if (chainId === undefined) {
    return errorResponse(404, "Unsupported chain");
  }

  if (!isSameSiteZeroExRequest(request.headers)) {
    return errorResponse(403, "Forbidden");
  }

  const query = pickAllowedQuery(new URL(request.url).searchParams);
  if (!isValidQuery(query, endpoint)) {
    return errorResponse(400, "Invalid query");
  }

  const apiKey = getZeroExApiKey();
  if (apiKey === undefined) {
    return errorResponse(503, "0x API key not configured");
  }

  // 상류 체인은 경로의 체인 ID다. 클라이언트가 보낸 chainId 쿼리는 위에서 이미 버렸다.
  query.set("chainId", String(chainId));
  const url = `${getZeroExUpstreamBaseUrl()}/${endpoint}?${query.toString()}`;

  const result = await callUpstream(url, apiKey);
  if (result.ok) {
    // 0x 응답 JSON 원문을 그대로 돌려준다. 상류 응답 헤더는 복사하지 않는다.
    return new Response(result.text, {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }

  // URL·헤더·본문은 남기지 않는다(키 노출 방지).
  console.error(`${LOG_PREFIX} chain ${chainId} ${endpoint}: upstream failed (${result.kind})`);
  if (result.kind === "timeout") {
    return errorResponse(504, "Upstream timeout");
  }
  return errorResponse(502, "Upstream error");
}

// Origin이 있으면 RPC 프록시와 같은 Origin 검사를 한다.
// 브라우저는 같은 출처 GET에 Origin을 붙이지 않으므로, Origin이 없으면 `Sec-Fetch-Site: same-origin`일 때만 허용한다.
function isSameSiteZeroExRequest(headers: Headers): boolean {
  if (headers.get("origin") !== null) {
    return isSameSiteRequest(headers);
  }
  return headers.get("sec-fetch-site") === "same-origin";
}

function parseChainId(value: string): SupportedChainId | undefined {
  return SUPPORTED_CHAIN_IDS.find((id) => String(id) === value);
}

// 허용 쿼리만 새로 만든다. 같은 이름이 여러 번 오면 첫 값을 쓴다.
function pickAllowedQuery(incoming: URLSearchParams): URLSearchParams {
  const query = new URLSearchParams();
  for (const name of ZEROX_ALLOWED_QUERY) {
    const value = incoming.get(name);
    if (value !== null) {
      query.set(name, value);
    }
  }
  return query;
}

// §4.1 쿼리 오류 기준. 필수 누락, 주소 형식, sellAmount·buyAmount 중 정확히 하나와 그 값의 양의 정수,
// slippagePpm 0 이상 정수.
function isValidQuery(query: URLSearchParams, endpoint: ZeroExEndpoint): boolean {
  const sellToken = query.get("sellToken");
  const buyToken = query.get("buyToken");
  const sellAmount = query.get("sellAmount");
  const buyAmount = query.get("buyAmount");
  const slippagePpm = query.get("slippagePpm");
  const taker = query.get("taker");

  if (sellToken === null || buyToken === null) {
    return false;
  }
  // 둘 다 있거나 둘 다 없으면 쿼리 오류다.
  const amount = sellAmount ?? buyAmount;
  if (amount === null || (sellAmount !== null && buyAmount !== null)) {
    return false;
  }
  if (endpoint === "quote" && taker === null) {
    return false;
  }
  if (!ADDRESS_PATTERN.test(sellToken) || !ADDRESS_PATTERN.test(buyToken)) {
    return false;
  }
  if (taker !== null && !ADDRESS_PATTERN.test(taker)) {
    return false;
  }
  if (!POSITIVE_INTEGER_PATTERN.test(amount)) {
    return false;
  }
  if (slippagePpm !== null && !NON_NEGATIVE_INTEGER_PATTERN.test(slippagePpm)) {
    return false;
  }
  return true;
}

// 시간 제한은 응답 헤더 이후 본문 수신까지 포함한다.
// 가짜 타이머로 진행할 수 있도록 setTimeout 기반으로 끊고, fetch가 abort를 무시해도 시간 제한으로 끝낸다.
async function callUpstream(url: string, apiKey: string): Promise<UpstreamResult> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<UpstreamResult>((resolve) => {
    timer = setTimeout(() => {
      resolve({ ok: false, kind: "timeout" });
      controller.abort();
    }, ZEROX_TIMEOUT_MS);
  });

  const attempt = (async (): Promise<UpstreamResult> => {
    let response: Response;
    try {
      response = await fetch(url, {
        method: "GET",
        headers: {
          accept: "application/json",
          "0x-api-key": apiKey,
          "0x-version": ZEROX_API_VERSION,
        },
        signal: controller.signal,
      });
    } catch {
      return { ok: false, kind: "network" };
    }

    if (response.status < 200 || response.status >= 300) {
      response.body?.cancel().catch(() => undefined);
      return { ok: false, kind: response.status === 429 ? "http_429" : "http_error" };
    }

    let text: string;
    try {
      text = await response.text();
    } catch {
      return { ok: false, kind: "network" };
    }

    try {
      JSON.parse(text);
    } catch {
      return { ok: false, kind: "invalid_json" };
    }
    return { ok: true, text };
  })();

  try {
    return await Promise.race([attempt, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function errorResponse(status: number, message: string): Response {
  return Response.json({ error: message }, { status });
}
