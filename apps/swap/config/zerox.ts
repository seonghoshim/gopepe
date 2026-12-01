import type { Address } from "viem";

import { arbitrum, base, mainnet } from "viem/chains";

import type { SupportedChainId } from "./chains";

// 클라이언트에서 쓰는 0x 설정. API 키는 여기에 두지 않는다(서버 전용 `config/zerox-proxy.ts`).

// 앱이 부르는 0x 프록시 엔드포인트. 연결이면 `quote`, 미연결이면 `price`다(DoD-1·4).
export type ZeroExEndpoint = "price" | "quote";

// 0x 요청의 ETH 주소 표기(§4.1).
export const ZEROX_NATIVE_TOKEN_ADDRESS: Address = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";

// 체인별 0x AllowanceHolder 주소 허용 목록(§4.2). 응답의 `allowanceTarget`과 `transaction.to`를 이 목록으로 검사한다.
// 출처: 0x 문서(AllowanceHolder 배포 주소), 세 체인 cast code로 같은 코드 확인(계획 T-1 (a)).
export const ZEROX_ALLOWANCE_HOLDERS_BY_CHAIN = {
  [mainnet.id]: ["0x0000000000001fF3684f28c67538d4D072C22734"],
  [base.id]: ["0x0000000000001fF3684f28c67538d4D072C22734"],
  [arbitrum.id]: ["0x0000000000001fF3684f28c67538d4D072C22734"],
} as const satisfies Record<SupportedChainId, readonly Address[]>;

/**
 * 0x 프록시 라우트 경로(`/api/0x/[chainId]/price|quote`, §4.1). 쿼리는 붙이지 않는다.
 */
export function getZeroExProxyPath(chainId: SupportedChainId, endpoint: ZeroExEndpoint): string {
  return `/api/0x/${chainId}/${endpoint}`;
}
