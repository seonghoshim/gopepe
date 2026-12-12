# 스펙: zerox-quote (0x Swap API 연동)

- 상태: 완료
- 최종 갱신: 2026-12-10

## 1. 목표

0x Swap API v2(AllowanceHolder)와 Uniswap V3 직접 경로를 함께 견적하고 수령량이 많은 쪽으로 실행한다. 직접 풀이 없는 페어도 스왑할 수 있게 하고, 같은 페어는 더 많이 받게 한다. 선택 판단(어느 경로가 얼마나 더 받는지)은 간단히, 0x 분할 경로 내역은 자세히 보여 준다. 보내는 금액 지정(exact-in)만 다룬다. [사용자 결정]

## 2. 비목표

- Permit2(0x Permit2 엔드포인트 포함) [사용자 결정]
- 가스를 반영한 순수령량 비교 [사용자 결정]
- 0x 응답 서버 캐시, IP별 요청 한도 [사용자 결정]
- 사용자가 경로(0x/V3)를 직접 고르는 기능 [사용자 결정]
- 통합자 수수료(`swapFeeBps`·`swapFeeRecipient`) [사용자 결정]
- DEX 소스 제외 설정(`excludedSources`) [사용자 결정]
- 0x Gasless API [사용자 결정]
- 받는 금액 지정(exactOutput). 0x와 V3를 모두 포함한 다음 스펙에서 한다 [사용자 결정] → exact-output 스펙으로 해소: 0x와 V3의 받는 금액 지정을 exact-output 스펙에서 한다
- 0x `tokenMetadata`의 전송세 정보 표시와 판정 [제안 후 승인]
- 실제 0x API를 호출하는 자동 테스트. 실제 0x 호환성은 배포 후 수동으로 확인한다 [사용자 결정]

## 3. 완료의 정의

### 3.1 견적과 경로 선택

- DoD-1: 지갑이 연결되어 있으면 V3 견적과 0x `/quote`(`taker` = 연결 계정)를 함께 요청한다 — 검증: 통합 테스트 (0x fetch stub, 요청 기록) [사용자 결정]
- DoD-2: 두 견적이 모두 성공하면 수령량(V3 `amountOut`, 0x `buyAmount`)이 많은 쪽을 선택 경로로 한다. 같으면 V3다. §5.3의 승인 경로 우대가 이 규칙보다 먼저다 — 검증: 단위 테스트 (선택 함수) [사용자 결정] → exact-output AC-010으로 한정: `exact-in`에만 적용하고 `exact-out`은 예상 보낼 양이 적은 쪽을 고르고, 같으면 V3다
- DoD-3: V3가 `no-route`이고 0x가 성공하면 0x 경로로 스왑한다 — 검증: E2E (고정 응답 + 포크 가짜 실행기) [사용자 결정]
- DoD-4: 미연결이면 0x `/price`로 견적을 표시하고 `/quote`를 요청하지 않는다 — 검증: 통합 테스트 (요청 기록) [사용자 결정]
- DoD-5: 0x 견적도 V3와 같이 15초마다 다시 요청한다 — 검증: 통합 테스트 (가짜 타이머) [제안 후 승인]
- DoD-6: 브라우저 탭이 숨겨진 동안에는 0x 주기 요청을 하지 않는다 — 검증: 통합 테스트 (visibility stub, 가짜 타이머) [제안 후 승인]
- DoD-7: ETH ↔ WETH는 지금처럼 견적 없이 `wrap`이고 0x를 요청하지 않는다 — 검증: 통합 테스트 (요청 기록) [제안 후 승인]
- DoD-8: 0x 요청의 `slippagePpm`은 F4 슬리피지 설정값이다(0.1% → 1000, 0.5% → 5000, 1.0% → 10000) — 검증: 통합 테스트 (요청 기록) [제안 후 승인]
- DoD-9: 선택 경로가 0x이면 최소 수령량은 0x 응답의 `minBuyAmount`다. V3이면 지금 계산 그대로다 — 검증: 통합 테스트 [제안 후 승인] → exact-output AC-013으로 한정: `exact-in`에만 적용하고 `exact-out`은 최소 수령량 대신 최대 지불량(0x는 `maxSellAmount`, V3는 계산값)을 쓴다
- DoD-29: 창 포커스가 돌아오면 V3와 같이 0x 견적도 즉시 다시 요청한다 — 검증: 통합 테스트 (focus 이벤트, 요청 기록) [사용자 결정]
- DoD-30: 지갑 복원 중에는 0x를 요청하지 않고, 복원이 끝나면 연결이면 `/quote`, 미연결이면 `/price`를 요청한다 — 검증: 통합 테스트 (요청 기록) [사용자 결정]

### 3.2 경로 표시

- DoD-10: 견적 정보의 "수수료 티어" 행(`quote-fee-tier`)을 "경로" 행(`quote-route`)으로 대체한다 — 검증: 통합 테스트 (`data-testid`) [제안 후 승인]
- DoD-11: `quote-route[data-source]`는 선택 경로(`v3` | `0x`)다 — 검증: 통합 테스트 [사용자 결정]
- DoD-12: 선택 경로가 V3이면 경로 요약에 수수료 티어를 표시한다 — 검증: 통합 테스트 (`data-fee`) [제안 후 승인]
- DoD-13: 선택 경로가 0x이면 경로 요약에 `route.tokens`의 경유 토큰을 표시한다 — 검증: 통합 테스트 (`data-via`) [사용자 결정]
- DoD-14: 두 견적이 모두 성공하면 경로 요약에 선택 경로가 다른 경로보다 더 받는 양을 표시한다 — 검증: 통합 테스트 (`data-advantage-raw`) [사용자 결정] → exact-output AC-015로 한정: `exact-in`에만 적용하고 `exact-out`은 선택 경로가 다른 경로보다 덜 보내는 양을 표시한다
- DoD-15: 경로 행을 누르면 그 자리에 `quote-route-details`가 펼쳐지고, 0x 경로의 `route.fills` 항목마다 `quote-route-fill`을 하나씩 표시한다 — 검증: 통합 테스트 (`aria-expanded`, `quote-route-fill`의 data 속성) [사용자 결정] → route-panel AC-017로 대체: 경로 행 펼치기는 없어지고(AC-003), 0x 분할 경로는 경로 패널(AC-007~011)에 표시한다. 판정은 `route-panel-segment`·`route-panel-source`의 data 속성으로 하며 `quote-route` 누르기와 `aria-expanded` 판정은 없다

### 3.3 가격 영향

- DoD-16: 선택 경로가 0x이면 가격 영향은 F9 단가로 `(보내는 USD − 받는 USD) / 보내는 USD`다 — 검증: 단위 테스트 [사용자 결정]
- DoD-17: 0x 경로의 가격 영향에도 기존 등급(3% 이하 normal, 15% 이하 warning, 초과 error)과 15% 초과 시 주 버튼 `price-impact-too-high`를 적용한다 — 검증: 통합 테스트 [사용자 결정]

### 3.4 실행

- DoD-18: 선택 경로가 0x이고 승인이 필요하면 응답 `allowanceTarget`에 `maxUint256`을 승인한다. 0 초기화 대상 토큰은 기존 규칙(`lib/swap-transaction.ts`)을 따른다 — 검증: E2E (포크 AllowanceHolder 주소에 가짜 실행기) [제안 후 승인]
- DoD-19: 0x 경로 스왑은 클릭 시점 견적의 `transaction` to·data·value를 그대로 보낸다 — 검증: E2E (지갑 요청 기록) [사용자 결정]
- DoD-20: 0x 경로 스왑이 성공하면 보내는 토큰과 받는 토큰의 잔액이 바뀐다 — 검증: E2E (포크 잔액) [제안 후 승인]
- DoD-21: 원자 배치를 쓸 수 있는 지갑에서 0x 경로의 승인 필요 상태는 `[approve(allowanceTarget), 0x transaction]`을 `wallet_sendCalls` 한 번으로 보낸다 — 검증: E2E [제안 후 승인]
- DoD-22: 0x 경로의 F10 스왑 수수료는 `transaction`에 대한 `eth_estimateGas`로 추정하고 0x 응답의 `gas`를 쓰지 않는다 — 검증: 통합 테스트 (요청 기록) [제안 후 승인]
- DoD-23: F6 트랜잭션 상태는 0x 경로에도 기존 규칙 그대로 적용한다 — 검증: 통합 테스트 [제안 후 승인]

### 3.5 API 키와 프록시

- DoD-24: 0x API 키는 서버 전용 환경 변수 `ZEROX_API_KEY`에만 두고 클라이언트 번들에 없다 — 검증: `bun run check:build` (카나리아 추가) [사용자 결정]
- DoD-25: 0x 프록시는 `Origin` 헤더가 있으면 RPC 프록시와 같은 Origin 검사를 하고, `Origin`이 없으면 `Sec-Fetch-Site: same-origin`일 때만 허용한다. 둘 다 없거나 `Sec-Fetch-Site`가 다른 값이면 403이다(브라우저는 같은 출처 GET에 `Origin`을 붙이지 않는다) — 검증: 라우트 단위 테스트 [사용자 결정]
- DoD-26: 0x 프록시는 §4.1의 허용 쿼리만 상류로 전달한다 — 검증: 라우트 단위 테스트 [사용자 결정]
- DoD-27: 0x 프록시는 상류 요청에 `0x-api-key`와 `0x-version: v2` 헤더를 붙인다 — 검증: 라우트 단위 테스트 [사용자 결정]
- DoD-28: `ZEROX_API_KEY`가 없는 환경에서 기존 V3 동작이 그대로이고 기존 단위·통합·E2E 테스트가 §4.5 개정 밖에서는 수정 없이 통과한다. 단위·통합은 0x 프록시 기본 응답 503(키 없음)으로, E2E는 0x 상류 스텁 기본 응답(유동성 없음) 아래에서 확인한다(두 경우 모두 0x를 쓸 수 없어 결과가 같다) — 검증: `bun run test`, `bun run test:e2e` [사용자 결정]
- DoD-31: 0x 프록시는 상류 요청 쿼리에 경로의 `[chainId]`를 `chainId`로 붙인다 — 검증: 라우트 단위 테스트 (Ethereum·Base·Arbitrum 표본) [사용자 결정]

## 4. 인터페이스 계약

### 4.1 0x 프록시 라우트

- 환경 변수: `ZEROX_API_KEY`(서버 전용, `NEXT_PUBLIC_` 없음) [사용자 결정]
- `GET /api/0x/[chainId]/price`, `GET /api/0x/[chainId]/quote`. 상류는 `https://api.0x.org/swap/allowance-holder/price`·`/quote`다 [사용자 결정]
- 허용 쿼리: `sellToken`, `buyToken`, `sellAmount`, `slippagePpm`, `taker`. `quote`는 `taker`가 필수다. 그 밖의 쿼리는 전달하지 않는다 [제안 후 승인] → exact-output AC-027·§4.1로 개정: 두 방향 모두 허용 쿼리에 `buyAmount`를 더하고, `sellAmount`와 `buyAmount`가 정확히 하나만 있어야 하며 둘 다 없거나 둘 다 있거나 `buyAmount`가 양의 정수 문자열이 아니면 쿼리 오류(400)다
- 상류 체인: 프록시가 경로의 `[chainId]`를 상류 쿼리 `chainId`로 붙인다. 클라이언트가 보낸 `chainId` 쿼리는 허용 쿼리가 아니므로 버린다 [사용자 결정]
- 쿼리 오류(400): `sellToken`·`buyToken`·`sellAmount` 누락, `quote`의 `taker` 누락, 주소가 `0x`와 hex 40자가 아님, `sellAmount`가 양의 정수 문자열이 아님, `slippagePpm`이 0 이상의 정수 문자열이 아님 [제안 후 승인]
- 판정 순서: 체인 → Origin → 쿼리 → 키 → 상류 [제안 후 승인]
- 성공 응답: 상태 200, 0x 응답 JSON 그대로 [제안 후 승인]
- 오류 응답: 404 미지원 체인, 403 Origin 거절, 400 쿼리 오류, 503 키 없음, 502 상류 오류(상류 429 포함), 504 시간 초과 [제안 후 승인]
- 0x 요청의 ETH 주소 표기는 `0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE`다 [제안 후 승인]

### 4.2 설정

- 체인별 AllowanceHolder 주소 허용 목록. 0x 응답의 `allowanceTarget`과 `transaction.to`를 이 목록으로 검사한다 [제안 후 승인]

### 4.3 견적 상태

- `SwapQuote`에 `source: "v3" | "0x"`를 더한다 [제안 후 승인]
- `source`가 `0x`이면 `fills`(`from`·`to`·`source`·`proportionBps`), `tokens`(`route.tokens`), `minBuyAmount`, `allowanceTarget`, `transaction`(`to`·`data`·`value`, `/quote` 응답일 때만)을 둔다 [제안 후 승인]
- 견적 상태는 0x 사용 불가 여부를 드러낸다(§5.2) [제안 후 승인]

### 4.4 DOM

- `quote-route`: 경로 행. `aria-expanded`를 둔다 [제안 후 승인] → route-panel AC-017로 대체: `aria-expanded`를 제거하고 요약만 보여 준다(route-panel AC-003, §4.2). 아래 data 속성은 그대로다
  - `data-source`: `v3` | `0x` [제안 후 승인]
  - `data-fee`: 선택 경로가 V3일 때 수수료 티어 [제안 후 승인]
  - `data-via`: 선택 경로가 0x일 때 경유 토큰 주소. 소문자, 쉼표 구분. 경유 토큰이 없으면 빈 문자열 [제안 후 승인]
  - `data-advantage-raw`: 선택 경로 수령량 − 다른 경로 수령량(raw 정수 문자열, 음수 가능). 다른 경로 견적이 없으면 속성이 없다 [제안 후 승인]
  - `data-zerox`: `ok` | `no-liquidity` | `unavailable` | `no-key` [제안 후 승인]
  - 지갑 복원 중에는 `data-zerox`가 없다(EC-28) [사용자 결정]
- `quote-route-details`: 펼친 경로 상세 [제안 후 승인] → route-panel AC-017로 대체: 제거한다(route-panel AC-003, §4.2). 경로 상세는 경로 패널 `route-panel`이 보여 준다
- `quote-route-fill`: 0x fill 한 항목. `data-from`·`data-to`(소문자 주소), `data-source`(0x 소스 이름 그대로), `data-proportion-bps` [제안 후 승인] → route-panel AC-017로 대체: 제거한다(route-panel AC-003, §4.2). 0x fill은 구간별 소스 막대 `route-panel-segment`·`route-panel-source`로 보여 준다(route-panel AC-008·009)
- `quote-price-impact[data-severity]`에 `unknown`을 더한다 [제안 후 승인]
- `quote-fee-tier`를 제거한다 [제안 후 승인]

### 4.5 이전 스펙 개정

- F3 동결 테스트의 `quote-fee-tier[data-fee]` 판정은 `quote-route[data-fee]` 판정으로 바꾸는 판정 보조 수정만 허용한다. 테스트 의도와 it 이름은 바꾸지 않는다 [사용자 결정]
- F4 DoD-24(`getAmountOutMinimum(quote.amountOut, slippageBps)`)는 선택 경로가 V3일 때만 적용한다. 0x 경로는 DoD-9를 따른다 [사용자 결정]
- F4 DoD-23(슬리피지 변경 시 새 견적 RPC 요청 없음)은 그대로 유지한다 [사용자 결정]
- `SwapQuote`를 `source` 판별 union으로 바꿔 타입 검사가 깨지는 동결 테스트 3곳(`__tests__/swap/batch-send.test.tsx`의 307행 `fee` 사용, `__tests__/swap/native-eth-swap.test.tsx`의 398행 `atClick.quote.quote.fee` 대입, `__tests__/swap/quote-display.test.tsx`의 309·314행 견적 필드 사용 — 줄 번호는 main 기준)은 `source`로 타입을 좁히는 판정 보조 수정만 허용한다 [사용자 결정]
- 이 기능 때문에 그 밖의 동결 테스트가 깨지면 고치기 전에 보고하고, 이 절에 추가하는 사용자 승인을 받은 뒤 고친다 [사용자 결정]

## 5. 엣지 케이스와 실패 시나리오

### 5.1 도착 시점과 경합

- EC-1: V3와 0x 견적이 모두 끝날 때까지 견적 상태는 `loading`이다 — 검증: 통합 테스트 (fetch stub 지연) [사용자 결정]
- EC-2: 0x 프록시의 상류 요청이 5초를 넘기면 시간 초과 응답(504)을 돌려주고, 앱은 이를 0x 사용 불가로 본다 — 검증: 라우트 단위 테스트, 통합 테스트 [사용자 결정]
- EC-3: 토큰, 금액, 연결 계정 중 하나가 바뀌면 즉시 `loading`이 되고, 바뀌기 전 입력의 0x 응답은 표시와 상태에 반영하지 않는다. 체인 변경은 기존 F3 EC-13(입력 초기화, 견적 `idle`)을 따르고, 바뀌기 전 체인의 0x 응답도 반영하지 않는다 — 검증: 통합 테스트 (fetch stub 지연) [사용자 결정]
- EC-4: 서명 대기·pending 중 도착한 갱신 견적은 진행 중인 전송의 경로와 `transaction`을 바꾸지 않는다 — 검증: 통합 테스트 [제안 후 승인]
- EC-28: 지갑 복원 중에는 0x를 기다리지 않고 V3 결과만으로 견적 상태를 정하며, `quote-route`에 `data-zerox`가 없다. 복원이 끝나면 DoD-30대로 0x를 요청해 다시 고른다 — 검증: 통합 테스트 [사용자 결정]
- EC-17: 슬리피지만 바뀌면 0x는 다시 요청하고 V3는 견적 RPC를 다시 보내지 않는다 — 검증: 통합 테스트 (요청 기록) [사용자 결정]
- EC-23: 슬리피지가 바뀔 때 선택 경로가 0x이면 견적 상태는 즉시 `loading`이고 이전 `minBuyAmount`를 쓰지 않는다 — 검증: 통합 테스트 [사용자 결정]
- EC-24: 슬리피지가 바뀔 때 선택 경로가 V3이면 견적 상태는 `success`를 유지하고 최소 수령량을 F4 규칙대로 바로 다시 계산한다. 새 0x 응답이 오면 DoD-2로 다시 고른다 — 검증: 통합 테스트 [사용자 결정]
- EC-25: EC-24에서 새 0x 응답이 오기 전까지 `quote-route`에 `data-advantage-raw`가 없고 차이를 표시하지 않는다 — 검증: 통합 테스트 (`data-advantage-raw` 유무) [사용자 결정]

### 5.2 0x 실패

- EC-5: 키 없음, HTTP 오류, 429, 시간 초과, 응답 검증 실패는 모두 0x 사용 불가다 — 검증: 통합 테스트 (fetch stub) [사용자 결정]
- EC-6: 0x 응답의 토큰·보내는 금액이 요청과 다르면 응답 검증 실패다. 체인은 요청 경로로 정해진 것으로 보고 비교하지 않는다 — 검증: 단위 테스트 [제안 후 승인]
- EC-7: 0x 응답의 `allowanceTarget` 또는 `transaction.to`가 §4.2 허용 목록 밖이면 응답 검증 실패이고 승인·전송하지 않는다. 보내는 토큰이 ETH이면 `allowanceTarget`은 검사하지 않고 `transaction.to`만 검사한다 — 검증: 단위 테스트, 통합 테스트 [제안 후 승인]
- EC-26: `/price` 응답은 `transaction`이 없어도 검증을 통과한다. `transaction.to` 검사는 `/quote` 응답에만 하고, `/price` 응답은 토큰·보내는 금액 일치와 ERC-20 입력의 `allowanceTarget` 허용 목록만 검사한다 — 검증: 단위 테스트 [사용자 결정]
- EC-8: V3 성공 + 0x 사용 불가 또는 `liquidityAvailable: false`이면 V3 경로다 — 검증: 통합 테스트 [사용자 결정]
- EC-9: V3 `no-route` + 0x `liquidityAvailable: false`이면 `no-route`다 — 검증: 통합 테스트 [사용자 결정]
- EC-10: V3 `no-route` + 0x 사용 불가이면, 키 없음은 `no-route`, 그 밖은 `quote-error`다 — 검증: 통합 테스트 [사용자 결정]
- EC-11: V3 `error` + 0x 성공이면 0x 경로다 — 검증: 통합 테스트 [사용자 결정]
- EC-12: V3 `error` + 0x 사용 불가 또는 `liquidityAvailable: false`이면 `quote-error`다 — 검증: 통합 테스트 [사용자 결정]
- EC-13: 0x 사용 불가로 V3 경로가 선택되면 `quote-route[data-zerox]`가 `ok`가 아니고 경로 상세에 0x 견적 없음을 표시하며, 경고색과 주 버튼 변화는 없다 — 검증: 통합 테스트 (경로 상세의 0x 견적 없음 표시는 `quote-route-details`가 펼쳐진 상태의 `quote-route[data-zerox]` 값으로 판정, `primary-button[data-state]`) [사용자 결정] → route-panel AC-017로 대체: 경로 상세의 0x 견적 없음 표시는 경로 패널 다른 경로 영역의 `route-panel-unavailable[data-reason]`(route-panel AC-016)으로 판정한다. `quote-route[data-zerox]`가 `ok`가 아님, 경고색과 주 버튼 변화 없음은 그대로다

### 5.3 승인 경로 우대

- EC-14: V3 대상(SwapRouter02)과 0x 대상(`allowanceTarget`)의 allowance를 모두 읽는다 — 검증: 통합 테스트 (요청 기록) [사용자 결정]
- EC-15: 연결 상태에서 한쪽 경로만 allowance가 보내는 금액 이상이고, 다른 쪽이 더 받는 양이 allowance가 충분한 경로 수령량의 0.1%(10bps) 이하이면 allowance가 충분한 경로를 고른다 — 검증: 단위 테스트 (선택 함수) [사용자 결정] → exact-output AC-011로 한정: `exact-in`에만 적용하고 `exact-out`은 allowance를 최대 지불량과 비교하고, 다른 쪽이 덜 보내는 양이 승인된 경로 예상 보낼 양의 0.1%(10bps) 이하이면 승인된 경로를 고른다
- EC-18: 연결 상태에서 V3와 0x 견적이 모두 성공했으면 두 대상 allowance 읽기가 끝날 때까지 견적 상태가 `loading`이다. 한쪽 견적만 성공했거나 보내는 토큰이 ETH이면 기다리지 않고 기존 흐름(견적 `success`. 주 버튼은 ERC-20 입력이면 allowance 확인 중 `checking-allowance`, ETH 입력이면 `swap-ready`)을 따른다 — 검증: 통합 테스트 (요청 붙잡기) [사용자 결정]
- EC-19: allowance 읽기가 실패하면 승인 경로 우대 없이 DoD-2로 고른다 — 검증: 통합 테스트 [사용자 결정]
- EC-20: 미연결이면 승인 경로 우대를 하지 않는다 — 검증: 통합 테스트 [사용자 결정]
- EC-21: 승인 경로 우대로 수령량이 적은 경로를 고르면 `data-advantage-raw`는 음수이고, 화면은 승인된 경로로 적게 받음을 표시한다 — 검증: 통합 테스트 (`data-advantage-raw` 부호) [사용자 결정]

### 5.4 가격 영향

- EC-16: 선택 경로가 0x이고 보내는 토큰 또는 받는 토큰의 USD 단가가 없거나 조회에 실패하면 가격 영향은 알 수 없음(`data-severity=unknown`)이고 `price-impact-too-high`로 막지 않는다 — 검증: 통합 테스트 [제안 후 승인]
- EC-22: 선택 경로가 0x이고 USD 단가가 조회 중이면 견적 상태는 `loading`이다 — 검증: 통합 테스트 (단가 요청 붙잡기) [사용자 결정]
- EC-27: 선택 경로가 0x이고 보내는 금액의 USD 환산값이 0이면 가격 영향은 알 수 없음(`data-severity=unknown`)이고 `price-impact-too-high`로 막지 않는다 — 검증: 단위 테스트, 통합 테스트 [사용자 결정]

## 미결정 사항

없음
