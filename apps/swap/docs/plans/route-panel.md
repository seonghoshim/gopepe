# 구현 계획: route-panel (경로 패널)

- 상태: 승인
- Spec: docs/specs/route-panel.md
- 기준 코드: b4c7c81 (branch feat/route-panel). 미커밋 변경은 `docs/specs/route-panel.md` 신규(EC-09·AC-021 반영본, 확정 2026-12-08)와 Phase 1~4 구현·테스트
- 최종 갱신: 2026-12-08

## 1. 현재 코드와 변경 대상

### 현재 구조

- 화면 배치: `app/page.tsx`의 `main`에 `SwapCard` 하나뿐이다. `SwapCard`는 서버 컴포넌트 `section[aria-labelledby="swap-card-title"]`(`w-full max-w-[560px]`)이고 testid가 없다. 통합 테스트 하네스(`__tests__/support/wagmi-harness.tsx`)는 `app/page`의 `Home`을 렌더링하므로 `page.tsx`에 둔 컴포넌트도 통합 테스트에 나온다.
- 견적 상태: `providers/swap-quote-provider.tsx`가 V3 읽기와 0x 읽기를 합쳐 `useSwapQuote()`(선택 경로 견적), `useSwapRoute()`(`source`·`zeroEx`·`advantageRaw`·`viaTokens`), `useRouteAllowances()`를 낸다. 선택하지 않은 경로의 견적과 V3 `no-route`/`error` 사유는 provider 지역 변수(`v3Outcome`, `zeroExOutcome`, `zeroExQuote`)에만 있다. 상태 분기는 복원 중(V3만, `zeroEx: null`, EC-05), 슬리피지만 바뀐 V3 유지(EC-02), 결합(`combineRouteOutcomes`)이다. 같은 입력 재읽기 중에는 react-query 키가 같아 이전 data가 남고, V3 갱신 실패도 이전 결과를 유지한다(F3 EC-9).
- 0x 파서: `lib/zerox-quote.ts`는 `blockNumber`를 읽지 않고, `parseFills`는 `proportionBps`가 문자열인지만 검사한다.
- 경로 줄: `components/quote-route.tsx`는 `button[data-testid="quote-route"]`이고 `aria-expanded`, 펼친 `quote-route-details`·`quote-route-fill`, private `formatProportionBps`(float)·`shortenAddress`를 둔다.
- 표시 보조: `formatTokenAmount`, `formatSlippageBps`, `formatFeeTier`, `CONTRACTS_BY_CHAIN[chainId].weth`, `NATIVE_ETH_ADDRESS`.
- 테스트 영향: `QuoteSkeleton`의 `quote-skeleton`을 화면 전체에서 세는 판정(`slippage-quote.test.tsx:652`, `quote-display.test.tsx:328,360`), 화면 전체 `role="alert"` 0건 판정(`balances.test.tsx:644-659`). 경로 펼치기를 판정하는 테스트는 `__tests__/swap/zerox-route-display.test.tsx` 하나뿐이다. `__tests__/swap/route-panel-display.test.tsx`의 "[AC-001][EC-01] 견적이 success나 loading이 아니거나 토큰이 정해지지 않으면 패널을 그리지 않는다" case가 no-route 표본(직접 풀 없음+0x 유동성 없음)을 패널 없음으로 판정한다(AC-021로 바뀜). no-route를 거치는 기존 통합·E2E(`e2e/quote.spec.ts` EC-4 DAI→PENDLE 등)는 주 버튼만 판정하고, 문구 질의·화면 전체 `role=alert` 판정은 no-route 패널과 겹치지 않는다.
- 구현된 패널(Phase 1~4): `components/route-panel.tsx`의 `RoutePanel`은 견적 status가 `loading`·`success`가 아니면 렌더링하지 않는다. no-route에서 `useSwapRoute()`·`useRouteComparison()`은 null이고, 패널 머리에 쓰는 `tokenIn`·`tokenOut`(`useSwapForm`)과 `slippageBps`(`useSlippage`)는 상태와 무관하게 있다.
- no-route와 슬리피지: 슬리피지는 0x 쿼리 키에만 있다. 0x를 요청하는 동안 no-route에서 슬리피지를 바꾸면 견적은 loading을 거친다. 지갑 복원 중(0x 미요청)에는 no-route가 유지된다.
- E2E: `Desktop Chrome`(1280×720) 하나, 0x 스텁(기본 유동성 없음, 성공 `blockNumber: "0"`).
- F13 Spec에서 대체될 위치: DoD-15(46행), EC-13(142행), §4.4의 `aria-expanded`(101행)·`quote-route-details`(105행)·`quote-route-fill`(106행).

### 변경 대상

- 생성: `lib/route-panel.ts`(구간 묶기, 소스 합산·수, 홉, 비율·축약 주소 포맷, 영역 표시 모델), `components/route-panel.tsx`(client, §4.2 DOM 전체). AC-021 반영으로 `components/route-panel.tsx`에 no-route 분기를 추가한다(Phase 5)
- 수정: `lib/swap-quote.ts`(`ZeroExSwapQuote.blockNumber?: string`, 선택 필드로 기존 리터럴 보호, AC-018)
- 수정: `lib/zerox-quote.ts`(검증 통과 뒤 `blockNumber` 선택 파싱. 검증 조건·`parseFills` 불변, EC-04·09)
- 수정: `providers/swap-quote-provider.tsx`(네 번째 context `useRouteComparison()`. 기존 세 context 불변)
- 수정: `components/quote-route.tsx`(버튼·펼치기·`aria-expanded`·`ZeroExFills` 제거, 요약만, AC-003·004)
- 수정: `app/page.tsx`(반응형 그리드, AC-002)
- 수정: `__tests__/support/zerox-stub.ts`(`blockNumber?: string | null` 옵션 추가만)
- 수정: `__tests__/swap/zerox-route-display.test.tsx`(머리 주석, `[DoD-15]`, `[EC-13]` case만, AC-017)
- 수정: `docs/specs/zerox-quote.md`(DoD-15, EC-13, §4.4 세 항목 대체 표기, 최종 갱신일)
- 생성(테스트): `__tests__/lib/route-panel.test.ts`, `__tests__/swap/route-panel-display.test.tsx`, `__tests__/swap/route-panel-compare.test.tsx`, `e2e/route-panel.spec.ts`. AC-021 반영으로 `route-panel-display.test.tsx`(no-route 표본 이동, 표시·전환 case 추가)와 `route-panel-compare.test.tsx`(복원 중 no-route 슬리피지 case 1건 추가)를 고친다(Phase 5)
- 이동·삭제: `shortenAddress`는 `lib/route-panel.ts`로 이동, `formatProportionBps`는 정수 연산 버전으로 새로 만듦, testid `quote-route-details`·`quote-route-fill` 삭제
- 변경하지 않음: `swap-card.tsx`, `quote-details.tsx`, `lib/swap-route.ts`, `hooks/*`, `lib/read-zerox-quote.ts`, E2E 스텁 서버, `playwright.config.ts`, `config/*`. `providers/swap-quote-provider.tsx`와 `app/page.tsx`는 AC-021로 바뀌지 않는다(필요한 값이 이미 있고, 두 열 선택자가 패널 루트 testid만 본다). `e2e/route-panel.spec.ts`도 AC-021로 바뀌지 않는다
- 저장소 밖 후속: `overview.md` §5 9번 갱신은 기능 완료 뒤 별도

### 재사용 대상

- provider의 `v3Outcome`·`zeroExOutcome`·`zeroExQuote`와 상태 분기, `V3RouteOutcome`·`ZeroExRouteOutcome` 타입(0x 실패 status = `data-reason`)
- `formatTokenAmount`(수령량, 블록 번호 decimals 0), `formatSlippageBps`, `formatFeeTier`, `CONTRACTS_BY_CHAIN`, `NATIVE_ETH_ADDRESS`, `useSwapForm()`, `useSlippage()`
- 테스트: `wagmi-harness`, `rpc-balance-stub`, `zerox-stub`(`hold`, `zeroxReply.*`), 기존 패턴 `zerox-route-display`, `zerox-quote-read`(EC-28 복원, 슬리피지, 갱신), `quote-refresh`
- E2E: `openApp`, `selectToken`, `amountInput`, `warmUpSwapQuote`, `resetZeroExStub`

## 2. 구현 방법

### 연결 구조와 처리 흐름

- 모듈 연결: `SwapQuoteProvider`가 `RouteComparison`을 계산해 `useRouteComparison()`으로 낸다. `RoutePanel`은 `useSwapForm`, `useSwapQuote`, `useSwapRoute`, `useRouteComparison`, `useSlippage`를 읽고 계산은 `lib/route-panel.ts` 표시 모델에 맡긴다.
- 새 상태 구조(별도 context로 두어 `SwapRouteInfo` 소비자와 테스트를 보존):

  ```ts
  // 견적 상태가 success일 때만 null이 아니다.
  export type RouteComparison = {
    v3: V3RouteOutcome; // V3 선택이면 항상 success, 0x 선택이면 no-route·error 가능(AC-016)
    // null: 복원 중(EC-05) / loading: V3 유지 중 새 슬리피지 0x 대기(EC-02, AC-019) / 그 밖: 결합에 쓴 0x 결과
    zeroEx: ZeroExRouteOutcome | { status: "loading" } | null;
  } | null;
  ```

  복원 중 success → `{v3, zeroEx: null}`, EC-24 유지 → `{v3, zeroEx: {status: "loading"}}`, 결합 → `{v3, zeroEx: zeroExOutcome}`, 그 밖 → `null`. 분기 종류·결과 status·quote 참조를 의존값으로 `useMemo`.
- 상태 구분: AC-001·EC-01·AC-021은 토큰 하나라도 없으면 렌더링 안 함, `loading`이면 패널 전체 스켈레톤, `success`이면 `ready`, `no-route`이면 no-route 패널, `idle`·`error`·`wrap`이면 렌더링 안 함. no-route 분기는 quote·route·comparison을 읽지 않으므로 ready 분기 앞에 두고, 값이 빠진 success를 스켈레톤으로 돌리는 기존 처리에는 섞지 않는다. AC-019·EC-02는 `success`이고 `comparison.zeroEx.status === "loading"`이면 alternative만 `loading`(새 쿼리 키라 이전 0x 그림 없음). AC-020은 같은 키 재읽기 중 data와 `comparison`이 유지되고 새 결과가 오면 다시 고른 결과로 교체, V3 실패는 이전 유지, 0x 실패는 AC-016 안내. EC-05는 `comparison.zeroEx === null`이면 alternative 없음.
- 영역 결정: `ready`에서만 정한다(no-route 패널에는 경로 영역이 없다, AC-021). selected는 `route.source`와 `useSwapQuote().quote`. alternative V3는 `success`면 그림·수령량, `no-route`·`error`면 `data-reason`. alternative 0x는 `ok`면 그림·수령량, `loading`이면 영역 스켈레톤, 실패 3종이면 `data-reason`, `null`이면 없음.
- 순수 함수(`lib/route-panel.ts`):
  - `groupZeroExFills(fills)`: (from, to) 소문자로 묶고, 구간·소스는 처음 나온 순서. `proportionBps`는 `/^\d+$/`면 BigInt, 아니면 `0n`으로 합산(EC-09). 0 처리된 fill도 구간·소스 목록에서 빼지 않는다.
  - `countZeroExSources(fills)`: 서로 다른 source 수(EC-09 fill 포함).
  - `countRouteHops({segments, from, to, weth})`: DFS로 토큰 중복 없는 최장 경로 간선 수, 경로 없으면 `null`(EC-03). 양 끝이 ETH면 ETH와 WETH를 같은 노드로(AC-012). 자기 간선 무시, 순환에도 종료.
  - `formatProportionBps(bps: bigint)`: 정수 연산(5000→`50%`, 1250→`12.5%`, 3333→`33.33%`, 0→`0%`).
  - `shortenAddress`.
  - `buildZeroExRouteView`, `buildV3RouteView`: 0x 심볼은 `route.tokens`, 없으면 축약 주소(AC-011, EC-08). V3는 `Uniswap V3 (0.05%)`, `fee`, 10000bps, 1홉, 소스 1, 블록 없음(AC-010).
  - 블록 표시는 `formatTokenAmount(BigInt(blockNumber), 0)`.
- `blockNumber` 파싱: F13 검증 통과로 quote를 만든 직후, 문자열이고 `UINT_PATTERN`이면 정규화해 넣고 아니면 생략한다. status는 불변(EC-04).
- 데이터 흐름: 0x 응답 → 파서 → 0x 읽기 훅 → provider(가격 영향) → `zeroExOutcome` → `RouteComparison`/`useSwapQuote` → `RoutePanel` → 표시 모델 → DOM.
- no-route 패널(AC-021, AC-006): `PanelFrame` `state="no-route"`(`aria-busy` 없음) 안에 ready와 같은 패널 머리(`route-panel-pair`, `route-panel-slippage`)와 "경로 없음" 안내 `p` 한 줄만 둔다. 안내 줄에는 testid를 두지 않는다(§4.2 목록에 없음). `route-panel-unavailable`은 다른 경로 영역의 사유 전용이라 쓰지 않는다. 슬리피지는 매 렌더에 `useSlippage()`를 읽으므로 no-route가 남는 동안(복원 중) 즉시 바뀌고, 0x를 다시 요청하면 provider가 loading으로 바꿔 EC-01 스켈레톤을 거친다.
- 상태 관리: 새 상태 없음. 모두 기존 쿼리 결과에서 파생한다. AC-021도 provider 변경 없이 `useSwapQuote().status`와 form·slippage 값으로 그린다.
- 오류와 비동기: 새 요청·재시도·타이머 없음(AC-014). 블록·홉·비율 형식 오류는 표시 생략 또는 0(EC-03·04·09).

### 적용 패턴과 기술 선택

- 기존 패턴: context는 `undefined` 기본값 + throw. 컴포넌트는 `"use client"`, named export, kebab-case, 숫자·주소 `font-mono tabular-nums`, 의미 토큰 색만. 스켈레톤은 `QuoteSkeleton`과 같은 모양이되 `quote-skeleton` testid를 쓰지 않는다(AC-018). 안내 줄(AC-016 사유, AC-021 경로 없음)은 `text-muted-foreground`, `role="alert"`·`aria-live` 없음, 경고색 없음. AC-021 "패널 머리보다 흐린 글자"는 `text-muted-foreground`로 충족한다(사용자 결정 2026-12-08: 흐린 색만, 추가 opacity 없음).
- 패널 머리(pair·slippage)는 ready와 no-route가 같은 마크업을 쓰도록 `route-panel.tsx` 안의 지역 컴포넌트로 뽑는다(새 export 없음). alternative는 `opacity-60`. 막대는 트랙 `bg-secondary`·채움 `bg-primary`(너비 bps/100%, 상한 100%), `aria-hidden`. 루트는 `aside[aria-labelledby]`, 제목 `h2 경로`.
- 기술 선택:
  - breakpoint는 Tailwind 기본 `lg`(1024px). 1280은 가로, 390은 세로. `xl`은 AC 경계(1280)와 같아 쓰지 않는다.
  - `app/page.tsx` 래퍼: `grid w-full max-w-[560px] gap-6 lg:w-auto lg:max-w-none lg:grid-cols-[560px_minmax(0,400px)] lg:items-start`, 자식 `SwapCard`, `RoutePanel` 순.
  - 넓은 화면에서 패널이 없으면 스왑 카드를 화면 중앙에 두고, 패널(스켈레톤 포함)이 생기면 카드와 패널 두 열로 배치한다(사용자 결정 변경, 2026-12-08. 이전 결정 "오른쪽 열 자리 고정"을 대체). no-route 패널도 패널이므로 두 열이다. `app/page.tsx`의 `has-[>[data-testid=route-panel]]` 선택자가 그대로 처리한다.
  - 패널 스켈레톤에는 하위 testid를 두지 않는다(EC-01).
- 의존성: 추가 패키지·설정 없음.

## 3. 검증 방법

- 구현 단계 검증(상세 case는 Test Design에서 정한다)
  - 단위 `__tests__/lib/route-panel.test.ts`: 홉(AC-012·EC-03: Spec 예시 2, 직접 1, 경로 없음 null, 대소문자, ETH↔WETH 동일 노드, 비 ETH는 별개, 순환), 구간 순서(AC-008), 합산·순서(AC-009), EC-09(`"12.5"`·`"-1"`·`""`·`"abc"`·`"0x10"`은 0 합산, 구간·소스·홉 불변), 소스 수(AC-013), 축약 주소·소문자(AC-011·EC-08), 파서 `blockNumber`(AC-014·EC-04: 정상, `"0"`, 무효 표본에서 status 불변, EC-09 표본의 파서 status ok).
  - 통합 1 `__tests__/swap/route-panel-display.test.tsx`: AC-001·EC-01 상태별 표시와 숨김(idle·error·wrap, 토큰 미선택, 체인 변경 포함. no-route는 AC-021 case로 옮긴다), AC-021(no-route 패널 구성, 경로 영역 없음, 패널 안 `role=alert` 0건, 주 버튼 no-route 불변, 한쪽 토큰이 빠지면 미표시), EC-01(no-route에서 금액 변경 → loading → 다시 no-route), AC-006 no-route(0x 응답을 붙잡아 슬리피지 변경 → loading → no-route에서 새 `data-bps`), AC-003, AC-005·006(V3 즉시, 0x는 loading 경유), AC-007 순서, AC-008~011 0x·V3 표본, AC-012·EC-03, AC-013, AC-014·EC-04(`eth_blockNumber`·`eth_getBlockByNumber` 요청 없음), EC-09(속성, 선택 불변).
  - 통합 2 `__tests__/swap/route-panel-compare.test.tsx`: AC-015 양방향, EC-06(F13 EC-21 표본), AC-016·EC-07 5행 `data-reason`과 문구 및 주 버튼·severity 불변, AC-019·EC-02(슬리피지 변경 뒤 0x `hold`), AC-020(주기·focus `hold`, V3 실패, 0x 실패, 0x 선택 중 F9 USD 단가 재조회 `hold` 중 `ready` 유지), AC-007·EC-05(복원 중 alternative 없음 → 복원 뒤 생김), AC-006·AC-021 복원 중 no-route(0x 미요청으로 no-route가 유지되는 동안 슬리피지를 바꾸면 그 자리에서 `data-bps`가 바뀌고 `data-state`는 `no-route` 유지).
  - 회귀 대체(AC-017) `zerox-route-display.test.tsx`: `[DoD-15]`는 클릭·`aria-expanded`를 지우고 `route-panel-segment`·`route-panel-source`로 판정. `[EC-13]`은 `route-panel-unavailable[data-reason]`로 판정하고 `data-zerox`·severity·primary 판정은 유지. it 이름의 의도와 `@spec`은 유지하고 route-panel AC를 덧붙인다. 다른 case는 그대로.
  - E2E(AC-002) `e2e/route-panel.spec.ts` 1건: 미연결로 ETH→USDC 금액 입력, 0x 스텁 기본값(V3 선택)으로 `ready`를 기다린다. 1280×800에서 패널 왼쪽 ≥ 카드 오른쪽이고 세로 범위가 겹치는지, 390×844로 바꿔 패널 위 ≥ 카드 아래인지 본다. 카드는 `getByRole("region", {name: "스왑"})`.
  - 프로젝트 규칙과의 관계: 앱 CLAUDE.md는 레이아웃·문구만 확인하는 테스트를 금지한다. Interview 결정 12(사용자 결정)로 E2E 배치 1건과 문구 판정을 둔다. 근거는 jsdom이 레이아웃을 계산하지 않고, 배치가 핵심 AC이며, 문구는 Spec이 정한 표시 형식이라는 점이다. 제한: E2E는 좌표 부등식만, 문구는 data 속성 판정과 함께만 본다. 색·너비(AC-009 채움, AC-015 흐림, AC-016·AC-021 경고색 없음, AC-021 안내 줄 흐린 글자)는 자동 테스트로 판정하지 않고 spec-check 코드 대조로 넘긴다. AC-021 "경로 없음" 문구는 `data-state="no-route"` 판정과 함께만 본다.
- AC 연결표

  | AC/EC | 검증 |
  |---|---|
  | AC-001, EC-01 | 통합 1(no-route 표시와 no-route→loading 전환 포함) |
  | AC-002 | E2E |
  | AC-003 | 통합 1, AC-017 대체 case |
  | AC-004 | 기존 `zerox-route-display`(DoD-10~14, EC-21), `zerox-quote-read`(EC-25·28) 무수정 통과 |
  | AC-005 | 통합 1 |
  | AC-006 | 통합 1(V3 즉시, 0x loading 경유, no-route loading 경유), 통합 2(복원 중 no-route 즉시) |
  | AC-007 | 통합 1, 통합 2(EC-05) |
  | AC-008, AC-009 | 단위, 통합 1. 채움 너비는 spec-check |
  | AC-010 | 통합 1 |
  | AC-011, EC-08 | 단위, 통합 1 |
  | AC-012, EC-03 | 단위, 통합 1 |
  | AC-013 | 단위, 통합 1 |
  | AC-014, EC-04 | 단위(파서), 통합 1 |
  | AC-015, EC-06 | 통합 2. 흐림은 spec-check |
  | AC-016, EC-07 | 통합 2, EC-13 대체 case. 경고색은 spec-check |
  | AC-017 | 대체 case, F13 Spec 다섯 곳 표기, diff 범위 |
  | AC-018 | 전체 회귀, `git diff b4c7c81 -- __tests__ e2e` 범위 |
  | AC-019, EC-02 | 통합 2 |
  | AC-020 | 통합 2(USD 단가 재조회 포함) |
  | EC-05 | 통합 2 |
  | EC-09 | 단위, 통합 1 |
  | AC-021 | 통합 1, 통합 2(복원 중 no-route). 흐린 글자·경고색은 spec-check |

- 후속 Test 검증: 해당 없음. 자동 검증은 Phase 3과 Phase 5에서 작성하고, 색·너비는 spec-check가 맡는다.
- 회귀 확인(AC-018): `bun run test` 전체, `test:fork`, `test:e2e`를 대체 case 외 수정 없이 통과한다. 특히 `quote-skeleton` 개수 판정 3곳, `balances`의 alert 0건, `zerox-quote-read`, `e2e/quote.spec.ts`·`zerox-quote.spec.ts`의 `quote-route[data-fee]`, build의 `__tests__` 타입 검사. AC-021 뒤에는 no-route를 거치는 기존 통합 테스트(primary-button, quote-button, slippage-*, balances의 alert 0건, quote-display 등)와 `e2e/quote.spec.ts` EC-4·`zerox-quote.spec.ts`가 수정 없이 통과해야 한다.
- 외부 의존성 경계: 단위는 대체 없음. 통합은 실제 wagmi·Provider·화면에 mock 커넥터와 fetch URL 스텁, `vi.mock` 금지. E2E는 mock 커넥터, anvil 포크, 0x 상류 스텁(변경 없음). 실제 0x 응답 형태는 증명하지 못하며 Spec §4 근거를 따른다.
- 실행 방법(작업 디렉터리 `apps/swap`): `bun run format:check`, `lint`, `typecheck`, `test`, `build`. `bun run test:fork`, `test:e2e`는 `ETH_MAINNET_RPC_URL`, `anvil`(`~/.foundry/bin`), Playwright chromium, 빈 포트(8546·8547·3100, 0x 스텁 포트)가 필요하다. `bun run check:build`는 `test:e2e`가 끝난 뒤 단독으로 실행한다.

## 4. 구현 순서 (Tasks)

### Phase 1. 기반: 파서, 순수 함수, 상태 노출, 테스트 지원, 문서

- **0x blockNumber 파싱과 패널 순수 함수**
  - 범위: `lib/swap-quote.ts`(`blockNumber?`), `lib/zerox-quote.ts`(검증 뒤 파싱, 검증·`parseFills` 불변), `lib/route-panel.ts` 신규(EC-09 0 합산 포함)
  - 인계 결과: export 시그니처가 2절과 같다. typecheck에 새 오류가 없고, `bun run test __tests__/lib` 기존 테스트가 모두 통과하며, 자기 파일 lint·format 오류가 0건이다.
  - 경계: `lib/`는 이 Task만 쓴다.
- **경로 비교 상태 노출**
  - 범위: `providers/swap-quote-provider.tsx`에 `RouteComparison`과 `useRouteComparison()`을 추가한다. 기존 context, 분기, `lastSelection`은 바꾸지 않는다.
  - 인계 결과: success일 때만 null이 아니다. typecheck와 `zerox-quote-read`·`slippage-quote`·`quote-refresh` 테스트가 통과한다.
  - 경계: provider 파일은 이 Task만 쓴다.
- **테스트 지원: 0x 스텁 blockNumber 옵션**
  - 범위: `__tests__/support/zerox-stub.ts`에 `blockNumber?: string | null`을 추가만 한다. EC-09 표본은 기존 `fills` 옵션으로 만든다.
  - 인계 결과: `zerox-route-display`·`zerox-quote-read`가 통과하고 자기 파일 tsc·oxlint 오류가 0건이다.
  - 경계: `__tests__/support/`는 이 Task만 쓴다.
- **F13 Spec 대체 표기**
  - 범위: `docs/specs/zerox-quote.md`의 DoD-15, EC-13, §4.4 세 항목(101·105·106행)에 route-panel 대체 표기를 붙이고 최종 갱신일을 바꾼다. 상태와 다른 항목은 그대로.
  - 인계 결과: 다섯 곳이 AC-017과 §4.2 제거·유지 목록과 맞고 `format:check`가 통과한다.
  - 경계: 이 문서는 이 Task만 쓴다.

### Phase 2. 화면과 단위 테스트

- **경로 패널 화면과 경로 줄 요약화**
  - 범위: `components/route-panel.tsx` 신규, `components/quote-route.tsx` 요약화, `app/page.tsx` 그리드(`lg`, 패널이 없으면 카드 중앙)
  - 인계 결과: typecheck·lint·build가 통과하고, `bun run test`의 실패는 `zerox-route-display`의 `[DoD-15]`·`[EC-13]`뿐이다. `bun run dev`로 1280·390 폭 배치를 눈으로 확인한다.
  - 선행: Phase 1 "0x blockNumber 파싱과 패널 순수 함수", "경로 비교 상태 노출"
  - 경계: 위 세 파일만 쓴다.
- **단위 테스트: 홉, 구간, 소스 수, 비율 0 합산, blockNumber**
  - 범위: `__tests__/lib/route-panel.test.ts` 신규. 기존 `zerox-quote.test.ts`는 고치지 않는다.
  - 인계 결과: 파일이 통과하고 `@spec`이 AC-008·009·011~014, EC-03·04·08·09에 연결된다.
  - 선행: Phase 1 "0x blockNumber 파싱과 패널 순수 함수"
  - 경계: 이 파일만 쓴다. 화면 Task와 병렬로 진행한다.

### Phase 3. 통합, 회귀 대체, E2E 테스트

- **통합 테스트: 패널 상태와 선택 경로 그림**
  - 범위: `__tests__/swap/route-panel-display.test.tsx` 신규(EC-09 포함)
  - 인계 결과: 단독 통과, AC-001·003·005~014, EC-01·03·04·08·09 연결
  - 선행: Phase 2 화면 Task, Phase 1 스텁 옵션
  - 경계: 이 파일만 쓴다. 지원 파일 변경이 필요하면 보고한다.
- **통합 테스트: 다른 경로 비교**
  - 범위: `__tests__/swap/route-panel-compare.test.tsx` 신규(USD 단가 재조회 case 포함)
  - 인계 결과: 단독 통과, AC-007(EC-05)·015·016·019·020, EC-02·05·06·07 연결
  - 선행: Phase 2 화면 Task, Phase 1 스텁 옵션
  - 경계: 이 파일만 쓴다.
- **F13 경로 상세 판정 대체**
  - 범위: `zerox-route-display.test.tsx`의 머리 주석, `[DoD-15]`, `[EC-13]`만
  - 인계 결과: 단독 통과. diff가 세 범위 안에 있고 파일에 `aria-expanded`·`quote-route-details`·`quote-route-fill`·`fireEvent.click(route())`가 없다. F13 Spec 다섯 곳 표기와 맞는다.
  - 선행: Phase 2 화면 Task
  - 경계: 이 파일만 쓴다.
- **E2E: 넓은 화면과 좁은 화면 배치**
  - 범위: `e2e/route-panel.spec.ts` 신규 1건. config·support·스텁은 바꾸지 않는다.
  - 인계 결과: `bun run test:e2e e2e/route-panel.spec.ts` 통과(AC-002)
  - 선행: Phase 2 화면 Task
  - 경계: 이 파일만 쓴다.

### Phase 4. 검증

- **전체 검사** (검증 전용)
  - 범위: 공식 명령 전부와 마지막에 단독 `check:build`. AC 연결표의 모든 행에 `@spec`이 있는지 대조한다. AC-018 diff 범위를 확인한다. 코드 대조: 새 testid는 §4.2 목록뿐, `quote-skeleton`·`role="alert"` 미사용, 새 요청 없음, `quote-route`에 `aria-expanded` 없음, `parseFills` 불변, F13 다섯 곳 표기. 색·너비는 spec-check로 넘긴다.
  - 선행: Phase 1~3 모든 Task. `ETH_MAINNET_RPC_URL`, anvil, chromium, 빈 포트.

### Phase 5. 경로 없음 패널 (AC-021, 2026-12-08 Spec 변경)

- **경로 없음 패널 화면**
  - 범위: `components/route-panel.tsx`만. `PanelFrame` state 타입에 `"no-route"` 추가, `RoutePanel` 표시 조건을 "토큰 없음 → null, loading → 스켈레톤, no-route → no-route 패널, success → ready, 그 밖 → null"로 변경, 패널 머리(pair·slippage)를 지역 컴포넌트로 뽑아 ready와 no-route가 함께 사용, 안내 줄은 `text-sm text-muted-foreground`의 `p` 하나에 문구 `경로 없음`(testid·role·aria-live·경고색 없음), 함수 머리 주석에 AC-021 반영. provider, page, `lib/*`, `quote-route.tsx`, 주 버튼은 바꾸지 않는다.
  - 인계 결과: typecheck·lint·format:check·build 통과. 새 testid 없음, no-route DOM에 `route-panel-route`·`segment`·`source`·`amount`·`unavailable` 없음(§4.2). `bun run test` 실패는 `route-panel-display.test.tsx`의 "[AC-001][EC-01] ... 패널을 그리지 않는다" case(no-route 표본)뿐. `bun run dev`에서 경로가 없는 페어(예: DAI→PENDLE)로 1280 폭 두 열, 390 폭 카드 아래 배치를 눈으로 확인.
  - 선행: Phase 4 "전체 검사" 통과 상태
  - 경계: 이 파일만 쓴다.
- **통합 테스트: 경로 없음 패널 표시와 전환**
  - 범위: `__tests__/swap/route-panel-display.test.tsx`만. 기존 "[AC-001][EC-01] ... 패널을 그리지 않는다" case에서 no-route 표본을 빼고 이름과 `@given`을 고친다. AC-021 패널 구성 case, EC-01 no-route → loading → no-route 전환 case, AC-006 no-route 슬리피지 변경(0x `hold` 동안 loading, 놓은 뒤 no-route·`data-bps=100`) case를 추가한다. 지원 파일은 바꾸지 않는다.
  - 인계 결과: 파일 단독 통과, 새 case의 `@spec`이 AC-001·AC-006·AC-021·EC-01에 연결. 다른 case는 diff 없음.
  - 선행: Phase 5 "경로 없음 패널 화면"
  - 경계: 이 파일만 쓴다. 스텁이 부족하면 보고한다.
- **통합 테스트: 복원 중 경로 없음 슬리피지 즉시 갱신**
  - 범위: `__tests__/swap/route-panel-compare.test.tsx`에 case 하나 추가(기존 `renderRestoringApp`과 `NO_ROUTE_V3_RULE` 재사용). 복원 중 V3 no-route이면 `route-panel[data-state=no-route]`, 슬리피지 프리셋을 바꾼 즉시 `data-bps=100`이고 `data-state`는 `no-route` 유지, 0x 요청 0건. 기존 case는 바꾸지 않는다.
  - 인계 결과: 파일 단독 통과, `@spec`이 AC-006·AC-021에 연결.
  - 선행: Phase 5 "경로 없음 패널 화면"
  - 경계: 이 파일만 쓴다. 위 display Task와 병렬.
- **영향 범위 재검증** (검증 전용)
  - 범위: `format:check`, `lint`, `typecheck`, `test`, `build`, `test:fork`, `test:e2e`, 마지막에 단독 `check:build`. E2E는 고치지 않고 `e2e/quote.spec.ts` EC-4, `zerox-quote.spec.ts`, `route-panel.spec.ts` 통과를 확인한다. 코드 대조: no-route 분기에 새 testid·`role="alert"`·`aria-live`·`quote-skeleton` 없음, 경고색 없음·안내 줄 `text-muted-foreground`, provider·`app/page.tsx` diff가 이 Phase에서 0줄. AC 연결표의 AC-001·006·021, EC-01 행마다 `@spec` 대조. AC-018: Phase 5 테스트 diff가 위 두 파일 범위 안.
  - 선행: Phase 5의 세 Task. `ETH_MAINNET_RPC_URL`, anvil, chromium, 빈 포트(8546·8547·3100, 0x 스텁).
