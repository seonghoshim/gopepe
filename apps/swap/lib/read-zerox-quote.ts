import {
  type ZeroExAnyQuoteRequest,
  type ZeroExParsedQuote,
  getZeroExQuoteUrl,
  parseZeroExQuoteResponse,
} from "@/lib/zerox-quote";

// 프록시의 키 없음 응답(§4.1).
const ZEROX_NO_KEY_STATUS = 503;

// 0x 견적 1회 읽기 결과. `no-key`는 프록시 503, `unavailable`은 그 밖의 HTTP 오류(429·502·504 포함)·
// 네트워크 오류·응답 검증 실패다(EC-2·5·10). `no-liquidity`는 `liquidityAvailable: false`다(EC-8·9).
export type ZeroExReadResult =
  | { status: "ok"; quote: ZeroExParsedQuote }
  | { status: "no-liquidity" }
  | { status: "unavailable" }
  | { status: "no-key" };

const UNAVAILABLE: ZeroExReadResult = { status: "unavailable" };

/**
 * 0x 프록시(`/api/0x/[chainId]/price|quote`)로 견적 1회를 읽는다. 요청은 보내는 금액 지정과 받는 금액 지정 모두 받는다.
 * 실패는 throw하지 않고 결과로 나눈다. 단 `signal`이 중단되면 그 오류를 그대로 throw한다(취소된 요청).
 */
export async function readZeroExQuote(
  request: ZeroExAnyQuoteRequest,
  signal?: AbortSignal,
): Promise<ZeroExReadResult> {
  let response: Response;
  try {
    response = await fetch(getZeroExQuoteUrl(request), { signal, cache: "no-store" });
  } catch (error) {
    if (signal?.aborted) throw error;
    return UNAVAILABLE;
  }

  if (response.status === ZEROX_NO_KEY_STATUS) return { status: "no-key" };
  if (response.status !== 200) return UNAVAILABLE;

  let json: unknown;
  try {
    json = await response.json();
  } catch (error) {
    if (signal?.aborted) throw error;
    return UNAVAILABLE;
  }

  const parsed = parseZeroExQuoteResponse(json, request);
  switch (parsed.status) {
    case "ok":
      return { status: "ok", quote: parsed.quote };
    case "no-liquidity":
      return { status: "no-liquidity" };
    case "invalid":
      return UNAVAILABLE;
  }
}
