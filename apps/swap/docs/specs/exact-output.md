# 스펙: exact-output (받는 금액 지정)

- 상태: 완료
- Interview session: claude:282dd944-8252-4fe5-8d6f-853484e73274 (동일 세션, 결산 확정 2026-12-09, 0x ETH 보내기 결정 추가 2026-12-09, 견적 칸 편집 결정 추가 2026-12-09, 견적 칸 포커스 쉼표 제거 결정 추가 2026-12-11)
- 최종 갱신: 2026-12-12

## 1. 목표

지금은 보내는 금액만 정할 수 있어서, "정확히 1,000 USDC를 받고 싶다"처럼 받을 양이 정해진 사용자는 보내는 금액을 여러 번 바꿔 가며 맞춰야 한다. 받는 칸은 읽기 전용이다(F2 `token-amount-input` DoD-33).

받는 칸에도 금액을 입력할 수 있게 한다. 마지막에 입력한 칸의 금액이 지정 금액이 되고, 반대 칸은 견적으로 채운다. 받는 금액을 지정하면 Uniswap V3(`quoteExactOutputSingle`·`exactOutputSingle`)와 0x(`buyAmount`)를 함께 견적하고, 예상 보낼 양이 적은 경로로 실행한다. 슬리피지 보호는 최소 수령량 대신 최대 지불량으로 한다. 화면 근거는 스왑 카드의 두 금액 칸(`token-field[data-side]`)과 견적 정보(`quote-details`)이며 AC-001~006, AC-013~016, AC-031에 연결한다.

## 2. 비목표

- 멀티홉 V3 경로(`exactOutput` 다중 경로). V3는 지금처럼 단일 홉만 다룬다.
- 사용자가 경로(0x/V3)를 직접 고르는 기능. F13 비목표를 유지한다.
- 뒤집기·토큰 맞바꿈 때 지정 금액을 반대 칸으로 옮기는 동작. 지금처럼 금액을 비운다.
- 실제 0x API를 호출하는 자동 테스트. F13 정책대로 배포 후 수동으로 확인한다.
- 0x Permit2, Gasless, 통합자 수수료 등 F13 비목표 전체

## 3. 완료의 정의

### 3.1 입력과 지정 방향

- **AC-001:** 받는 칸 금액 칸(`token-field[data-side="out"] [data-testid="amount-input"]`)은 보내는 칸과 같은 입력 규칙(F2 DoD-27·28: 숫자와 소수점 하나, 쉼표는 소수점으로)으로 사용자 입력을 받는다. 이 AC는 F2 DoD-33(받는 칸은 입력을 받지 않는다)을 대체한다.
- **AC-002:** 지정 방향은 마지막에 사용자가 입력한 칸이다. 받는 칸에 입력하면 받는 금액 지정(`exact-out`), 보내는 칸에 입력하면 보내는 금액 지정(`exact-in`)이 된다. 현재 지정 방향은 스왑 카드의 두 `token-field`에 `data-specified`(`true` | `false`)로 드러난다. 지정한 칸이 `true`, 반대 칸이 `false`다. 페이지를 처음 열면 `exact-in`이다.
- **AC-003:** 지정하지 않은 칸은 견적으로 채운다. `exact-out`이면 보내는 칸에 선택 경로의 예상 보낼 양을 표시하고 `data-amount-in-raw`(raw 정수 문자열)를 둔다. 견적 중(`loading`)이면 스켈레톤, `idle`·`no-route`·`error`이면 빈 값(placeholder `0`)이다. `exact-in`의 받는 칸 표시는 지금과 같다(F3, `data-amount-out-raw`).
- **AC-004:** 뒤집기(F2 DoD-7)나 반대쪽 토큰 선택에 따른 맞바꿈(F2 DoD-6) 뒤에는 두 칸 금액이 모두 빈 값이고 지정 방향은 `exact-in`이다(F2 DoD-8 유지).
- **AC-005:** 지정한 칸의 토큰을 모달에서 다른 토큰으로 바꾸면(맞바꿈이 아님) 지정 금액을 유지하고, 새 토큰 decimals를 넘는 소수 자릿수를 반올림 없이 잘라낸다(F2 DoD-29·EC-29를 지정한 칸에 적용). 지정하지 않은 칸의 토큰을 바꾸면 지정 금액과 지정 방향은 그대로이고 견적을 다시 받는다.
- **AC-006:** `exact-out`에서 보내는 칸의 `최대` 버튼을 누르면 F2 DoD-30~32의 값이 보내는 칸에 들어가고 지정 방향은 `exact-in`이 된다. 받는 칸에는 `최대` 버튼이 없다.
- **AC-007:** 성공 뒤 금액 비우기는 두 칸을 모두 비우고 지정 방향을 `exact-in`으로 되돌린다. 적용 조건은 기존 규칙 그대로다. 스왑 영수증 성공(F5 DoD-19), wrap·unwrap 영수증 성공(F7 DoD-32), 선택 체인·계정이 클릭 시점과 같은 배치 성공(F12 DoD-18)이다. 체인 변경 초기화(F3 EC-13)도 두 칸을 비우고 `exact-in`으로 되돌린다.
- **AC-031:** 지정하지 않은 칸(견적으로 채운 칸)은 포커스가 있는 동안 표시값에서 천 단위 구분 쉼표만 뺀 값(예: `2,500` → `2500`, `1,234.5` → `1234.5`. 소수 자릿수는 표시값 그대로)으로 표시하고, 포커스가 들어올 때 그 값 전체를 선택한다. 포커스가 있는 동안 견적이 갱신돼도 같은 형식(쉼표 없음)으로 표시한다. 반영된 입력 없이 지정하지 않은 칸인 채로 포커스가 나가면 다시 천 단위 쉼표가 있는 표시(F3 DoD-11·AC-003의 `formatTokenAmount` 형식)로 돌아간다. 이 포커스 중 표시는 F3 DoD-11·AC-003 표시 형식의 예외이며, 칸의 raw 속성(§4.4)과 지정 방향을 바꾸지 않는다. 이 상태에서 AC-001의 입력 규칙(F2 DoD-27·28)으로 반영되는 입력을 하면 표시값 전체가 그 입력으로 바뀌고 그 칸이 지정 칸이 된다(AC-002). 사용자가 선택을 풀고 표시값 일부를 고치면 고친 문자열 전체에 같은 입력 규칙을 적용한다. 두 경우 모두 규칙상 반영되지 않는 입력이면 칸의 값과 지정 방향은 그대로다. 지정한 칸에 포커스가 들어올 때는 값을 선택하지 않는다(지금 보내는 칸과 같다).

### 3.2 견적과 경로 선택

- **AC-008:** `exact-out`이면 V3는 4개 수수료 티어 각각에 `quoteExactOutputSingle`(`amount` = 지정 받는 금액)을 요청하고, 성공한 티어 중 `amountIn`이 가장 작은 티어를 고른다. 같으면 낮은 수수료 티어다. revert, `amountIn` ≤ 0, 풀 유동성 부족으로 지정 금액을 채울 수 없는 티어는 후보에서 뺀다. 후보가 없으면 V3는 `no-route`다.
- **AC-009:** `exact-out`이면 0x는 `buyAmount` = 지정 받는 금액으로 요청한다(`sellAmount`를 보내지 않는다). 연결이면 `/quote`(`taker` 포함), 미연결이면 `/price`다(F13 DoD-1·4와 같다). `slippagePpm`은 F13 DoD-8과 같다.
- **AC-010:** `exact-out`에서 두 견적이 모두 성공하면 예상 보낼 양(V3 `amountIn`, 0x `sellAmount`)이 적은 쪽을 선택 경로로 한다. 같으면 V3다.
- **AC-011:** `exact-out`의 승인 경로 우대는 F13 EC-15를 보내는 양 기준으로 바꿔 적용한다. 연결 상태에서 한쪽 경로만 allowance가 그 경로의 최대 지불량 이상이고, 다른 쪽이 덜 보내는 양이 allowance가 충분한 경로의 예상 보낼 양의 0.1%(10bps) 이하이면 allowance가 충분한 경로를 고른다. AC-010보다 먼저다.
- **AC-012:** `exact-out`의 견적 주기 갱신(15초), 숨겨진 탭에서의 주기 요청 중단, 창 포커스 복귀 재요청, 지갑 복원 중 0x 대기 규칙, 실패 조합(F13 EC-8~12)은 `exact-in`과 같다.

### 3.3 견적 정보와 경로 표시

- **AC-013:** `exact-out`이면 견적 정보에서 최소 수령량 행(`quote-amount-out-minimum`) 대신 최대 지불량 행(`quote-amount-in-maximum[data-amount-in-maximum-raw]`)과 그 USD(`quote-amount-in-maximum-usd`)를 표시한다. 최대 지불량은 선택 경로가 V3이면 `ceil(amountIn × (10000 + 슬리피지 bps) / 10000)`, 0x이면 응답의 `maxSellAmount`다. `exact-in`이면 지금과 같이 최소 수령량 행만 있고 최대 지불량 행은 없다.
- **AC-014:** `exact-out`의 예상 수령량 행(`quote-amount-out[data-amount-out-raw]`)은 지정 받는 금액이다. 환율(`quote-rate`)은 지정 받는 금액과 선택 경로의 예상 보낼 양으로 계산한다.
- **AC-015:** `exact-out`에서 `quote-route[data-advantage-raw]`는 다른 경로 예상 보낼 양 − 선택 경로 예상 보낼 양(raw 정수 문자열, 음수 가능)이고, 경로 요약은 선택 경로가 덜 보내는 양(음수이면 승인된 경로로 더 보내는 양)을 표시한다. 다른 경로 견적이 없으면 속성이 없다. 경로 패널의 다른 경로 금액(`route-panel-amount[data-amount-raw]`)은 다른 경로의 예상 보낼 양이고 보내는 토큰 단위로 표시한다. 경로 패널은 `exact-out`일 때 `route-panel[data-trade-type="exact-out"]`, 그 밖에는 `data-trade-type="exact-in"`을 둔다.
- **AC-016:** `exact-out`의 가격 영향은 선택 경로의 예상 보낼 양을 보내는 금액으로 보고 계산한다. V3는 F3의 slot0 기준 계산에 예상 보낼 양을, 0x는 F13 DoD-16의 USD 계산에 예상 보낼 양을 넣는다. 등급과 `price-impact-too-high` 차단(F13 DoD-17)은 같다.
- **AC-017:** `exact-out`의 USD 표시에서 보내는 칸 USD는 예상 보낼 양 × 보내는 토큰 단가, 받는 칸 USD는 지정 받는 금액 × 받는 토큰 단가다(F9). 네트워크 수수료 등급(F10의 수수료 대 보내는 금액 비율)은 예상 보낼 양 기준이다.

### 3.4 주 버튼

- **AC-018:** `exact-out`에서 지정 받는 금액이 비었거나 0이면 `enter-amount`, 비활성이다(F2 DoD-36과 같다).
- **AC-019:** `exact-out`에서 견적이 `success`이고 최대 지불량이 보내는 토큰 잔액보다 크면 `insufficient-balance`, 비활성이다. 예상 보낼 양이 잔액 이하여도 최대 지불량이 잔액보다 크면 같다. 보내는 토큰이 ETH이고 선택 경로가 0x이며 `/quote` 응답의 `transaction.value`가 있으면 최대 지불량과 `transaction.value` 중 큰 값을 잔액과 비교한다. 견적이 `success`가 아니면 잔액 부족을 판정하지 않고, 주 버튼은 그 견적 상태에 대한 기존 F3·F13 규칙을 따른다.
- **AC-020:** `exact-out`에서 ERC-20 입력의 승인 필요 여부는 선택 경로 승인 대상의 allowance < 최대 지불량이다. 승인 금액은 F5·F13 규칙(`maxUint256`, 0 초기화 대상 토큰은 기존 규칙)과 같고 0 초기화 판정의 비교 금액은 최대 지불량이다.

### 3.5 실행

- **AC-021:** `exact-out`에서 선택 경로가 V3이면 SwapRouter02 `multicall(deadline, …)`에 `exactOutputSingle`(`amountOut` = 지정 받는 금액, `amountInMaximum` = AC-013의 최대 지불량, 선택한 수수료 티어, `sqrtPriceLimitX96` = 0)을 보낸다. 스왑이 성공하면 받는 토큰 잔액은 지정 받는 금액만큼 늘고 보내는 토큰 잔액은 최대 지불량 이하로 줄어든다.
- **AC-022:** `exact-out`이고 보내는 토큰이 ETH이며 선택 경로가 V3이면 `value` = 최대 지불량이고, multicall에 `exactOutputSingle` 다음 `refundETH()`를 붙인다. 스왑이 성공하면 쓰지 않은 ETH가 계정으로 돌아온다(계정 ETH 감소량 = 실제 지불량 + 가스비). 이 AC는 F7 `native-eth` 비목표의 `exactOutput`·`refundETH`를 대체한다.
- **AC-023:** `exact-out`이고 받는 토큰이 ETH이며 선택 경로가 V3이면 `exactOutputSingle`의 `recipient`를 라우터 자신으로 두고 `unwrapWETH9(지정 받는 금액, 계정)`를 붙인다(F7의 ETH 받기 방식과 같다).
- **AC-024:** `exact-out`에서 선택 경로가 0x이면 클릭 시점 `/quote` 응답의 `transaction` to·data·value를 그대로 보낸다(F13 DoD-19와 같다). 승인 대상은 `allowanceTarget`이다.
- **AC-025:** `exact-out`의 원자 배치(F12), 트랜잭션 상태(F6), 네트워크 수수료 추정(F10, 실제 보낼 트랜잭션에 대한 `eth_estimateGas`)은 위 트랜잭션에 `exact-in`과 같은 규칙으로 적용한다.

### 3.6 ETH ↔ WETH

- **AC-026:** 보내는 토큰과 받는 토큰이 ETH와 그 체인의 WETH이면 `exact-out`도 견적 없이 `wrap`이다. 보내는 칸에는 지정 받는 금액과 같은 양을 표시하고, 0x를 요청하지 않으며, 최대 지불량 행이 없다. 잔액 부족은 지정 받는 금액 > 보내는 토큰 잔액으로 판정하고, 전송은 F7의 `deposit`·`withdraw`를 지정 받는 금액으로 보낸다.

### 3.7 0x 프록시

- **AC-027:** 0x 프록시 허용 쿼리에 `buyAmount`를 더한다. `sellAmount`와 `buyAmount` 중 정확히 하나가 있어야 하고, 둘 다 있거나 둘 다 없으면 400이다. `buyAmount`는 양의 정수 문자열이어야 하며 아니면 400이다. 그 밖의 F13 §4.1 규칙은 같다.

### 3.8 이전 스펙과의 관계와 회귀

- **AC-028:** `exact-in`의 견적, 경로 선택, 최소 수령량, 가격 영향, 주 버튼 상태, 전송 내용은 이 기능 전과 같다. 기존 DOM 속성의 값과 의미도 같고, `token-field[data-specified]`와 `route-panel[data-trade-type]`만 추가된다. 기존 자동 테스트는 F2 DoD-33 판정을 뺀 범위에서 수정 없이 통과한다.
- **AC-029:** 이전 스펙에서 보내는 금액(`amountInRaw`), 예상 수령량, 최소 수령량을 기준으로 하는 규칙은 `exact-in`에만 적용한다. `exact-out`에는 이 스펙의 해당 AC를 적용한다. 대응은 다음과 같다.
  - F2 DoD-37·EC-25~27, F3 DoD-31·F7 DoD-6의 판정 순서에서 견적 전 `insufficient-balance`(금액 > 잔액) → `exact-out`은 AC-019·EC-09(견적 `success` 뒤 최대 지불량 기준)
  - F5 DoD-10·11·EC-12·16, F12 DoD-8의 allowance 비교 금액(`amountInRaw`) → `exact-out`은 AC-020(최대 지불량)
  - F5 DoD-8·F7 DoD-3의 `amount-too-small`(최소 수령량 0) → `exact-out`은 판정하지 않는다. 지정 받는 금액이 0보다 크고(AC-018) 보호 기준이 최대 지불량(AC-013)이기 때문이다
  - F7 DoD-8(ETH 보내기 `value` = 보내는 금액) → `exact-out`은 AC-022(`value` = 최대 지불량)
  - F7 DoD-21·22(wrap·unwrap 금액 = 보내는 금액) → `exact-out`은 AC-026(지정 받는 금액)
  - F13 DoD-14·route-panel AC-004(경로 요약의 더 받는 양) → `exact-out`은 AC-015(덜 보내는 양)
  - F9 DoD-16(보내는 칸 USD), F10 DoD-24·36(수수료 추정 입력과 수수료 대 보내는 금액 비율) → `exact-out`은 AC-017·AC-025(예상 보낼 양과 실제 보낼 트랜잭션 기준)
  - F10 DoD-30·31·EC-23의 `valueWei`(ETH 입력·wrap이면 보내는 금액) → `exact-out`은 실제 보낼 트랜잭션의 `value`다. V3 ETH 보내기는 최대 지불량(AC-022), 0x ETH 보내기는 `transaction.value`(AC-024), wrap은 지정 받는 금액(AC-026), 그 밖은 0이다. `/quote` 응답 전(미연결 `/price`)이면 0x ETH 보내기의 `valueWei`는 `maxSellAmount`다
  - F10 DoD-35(15초 갱신으로 최소 수령량만 바뀌면 재추정하지 않음) → `exact-out`은 15초 갱신으로 최대 지불량(V3 `amountInMaximum`과 ETH 보내기의 `value`)만 바뀌면 `eth_estimateGas`를 다시 보내지 않는다. `isEthShortage`의 `valueWei`는 갱신된 값으로 다시 계산한다. DoD-36의 추정 키는 `exact-out`에서 `amountInRaw` 대신 지정 방향과 지정 받는 금액을 쓴다
  - F13 DoD-2(수령량 기준 경로 선택) → `exact-out`은 AC-010
  - F13 EC-15(승인 경로 우대의 수령량 기준) → `exact-out`은 AC-011
  - F13 DoD-9·F4 DoD-24(최소 수령량) → `exact-out`은 AC-013(최대 지불량)
  - F13 §4.1 허용 쿼리와 쿼리 오류 → AC-027·§4.1로 개정(두 방향 모두 적용)
  - F13 비목표의 "받는 금액 지정(exactOutput)" → 이 스펙으로 해소
  - F3 DoD-11·14·15(받는 칸에 예상 수령량, 빈 값, 스켈레톤) → `exact-out`의 받는 칸은 지정 금액이고, 예상 값 표시는 보내는 칸이 맡는다(AC-003). 견적으로 채운 칸에 포커스가 있는 동안은 두 방향 모두 천 단위 쉼표를 뺀 값으로 표시한다(AC-031)
  - route-panel AC-015(다른 경로의 예상 수령량) → `exact-out`은 AC-015(다른 경로의 예상 보낼 양)
  - F2 DoD-33(받는 칸 입력 불가) → AC-001로 대체
  - F7 비목표의 `exactOutput`·`refundETH` → AC-022로 대체
- **AC-030:** 배포 후 실제 0x API로 보내는 토큰이 ETH인 받는 금액 지정 스왑을 0x 경로로 한 번 실행해, 받는 토큰이 지정 금액만큼 늘고, 계정 ETH 감소량에서 가스비를 뺀 실제 지불량이 `maxSellAmount` 이하이며, `transaction.value`가 실제 지불량보다 크면 그 차액이 같은 트랜잭션에서 계정에 ETH로 돌아왔음을 수동으로 확인하고 결과를 기록한다. 같은 방식으로 ERC-20 보내기의 0x 받는 금액 지정 스왑도 한 번 확인한다.

## 4. 인터페이스 계약

근거: 이번 Interview 결산(결정 1~6, 사용자 확정 2026-12-09)과 Spec 리뷰 중 추가 사용자 결정(결정 7, 2026-12-09: ETH 보내기 받는 금액 지정에서 0x 경로 허용, 잔액 판정은 최대 지불량과 `transaction.value` 중 큰 값, 남은 ETH 반환은 배포 후 수동 확인)과 Plan 단계 추가 사용자 결정(결정 8, 2026-12-09: 견적으로 채운 칸은 포커스 시 값 전체 선택)과 최종 검토 단계 추가 사용자 결정(결정 9, 2026-12-11: 견적으로 채운 칸은 포커스 중 천 단위 쉼표를 뺀 값으로 표시), `docs/specs/zerox-quote.md` §4.1·§4.3·§4.4·§5(F13 프록시·견적 상태·DOM·실패 규칙), `docs/specs/token-amount-input.md` §3(F2 입력·주 버튼), `docs/specs/route-panel.md` §4.2(경로 패널 DOM), 0x 문서 Exact Out(https://docs.0x.org/evm/0x-swap-api/additional-topics/exact-buy)과 AllowanceHolder getQuote 참조(https://docs.0x.org/api-reference/evm-ap-is/swap/allowanceholder-getquote), Uniswap V3 QuoterV2 `quoteExactOutputSingle`·SwapRouter02 `exactOutputSingle`·`refundETH`(배포된 컨트랙트 ABI)

### 4.1 0x 프록시 라우트 (F13 §4.1 개정)

- 진입 조건: `GET /api/0x/[chainId]/price`, `GET /api/0x/[chainId]/quote`
- 입력: 허용 쿼리 `sellToken`, `buyToken`, `sellAmount`, `buyAmount`, `slippagePpm`, `taker`. `sellAmount`와 `buyAmount`는 정확히 하나만 있다. `quote`는 `taker`가 필수다.
- 성공 결과: 상류 `https://api.0x.org/swap/allowance-holder/price`·`/quote`에 허용 쿼리와 `chainId`를 붙여 보내고 상태 200과 0x 응답 JSON을 그대로 돌려준다.
- 실패 결과: 400 쿼리 오류(F13 조건에 더해 `sellAmount`·`buyAmount`가 둘 다 없거나 둘 다 있음, `buyAmount`가 양의 정수 문자열이 아님), 그 밖의 오류 코드(404·403·503·502·504)와 판정 순서는 F13과 같다.
- 적용 정책: Origin 검사, 키 헤더, 5초 시간 초과는 F13과 같다.

### 4.2 0x 받는 금액 지정 응답

- 진입 조건: AC-009의 `buyAmount` 요청에 대한 200 응답
- 입력(앱이 읽는 필드): `liquidityAvailable`, `buyToken`, `sellToken`, `buyAmount`, `sellAmount`(예상 보낼 양), `maxSellAmount`(최대 지불량), `allowanceTarget`, `route.fills`, `route.tokens`, `blockNumber`, `/quote`이면 `transaction`
- 성공 결과: 0x 견적으로 경로 선택(AC-010·011), 표시(AC-003·013·015), 실행(AC-024)에 쓴다.
- 실패 결과: F13 EC-5·6·7·26의 검증을 적용하되, 금액 일치 검사는 응답 `buyAmount` = 요청 `buyAmount`로 한다. `sellAmount` 또는 `maxSellAmount`가 양의 정수 문자열이 아니거나 `maxSellAmount` < `sellAmount`이면 응답 검증 실패(0x 사용 불가)다(EC-05).
- 적용 정책: `allowanceTarget`·`transaction.to` 허용 목록 검사는 F13 EC-7과 같다.

### 4.3 견적 상태

- 견적 요청에 지정 방향(`exact-in` | `exact-out`)과 지정 금액이 들어간다. `exact-out` 견적 결과는 선택 경로의 예상 보낼 양과 최대 지불량을 드러낸다. V3 결과는 수수료 티어와 `amountIn`, 0x 결과는 F13 §4.3의 필드와 `sellAmount`·`maxSellAmount`를 둔다.
- 견적 상태 값(`idle` | `loading` | `success` | `no-route` | `error` | `wrap`)은 F3·F13과 같다.

### 4.4 DOM

- `token-field[data-specified]`: `true` | `false`(AC-002)
- `token-field[data-side="in"] [data-testid="amount-input"]`: `exact-out`이고 예상 보낼 양이 있으면 `data-amount-in-raw`(AC-003, AC-026)
- `token-field[data-side="out"] [data-testid="amount-input"]`: 입력 가능(AC-001). `data-amount-out-raw`는 `exact-in`에서 지금과 같고, `exact-out`에서는 지정 받는 금액이다
- `quote-amount-in-maximum[data-amount-in-maximum-raw]`, `quote-amount-in-maximum-usd`: `exact-out`일 때만(AC-013)
- `quote-amount-out-minimum`: `exact-in`일 때만
- `quote-route[data-advantage-raw]`: `exact-out`에서는 AC-015의 보내는 양 차이
- `route-panel[data-trade-type]`: `exact-in` | `exact-out`(AC-015). `route-panel-amount[data-amount-raw]`는 `exact-out`에서 다른 경로의 예상 보낼 양
- 적용 정책(호환성): 그 밖의 testid와 data 속성은 F2·F3·F13·route-panel 계약과 같다.

## 5. 엣지 케이스와 실패 시나리오

### EC-01 지정 금액을 채울 유동성이 없음

V3 모든 티어가 지정 받는 금액을 채우지 못하고(revert 또는 유동성 부족) 0x가 `liquidityAvailable: false`이면 견적은 `no-route`이고 보내는 칸은 빈 값이다. 한쪽만 실패하면 F13 EC-8~12의 실패 조합 규칙을 그대로 따른다.

- 연결 AC: AC-003, AC-008, AC-012

### EC-02 입력 변경 중 이전 응답

`exact-out`에서 지정 받는 금액, 지정 방향, 토큰, 연결 계정이 바뀌면 즉시 `loading`이 되고 바뀌기 전 입력의 V3·0x 응답은 표시와 상태에 반영하지 않는다(F13 EC-3과 같다). 지정 방향이 바뀌면 이전 방향의 견적으로 채운 칸 값은 남기지 않는다.

- 연결 AC: AC-002, AC-003

### EC-03 슬리피지 변경

`exact-out`에서 슬리피지만 바뀌면 F13 EC-17·23·24·25를 따른다. 선택 경로가 V3이면 견적 상태는 `success`를 유지하고 최대 지불량을 즉시 다시 계산하며, 잔액·승인 판정(AC-019·020)도 새 최대 지불량으로 다시 한다. 선택 경로가 0x이면 즉시 `loading`이고 이전 `maxSellAmount`를 쓰지 않는다.

- 연결 AC: AC-013, AC-019, AC-020

### EC-04 잔액이 예상 보낼 양과 최대 지불량 사이

보내는 토큰 잔액이 예상 보낼 양 이상이고 최대 지불량보다 작으면 `insufficient-balance`로 막는다. 견적 정보는 그대로 표시한다.

- 연결 AC: AC-019

### EC-05 0x 받는 금액 지정 응답 검증 실패

0x 응답의 `buyAmount`가 요청과 다르거나, `sellAmount`·`maxSellAmount`가 양의 정수 문자열이 아니거나, `maxSellAmount` < `sellAmount`이면 0x 사용 불가로 보고 F13 EC-5 이후 규칙(V3 결과로 선택 또는 `no-route`·`error`)을 따른다. 승인과 전송은 하지 않는다.

- 연결 AC: AC-009, AC-010

### EC-06 실행 시 가격이 불리하게 움직임

V3 `exactOutputSingle`에서 실제 필요한 보낼 양이 `amountInMaximum`을 넘으면 트랜잭션이 revert된다. 이때 F6 실패 상태를 표시하고 입력과 지정 방향은 유지한다.

- 연결 AC: AC-021, AC-025

### EC-07 서명 대기·pending 중 갱신 견적

`exact-out`에서도 서명 대기·pending 중 도착한 갱신 견적은 진행 중인 전송의 경로, 최대 지불량, `transaction`을 바꾸지 않는다(F13 EC-4와 같다).

- 연결 AC: AC-021, AC-024, AC-025

### EC-08 ETH 보내기에서 0x 선택

보내는 토큰이 ETH이고 `exact-out`에서 0x가 선택되면 `/quote` 응답의 `transaction`(to·data·value)을 그대로 보내고 앱은 `refundETH`를 붙이지 않는다. 남은 보낼 토큰은 0x 트랜잭션이 같은 트랜잭션 안에서 taker에게 돌려준다(0x Exact Out 문서). 잔액 부족은 AC-019대로 최대 지불량과 `transaction.value` 중 큰 값으로 판정한다. 네이티브 ETH 잔여분이 실제로 계정에 돌아오는지는 실제 0x API를 호출하지 않는 자동 테스트 정책 때문에 배포 후 실제 거래로 수동 확인한다.

- 연결 AC: AC-019, AC-024, AC-030

### EC-09 견적 전 주 버튼

`exact-out`에서 지정 받는 금액이 있고 견적이 `loading`·`no-route`·`error`이면 잔액 부족을 판정하지 않고, 주 버튼은 기존 F3·F13의 견적 상태별 규칙을 따른다. 견적이 `success`가 되면 AC-019로 다시 판정한다.

- 연결 AC: AC-019

## 미결정 사항

없음
