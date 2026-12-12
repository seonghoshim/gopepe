# 스펙: route-panel (경로 패널)

- 상태: 완료
- Interview session: claude:0912b229-e32e-485f-95fe-89caeaadeb65 (동일 세션, 결산 확정 2026-12-07, 경로 없음 패널 추가 결정 2026-12-08)
- 최종 갱신: 2026-12-10

## 1. 목표

F13 `zerox-quote`의 견적 정보에는 경로를 한 줄로 요약하고, 0x 분할 경로는 행을 펼쳤을 때만 텍스트 목록으로 보여 준다. 그래서 실제로 실행할 경로가 몇 단계를 거치는지, 구간마다 어느 DEX에 얼마씩 나뉘는지, 선택하지 않은 경로와 비교하면 어떤지를 한눈에 보기 어렵다.

스왑 카드 옆(좁은 화면에서는 카드 아래)에 경로 패널을 둔다. 패널은 선택 경로를 출발·도착 토큰 선, 구간 목록, DEX별 비율 막대로 그린다. 다른 경로도 같은 형식의 그림과 예상 수령량으로 함께 보여 준다. 견적 정보의 경로 줄은 요약만 남긴다. 화면 근거는 `docs/overview.md`(저장소에서 추적하지 않는 로컬 정본 문서) §5 남은 기능 9번(카드 옆 경로 패널: 홉 수, 출발·도착 토큰 선, 구간별 DEX·비율 막대, 소스 수, 슬리피지, 블록)이며, 패널 배치는 AC-001·AC-002에 연결한다.

## 2. 비목표

- 사용자가 경로(0x/V3)를 직접 고르는 기능. F13 비목표를 유지한다.
- 경로 선택 규칙, 승인 경로 우대, 가격 영향, 최소 수령량, 승인·전송·배치 실행 흐름의 변경
- V3 견적의 블록 번호 표시와, 이를 위한 추가 RPC 요청
- 토큰 사이를 선으로 잇는 단계형 그래프 레이아웃. 구간은 목록으로 그린다.

## 3. 완료의 정의

### 3.1 표시 시점과 배치

- **AC-001:** 견적 상태가 `success`이면 경로 패널(`route-panel[data-state="ready"]`)을 표시한다. `loading`이면 같은 자리에 스켈레톤(`route-panel[data-state="loading"]`)을 표시한다. `no-route`이면 AC-021의 경로 없음 패널(`route-panel[data-state="no-route"]`)을 표시한다. `idle`·`error`·`wrap`이거나 보내는 토큰 또는 받는 토큰이 정해지지 않았으면 `route-panel`을 렌더링하지 않는다. `no-route`를 뺀 표시 조건은 견적 정보와 같다.
- **AC-021:** 견적 상태가 `no-route`이고 보내는 토큰과 받는 토큰이 모두 정해졌으면 `route-panel[data-state="no-route"]`를 표시한다. 패널에는 패널 머리(AC-005의 `route-panel-pair`, AC-006의 `route-panel-slippage`)와 `경로 없음` 안내 한 줄만 있고 `route-panel-route`는 없다. 안내 줄은 패널 머리보다 흐린 글자로 표시하고, 경고색과 `role="alert"`를 쓰지 않으며, 주 버튼 상태를 바꾸지 않는다.
- **AC-002:** 넓은 뷰포트(1280×800)에서는 패널이 스왑 카드 오른쪽에 놓인다(패널 왼쪽 끝 ≥ 카드 오른쪽 끝, 세로 위치가 겹침). 좁은 뷰포트(390×844)에서는 패널이 카드 아래에 놓인다(패널 위쪽 끝 ≥ 카드 아래쪽 끝).

### 3.2 견적 정보의 경로 줄

- **AC-003:** 견적 정보의 경로 줄(`quote-route`)은 요약만 보여 준다. 누를 수 있는 버튼이 아니고, `aria-expanded` 속성이 없으며, `quote-route-details`와 `quote-route-fill`을 렌더링하지 않는다.
- **AC-004:** `quote-route`의 data 속성(`data-source`·`data-fee`·`data-via`·`data-advantage-raw`·`data-zerox`)과 요약 문구(선택 경로 이름, 수수료 티어 또는 경유 토큰, 더 받는 양 또는 승인된 경로로 적게 받는 양)는 F13 DoD-10~14, EC-21·25·28과 같다. → exact-output AC-015로 한정: `exact-in`에만 적용하고 `exact-out`은 요약 문구와 `data-advantage-raw`가 더 받는 양 대신 덜 보내는 양(승인된 경로면 더 보내는 양)이다

### 3.3 패널 머리

- **AC-005:** 패널 머리에 출발 토큰 심볼과 도착 토큰 심볼을 선으로 이어 표시한다(`route-panel-pair[data-from][data-to]`, 사용자가 고른 보내는 토큰·받는 토큰).
- **AC-006:** 패널 머리에 현재 슬리피지 허용치 설정값을 `슬리피지 0.5%` 형식(견적 정보의 슬리피지 행과 같은 소수점 한 자리 표기, 예: `슬리피지 1.0%`)으로 한 번 표시한다(`route-panel-slippage[data-bps]`). 패널이 `ready` 또는 `no-route`일 때 표시값은 항상 현재 설정값이다. 선택 경로가 V3이면 설정을 바꾸는 즉시 갱신되고, 0x이면 EC-01에 따라 스켈레톤 뒤 새 값으로 표시된다. 패널이 `no-route`이면 견적 상태가 `no-route`로 남는 동안 즉시 갱신되고, `loading`이 되면 EC-01에 따른다.

### 3.4 경로 그림

- **AC-007:** 패널은 선택 경로 영역(`route-panel-route[data-role="selected"]`)을 먼저 보여 주고, 그 아래에 다른 경로 영역(`route-panel-route[data-role="alternative"]`)을 보여 준다. 지갑 복원 중(EC-05)에는 다른 경로 영역을 렌더링하지 않는다. 각 영역의 `data-source`는 그 경로(`v3` | `0x`)이며, 선택 경로 영역의 `data-source`는 `quote-route[data-source]`와 같다.
- **AC-008:** 0x 경로 영역은 `fills`를 (from, to) 쌍별 구간(`route-panel-segment[data-from][data-to]`)으로 묶는다. 구간은 그 쌍이 `fills`에 처음 나온 순서대로 위에서 아래로 나열하고, 구간 제목은 `DAI → WETH`처럼 두 토큰 심볼로 표시한다.
- **AC-009:** 각 구간에는 DEX(소스)별 막대 하나(`route-panel-source[data-source][data-proportion-bps]`)를 둔다. 같은 구간에 같은 `source`의 fill이 여럿이면 `proportionBps`를 합쳐 막대 하나로 그린다. 막대는 그 소스가 구간에 처음 나온 순서로 나열한다. `data-source`는 0x 소스 이름 그대로이고 `data-proportion-bps`는 합친 bps(10진 정수 문자열)다. 0 이상의 10진 정수 문자열이 아닌 `proportionBps`는 0으로 합산한다(EC-09). 막대 채움 너비는 합친 bps(`data-proportion-bps`) / 10000(보내는 금액 전체 대비)이고, 막대 옆에 DEX 이름과 비율을 소수점 최대 2자리, 끝의 0과 소수점을 지운 %로 표시한다(5000 → 50%, 1250 → 12.5%, 3333 → 33.33%).
- **AC-010:** V3 경로 영역은 보내는 토큰 → 받는 토큰 구간 하나와 막대 하나로 그린다. 막대의 DEX 이름은 `Uniswap V3 (0.05%)`처럼 수수료 티어를 포함하고(`data-source="Uniswap V3"`, `data-fee`는 V3 견적의 수수료 티어 `100` | `500` | `3000` | `10000`이고, 선택 경로가 V3이면 `quote-route[data-fee]`와 같다), 비율은 100%(`data-proportion-bps="10000"`)다.
- **AC-011:** 0x 경로 영역의 구간 토큰 심볼은 `route.tokens`의 심볼을 쓰고, `route.tokens`에 없는 주소는 F13과 같이 축약 주소(`0x1234…abcd`)로 표시한다. V3 경로와 패널 머리는 사용자가 고른 토큰의 심볼(ETH 포함)을 쓴다. 모든 `data-from`·`data-to` 주소는 소문자다.

### 3.5 경로 지표

- **AC-012:** 각 경로 영역에 홉 수를 `2홉` 형식으로 표시한다(`route-panel-route[data-hops]`). 홉 수는 구간을 간선으로 볼 때, 출발 토큰에서 도착 토큰까지 토큰을 중복하지 않는 경로 중 가장 긴 경로의 구간 수다. 예를 들어 DAI→USDC, DAI→WETH, WETH→USDC 구간이 있으면 2홉이다. 출발·도착 토큰은 사용자가 고른 보내는 토큰·받는 토큰이고 주소는 대소문자를 구분하지 않는다. 보내는 토큰 또는 받는 토큰이 ETH이면 ETH 주소(`0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE`)와 그 체인의 WETH 주소를 같은 토큰으로 본다. V3 경로는 항상 1홉이다.
- **AC-013:** 각 경로 영역에 소스 수를 `소스 3개` 형식으로 표시한다(`route-panel-route[data-source-count]`). 소스 수는 그 경로의 fill에 나오는 서로 다른 `source` 이름의 개수다. V3 경로는 1이다.
- **AC-014:** 0x 경로 영역에는 0x 응답의 `blockNumber`를 `블록 26,535,894` 형식으로 표시한다(`route-panel-route[data-block]`, 10진 정수 문자열). V3 경로 영역에는 블록을 표시하지 않고 `data-block` 속성도 없다. 패널 때문에 RPC 요청이 늘지 않는다.

### 3.6 다른 경로 비교

- **AC-015:** 다른 경로의 견적이 성공했으면 다른 경로 영역에 AC-008~014와 같은 형식의 경로 그림을 선택 경로보다 흐리게 그리고, 그 경로의 예상 수령량을 견적 정보의 예상 수령량(`quote-amount-out`)과 같은 형식(예: `2,948.30 USDC`)으로 표시한다(`route-panel-amount[data-amount-raw]`, raw 정수 문자열). 0x가 선택돼도 V3를, V3가 선택돼도 0x를 보여 준다. 지갑 복원 중(EC-05)에는 다른 경로 영역을 렌더링하지 않는다. → exact-output AC-015로 한정: `exact-in`에만 적용하고 `exact-out`은 다른 경로의 예상 수령량 대신 예상 보낼 양을 보내는 토큰 단위로 표시한다(`route-panel-amount[data-amount-raw]`)
- **AC-016:** 다른 경로의 견적이 없으면 다른 경로 영역에 그림과 수령량 대신 안내 한 줄(`route-panel-unavailable[data-reason]`)을 표시한다. 문구는 아래와 같다.

  | 다른 경로 | 결과 | `data-reason` | 문구 |
  |---|---|---|---|
  | 0x | 유동성 없음(`liquidityAvailable: false`) | `no-liquidity` | 0x 견적 없음 |
  | 0x | 키 없음 외 사용 불가(HTTP 오류·429·시간 초과·응답 검증 실패) | `unavailable` | 0x 견적 없음 |
  | 0x | 키 없음 | `no-key` | 0x 견적 없음 |
  | V3 | `no-route` | `no-route` | V3 직접 풀 없음 |
  | V3 | `error` | `error` | V3 견적 실패 |

  0x의 `data-reason`은 F13 §4.4의 `quote-route[data-zerox]` 값과 같다. 안내 줄은 경고색을 쓰지 않으며 주 버튼 상태를 바꾸지 않는다.

- **AC-019:** 선택 경로가 V3이고 슬리피지 변경으로 0x를 새로 요청해, 새 슬리피지에 대한 0x 응답이 아직 없는 동안(EC-02) 다른 경로 영역은 스켈레톤(`route-panel-route[data-role="alternative"][data-state="loading"]`)이고, 이전 경로 그림·예상 수령량·안내 줄을 렌더링하지 않는다. 선택 경로 영역은 `data-state="ready"`를 유지한다.

- **AC-020:** 입력이 같은 채로 주기 갱신이나 창 포커스 복귀로 견적을 다시 받는 동안(F3 DoD-30, F13 DoD-5·29) 패널은 `ready`를 유지하고 두 영역의 이전 그림·수령량·안내 줄을 그대로 둔다. 새 결과가 오면 교체한다. V3 갱신 읽기가 실패하면 F3 EC-9대로 V3의 이전 표시를 유지한다. 0x 갱신 결과는 사용 불가·키 없음·유동성 없음(F13 EC-5)을 포함해 새 결과로 보고, F13 DoD-2·EC-8대로 다시 고른 선택 경로에 따라 두 영역을 다시 그린다. 이때 0x가 다른 경로이면 AC-016을 따른다.

### 3.7 이전 스펙과의 관계와 회귀

- **AC-017:** 이 스펙은 F13 DoD-15(경로 행을 눌러 `quote-route-details`·`quote-route-fill` 펼치기)를 AC-003·AC-007~011로, F13 EC-13의 "경로 상세에 0x 견적 없음 표시"를 AC-016으로 대체한다. EC-13의 나머지 조건(`quote-route[data-zerox]`가 `ok`가 아님, 경고색과 주 버튼 변화 없음)은 그대로다. F13 DoD-15와 EC-13의 경로 상세 판정은 같은 의도를 패널 판정(`route-panel-source`, `route-panel-unavailable`)으로 확인하며, `quote-route`를 누르거나 `aria-expanded`를 판정하는 단계는 없어진다. `quote-route`의 data 속성 판정(F13 DoD-10~14, EC-21·25·28)은 바뀌지 않는다.
- **AC-018:** 견적 상태, 선택 경로, 최소 수령량, 가격 영향, 주 버튼 상태와 전송 내용은 이 기능 전과 같다. 기존 단위·통합·포크·E2E 테스트는 AC-017의 판정 대체 밖에서는 수정 없이 통과한다.

## 4. 인터페이스 계약

근거: 이번 Interview 결산(결정 1~12, 사용자 확정 2026-12-07)과 Plan 단계 추가 사용자 결정(2026-12-07, `proportionBps` 형식 오류는 비율만 0으로 취급, EC-09), 사용자 최종 검토 중 추가 결정(2026-12-08, `no-route` 경로 없음 패널, AC-021), `docs/specs/zerox-quote.md` §4.3·§4.4·§5(F13 견적 상태와 DOM 계약), 0x Swap API v2 실제 `/price` 응답(`route.fills`·`route.tokens`·`blockNumber` 필드 확인, F13 개발 중 수집본)

이 기능은 외부 API, 프록시 라우트, 환경 변수를 바꾸지 않는다. 경계는 0x 응답에서 읽는 필드와 화면 DOM 계약이다.

### 4.1 0x 응답에서 읽는 필드

- 진입 조건: F13의 0x `/price`·`/quote` 응답이 F13 검증(EC-5·6·7·26)을 통과했다.
- 입력: `route.fills`(`from`·`to`·`source`·`proportionBps`), `route.tokens`(`address`·`symbol`), `buyAmount`, 그리고 이번에 새로 읽는 `blockNumber`(10진 정수 문자열)
- 성공 결과: 패널의 0x 경로 영역에 구간, 막대, 홉 수, 소스 수, 블록을 표시한다.
- 실패 결과: `blockNumber`가 없거나 0 이상의 10진 정수 문자열이 아니면 블록 표시만 생략한다(EC-04). 이 필드는 F13 응답 검증 조건에 넣지 않으므로 0x 사용 가능 여부와 경로 선택은 바뀌지 않는다. fill의 `proportionBps`가 0 이상의 10진 정수 문자열이 아니면 그 fill의 비율만 0으로 합산한다(EC-09). 이 형식도 F13 응답 검증 조건에 넣지 않으므로 0x 사용 가능 여부와 경로 선택은 바뀌지 않는다.
- 적용 정책: F13 응답 검증과 허용 목록 규칙은 그대로다.

### 4.2 DOM

- 진입 조건: AC-001의 표시 조건
- `route-panel`: 패널 전체. `data-state`: `loading` | `ready` | `no-route`(AC-021). `no-route`에는 `route-panel-pair`·`route-panel-slippage`만 있고 `route-panel-route`·`route-panel-segment`·`route-panel-source`·`route-panel-amount`·`route-panel-unavailable`이 없다
- `route-panel-pair`: 출발·도착 토큰 선. `data-from`·`data-to`(소문자 주소)
- `route-panel-slippage`: 슬리피지 허용치. `data-bps`(설정값 bps)
- `route-panel-route`: 경로 영역
  - `data-role`: `selected` | `alternative`. 지갑 복원 중에는 `alternative` 영역이 없다(EC-05)
  - `data-state`: `loading` | `ready`(AC-019)
  - `data-source`: `v3` | `0x`
  - `data-hops`: 홉 수. 계산할 수 없으면 속성이 없다(EC-03)
  - `data-source-count`: 소스 수
  - `data-block`: 0x 경로이고 `blockNumber`가 유효할 때만 있다
  - `data-state="loading"`이거나 경로 견적이 없는 다른 경로 영역에는 `data-hops`·`data-source-count`·`data-block`이 없다
- `route-panel-segment`: 구간. `data-from`·`data-to`(소문자 주소)
- `route-panel-source`: 구간 안의 DEX별 막대. `data-source`, `data-proportion-bps`(구간 안 같은 소스 합계), V3이면 `data-fee`(V3 견적의 수수료 티어)
- `route-panel-amount`: 다른 경로 영역의 예상 수령량. `data-amount-raw`
- `route-panel-unavailable`: 다른 경로 영역의 견적 없음 안내. `data-reason`: `no-liquidity` | `unavailable` | `no-key` | `no-route` | `error`
- 제거: `quote-route`의 `aria-expanded`, `quote-route-details`, `quote-route-fill`
- 유지: `quote-route`의 `data-source`·`data-fee`·`data-via`·`data-advantage-raw`·`data-zerox`
- 적용 정책(호환성): `quote-route`의 유지 속성은 F13 §4.4와 같은 의미다. 제거한 testid의 판정 대체 범위는 AC-017을 따른다.

## 5. 엣지 케이스와 실패 시나리오

### EC-01 견적 갱신 중

패널이 `ready`일 때 토큰, 금액, 연결 계정, 슬리피지(선택 경로가 0x일 때) 변경으로, 또는 패널이 `no-route`일 때 입력 변경으로 견적 상태가 `loading`이 되면 패널 전체를 스켈레톤(`data-state="loading"`)으로 바꾼다. 이전 경로 그림은 남기지 않는다. 체인을 바꿔 견적이 `idle`이 되면 패널을 렌더링하지 않는다.

- 연결 AC: AC-001, AC-021

### EC-02 V3 선택 중 0x 재요청(F13 EC-24)

선택 경로가 V3이고 슬리피지만 바뀌어 견적 상태가 `success`로 남은 채 0x를 다시 요청하는 동안, 선택 경로 영역은 그대로 두고 다른 경로(0x) 영역에만 스켈레톤을 표시한다. 이전 0x 경로 그림과 수령량은 남기지 않는다. 새 0x 응답이 오면 F13 DoD-2로 다시 고른 결과에 따라 두 영역을 다시 그린다.

- 연결 AC: AC-015, AC-019

### EC-03 경로를 이루지 못하는 fills

0x `fills`의 구간으로 출발 토큰에서 도착 토큰까지 가는 경로가 없으면 그 영역의 홉 수를 표시하지 않고 `data-hops` 속성도 두지 않는다. 구간, 막대, 소스 수는 그대로 표시한다. 견적 상태와 경로 선택은 바뀌지 않는다.

- 연결 AC: AC-012

### EC-04 blockNumber 없음 또는 형식 오류

0x 응답에 `blockNumber`가 없거나 0 이상의 10진 정수 문자열이 아니면 0x 경로 영역의 블록 표시와 `data-block` 속성만 생략한다. 0x 응답은 계속 유효하고 경로 선택에 그대로 참여한다.

- 연결 AC: AC-014

### EC-05 지갑 복원 중(F13 EC-28)

지갑 복원 중이라 0x를 기다리지 않고 V3 결과만으로 견적이 `success`이면, 패널은 선택 경로(V3) 영역만 표시하고 다른 경로 영역은 렌더링하지 않는다. 복원이 끝나 0x 결과가 오면 AC-015·AC-016대로 다른 경로 영역을 표시한다.

- 연결 AC: AC-007, AC-015

### EC-06 승인 경로 우대로 적게 받는 경로 선택(F13 EC-21)

승인 경로 우대로 수령량이 적은 경로가 선택돼도 패널은 선택 경로를 선택 경로 영역에, 더 받는 경로를 다른 경로 영역에 그린다. 다른 경로 영역의 예상 수령량이 선택 경로보다 크게 표시된다.

- 연결 AC: AC-007, AC-015

### EC-07 다른 경로 견적 실패

선택 경로가 V3이고 0x가 유동성 없음, 사용 불가, 키 없음이거나, 선택 경로가 0x이고 V3가 `no-route` 또는 `error`이면 다른 경로 영역에 AC-016의 안내 한 줄만 표시한다. 경고색, 주 버튼, 견적 상태는 바뀌지 않는다.

- 연결 AC: AC-016, AC-017

### EC-08 심볼을 모르는 토큰

0x `fills`의 주소가 `route.tokens`에 없으면 구간 제목에 축약 주소를 쓰고 `data-from`·`data-to`에는 소문자 전체 주소를 둔다.

- 연결 AC: AC-011

### EC-09 proportionBps 형식 오류

0x fill의 `proportionBps`가 0 이상의 10진 정수 문자열이 아니면 그 fill의 비율만 0으로 본다. 구간, 막대(DEX 이름), 소스 수, 홉 수는 그 fill을 포함해 그대로 계산하고 표시하며, 그 막대의 비율은 합산 결과(다른 fill이 없으면 0%)다. F13 응답 검증과 경로 선택은 바뀌지 않는다.

- 연결 AC: AC-009, AC-012, AC-013

## 미결정 사항

없음
