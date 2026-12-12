import { E2E_ZEROX_STUB_PORT } from "./e2e";

// 서버 전용 0x 프록시 설정. API 키를 읽으므로 클라이언트 코드에서 import하지 않는다.

// 프록시가 받는 엔드포인트. 상류 경로 이름과 같다.
export const ZEROX_ENDPOINTS = ["price", "quote"] as const;
export type ZeroExEndpoint = (typeof ZEROX_ENDPOINTS)[number];

// 상류로 전달하는 쿼리. 그 밖의 쿼리(클라이언트가 보낸 chainId 포함)는 버린다.
// sellAmount(보내는 양 지정)와 buyAmount(받는 양 지정)는 정확히 하나만 온다.
export const ZEROX_ALLOWED_QUERY = [
  "sellToken",
  "buyToken",
  "sellAmount",
  "buyAmount",
  "slippagePpm",
  "taker",
] as const;

// 상류 요청의 시간 제한(응답 본문 수신까지 포함).
export const ZEROX_TIMEOUT_MS = 5_000;

// 상류 요청 버전 헤더 값.
export const ZEROX_API_VERSION = "v2";

// 0x AllowanceHolder API 기본 URL. 엔드포인트는 `${base}/${endpoint}`다.
// E2E 빌드에서는 로컬 0x 상류 스텁으로 바꿔 실제 0x로 나가지 않게 한다.
// `NEXT_PUBLIC_E2E_MOCK`은 빌드 시점에 치환되므로 플래그 없는 빌드에서는 이 분기가 제거된다.
export function getZeroExUpstreamBaseUrl(): string {
  if (process.env.NEXT_PUBLIC_E2E_MOCK === "1") {
    return `http://127.0.0.1:${E2E_ZEROX_STUB_PORT}/swap/allowance-holder`;
  }
  return "https://api.0x.org/swap/allowance-holder";
}

// 서버 전용 0x API 키를 요청 시점에 읽는다. 없거나 빈 값이면 undefined다.
// 정적 접근으로 읽어 번들러가 이름을 추적할 수 있게 둔다.
export function getZeroExApiKey(): string | undefined {
  const trimmed = process.env.ZEROX_API_KEY?.trim();
  return trimmed ? trimmed : undefined;
}
