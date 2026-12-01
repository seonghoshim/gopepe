# 계획: zerox-quote

- 상태: 승인
- 스펙: docs/specs/zerox-quote.md
- 기준 코드: e832def (branch feat/zerox-quote)
- 최종 갱신: 2026-12-01

## 1. 구현 전략

- 순서: 사전 확인 → 백엔드(프록시)·프론트 lib·테스트 지원 병렬 → 읽기 훅 → 견적·allowance provider 결합 → 실행·수수료·화면 병렬 → 단위·라우트·통합 테스트 → 기존 테스트 회귀 확인 → §4.5 회귀 갱신 → E2E → 전체 검사. 근거: `docs/plans/batch-calls.md:10`, `docs/plans/network-fee.md:10`
- 프록시 서버: RPC 프록시 구조를 따른다. 얇은 route(`app/api/rpc/[chainId]/route.ts:1-9`)가 lib 핸들러(`lib/rpc-proxy.ts:35-87`)를 부르고 상수·환경 변수 읽기는 config에 둔다(`config/rpc.ts:28,32-47`). 새 route 두 개(GET)와 `lib/zerox-proxy.ts`, `config/zerox-proxy.ts`(상류 URL, 허용 쿼리, 5000ms, 요청 시점 정적 접근 키 읽기). 판정 순서·400 기준은 §4.1을 그대로 구현한다. Origin은 `lib/rpc-proxy.ts:95` `isSameSiteRequest`에 export만 붙여 재사용한다(DoD-25). 시간 제한은 setTimeout + AbortController 경합(`lib/rpc-proxy.ts:229-276`)을 복제해 가짜 타이머로 판정 가능하게 한다(EC-2). 쿼리는 허용 목록으로 새로 만들고 헤더 두 개를 붙인다(DoD-26·27)
- 클라이언트 config 분리: AllowanceHolder 허용 목록(T-1 확인값)·0x용 ETH 주소·프록시 경로 함수는 클라이언트 안전한 `config/zerox.ts`에, 키 읽기는 `config/zerox-proxy.ts`에만 둔다. 카나리아는 `scripts/check-build-artifacts.ts:20-37`에 추가한다(DoD-24)
- 견적 타입: `SwapQuote`(`lib/swap-quote.ts:26-31`)를 source 판별 union으로 넓힌다(§4.3). 0x 쪽 가격 영향은 null을 허용한다. 동결 F7 단위 테스트가 source 없는 리터럴을 만든다(`__tests__/lib/native-eth-button-state.test.ts:114,731`). 그래서 V3 source 필수·선택은 T-1 (f) tsc 결과로 정한다. `data-zerox` 값과 다른 경로 수령량은 status 집합을 바꾸지 않는 별도 context로 둔다
- 순수 함수: `lib/zerox-quote.ts`(쿼리 만들기, ppm = bps × 100, 파싱·검증 — EC-6은 토큰·금액만, EC-7은 ETH 입력이면 transaction.to만), `lib/swap-route.ts`(실패 조합 EC-8~12, 선택 DoD-2와 우대 EC-15·19·20 교차곱, 0x 가격 영향 DoD-16은 `lib/token-usd-price.ts:33` 재사용, 더 받는 양 DoD-14·EC-21), `lib/zerox-transaction.ts`(approve 금액은 `lib/swap-transaction.ts:39-48` getApproveAmount 재사용, 배치 calls는 `lib/batch-calls.ts:38-67` 형태). `lib/swap-transaction.ts`·`lib/batch-calls.ts`는 포크 테스트가 import하므로 바꾸지 않는다. 근거: `docs/plans/batch-calls.md:14`
- 0x 읽기: `hooks/use-swap-quote-read.ts:39-89` 패턴(revision 키, gcTime 0, retry false, 15초, 백그라운드 끔, focus 리스너 DoD-29). 지갑 복원 중 비활성, 복원 뒤 연결이면 quote·미연결이면 price(DoD-1·4·30). fetch 함수는 503을 no-key, 그 밖 실패를 unavailable, 유동성 없음을 no-liquidity로 나눈다(EC-2·5·10)
- 결합: `providers/swap-quote-provider.tsx:38-107`의 revision·300ms 반영 대기를 V3와 0x가 공유한다. V3 시그니처는 그대로 두어 계정·슬리피지 변경에 V3 RPC가 없다(EC-17, F4 DoD-23). 0x 시그니처에는 계정·슬리피지를 더한다. 계정 등 EC-3 입력이 바뀌면 즉시 loading. 슬리피지만 바뀌면 선택 경로가 0x일 때만 loading이고 이전 minBuyAmount를 쓰지 않으며(EC-23), V3일 때는 success를 유지하고 새 0x 응답이 오면 다시 고른다(EC-24). 그 밖의 loading 조건은 EC-1, EC-18(두 견적 모두 성공 + 연결 + ERC-20 입력일 때만), EC-22(0x 선택 + 단가 조회 중). 단가는 바깥 provider에서 읽는다(`providers/app-providers.tsx:36-48`)
- allowance 두 대상: 선택에 필요하므로 읽기를 견적 provider 안으로 옮긴다. V3 대상은 기존 조건, 0x 대상은 검증된 0x 성공일 때만 읽는다(EC-14·18). 이래야 키 없음 기본 환경에서 allowance 요청 수와 F5 checking-allowance 흐름이 그대로다. `providers/token-allowance-provider.tsx:33-69`는 선택 경로 대상의 선택자가 되고 `useTokenAllowance()` 형태는 유지한다. `hooks/use-token-allowance-read.ts:33-38` 키에 spender를 받되 기본(SwapRouter02) 키 모양은 같고, 무효화 접두어(`:44-51`)는 두 대상을 모두 덮는다
- 주 버튼·최소 수령량: `lib/primary-button-state.ts:175-200`은 가격 영향 null이면 등급 null(EC-16), 그 밖 순서는 그대로(DoD-17). `hooks/use-amount-out-minimum.ts:12-17`은 0x면 minBuyAmount(DoD-9, §4.5 F4 DoD-24는 V3만)
- 실행: `providers/swap-execution-provider.tsx` execute(`:272-393`)를 재사용하고 클릭 시점 스냅샷에서 분기한다. approve spender는 allowanceTarget(DoD-18), swap은 wagmi sendTransaction으로 to·data·value만(DoD-19), batch는 0x calls(DoD-21), 결과 규칙은 기존 kind 그대로(DoD-23, EC-4). 검증 실패 견적은 선택되지 않는다(EC-7)
- 수수료: `providers/network-fee-provider.tsx:127-176`에 0x 분기(swap은 transaction 추정 DoD-22, approve는 allowanceTarget 대상), 추정 키(`hooks/use-network-fee-reads.ts:43-51`)에 source 추가, 조립은 `lib/network-fee.ts:80-99`에 추가만
- 화면: `components/quote-details.tsx:155` 티어 행을 새 `components/quote-route.tsx`로 바꾸고 §4.4 DOM을 그대로 따른다(DoD-10~15, EC-13·16·21). `components/primary-button.tsx`는 바꾸지 않는다
- WAF: 0x 프록시는 WAF 대상(`docs/specs/deploy-readme.md:8`)이 아니다. 0x 대상 allowance eth_call이 키 변경·포커스 때 1건 늘어 F10 최악 119건(`docs/plans/network-fee.md:25`)이 120건에 닿을 수 있어 T-1 (h)에서 다시 센다
- 테스트 지원: `__tests__/support/rpc-fetch-stub.ts:43-68`은 정확 URL 라우팅이고 라우트 없으면 TypeError(`:62-64`)다. 매처·접두어 라우팅을 추가만 하고, `installBalanceRpcStub`(`__tests__/support/rpc-balance-stub.ts:1632,2077`) 기본 0x 응답을 503(키 없음)으로 두어 기존 통합 테스트가 키 없음 환경이 되게 한다(없으면 EC-10으로 no-route 기대가 quote-error가 된다). 0x 제어는 새 지원 파일 하나에 둔다. 지원 파일은 T-9 하나만 고친다
- 동결 테스트 영향: §4.5 허용 대상은 F3 quote-fee-tier 판정(`__tests__/swap/quote-read.test.tsx:168,494,741`, `quote-refresh.test.tsx:129,316`, `quote-display.test.tsx:117,322,440`, `e2e/quote.spec.ts:296-297`, `e2e/support/quote.ts:17`)이다. 깨지지 않아야 하는 확인 대상은 F5 `__tests__/swap/approve-swap-button.test.tsx:341`, F10 `__tests__/swap/network-fee-display.test.tsx:1471`, F4 `__tests__/swap/slippage-quote.test.tsx:615`이다(EC-18·EC-24 범위 밖). 그 밖은 T-1 (f)에서 목록을 만들고 §4.5 마지막 항목 절차를 따른다
- E2E 방식(사용자 승인 2026-11-30: T-1 (c)가 권장안 ①을 확인하면 그대로 진행하고 `playwright.config.ts`·`config/e2e.ts` 수정을 허용한다. 다른 안이 나오면 다시 확인한다): E2E 빌드에서만 상류 URL을 로컬 0x 상류 스텁으로 바꾼다(`config/rpc.ts:52-57` 관례). page.route 금지(`e2e/approve-swap.spec.ts:31`). 가짜 실행기는 snapshot 뒤 anvil_setCode로 AllowanceHolder 주소에 심고(`e2e/support/anvil.ts:402`), 받는 토큰은 anvil_dealERC20으로 조달한다(`:53-60`), 원복은 snapshot/revert(`:198-209`). DoD-21은 atomicBatch opt-in(`config/e2e-mock.ts:41-49`)과 Simple7702 위임 표식을 재사용한다
- DoD-28 확인 방식(사용자 확정 2026-11-30): 키 없음(503)은 Vitest 기본 환경으로 확인하고, E2E는 0x 상류 스텁 기본 응답(유동성 없음) 아래에서 기존 V3 동작을 확인하는 것으로 갈음한다. 키를 뺀 E2E 별도 실행은 두지 않는다
- 포크 테스트: 두지 않는다. 포크 검증 항목이 없고 실제 0x는 비목표다. 코드 존재·실행기는 T-1이 확인하고 E2E가 실행한다
- 문서: README 기능 목록(`README.md:14`, `:32`)은 스펙 항목이 아니라 Task로 만들지 않는다. `.env.example` 키 추가는 T-2가 DoD-24·28 구현의 일부로 맡는다
- mock 경계(사용자 확정 2026-11-30): 단위 없음. 라우트는 전역 fetch(0x 상류)·env stub·가짜 타이머. 통합은 기존 F10·batch 경계(실제 wagmi·Provider·화면, mock 커넥터·스텁 EIP-1193, fetch URL 라우팅 스텁, 가짜 타이머, visibility·focus 이벤트, vi.mock 금지)에 0x 프록시 응답 스텁을 더한 것. E2E는 mock 커넥터 + E2E 전용 상류 스텁 + 러너→anvil 준비

## 2. Task

### T-1 — 사전 확인

- 사이드: 조사
- 상태: 완료
- 목적: AllowanceHolder 주소, 가짜 실행기, 0x 응답 형태, 테스트·E2E 스텁 방식, 동결 테스트 노출, check:build 확장을 저장소 밖에서 확인한다
- 선행: 없음
- 연결 항목: DoD-18, DoD-20, DoD-21, DoD-24, DoD-28, EC-7, EC-18
- 수정 대상: 없음. 저장소 밖 scratch(/root/study/.pipeline-scratch/zerox-quote/t1/)에서 anvil 8575(고정 블록 26250000)·8576(block-time 1)·로컬 스텁 18575와 worktree 사본만 쓴다
- 따라야 할 패턴: 저장소 밖 확인, 결과는 구현 기록 — 근거: `docs/plans/batch-calls.md:30-49`, `docs/plans/network-fee.md:33-55`
- 완료 조건: 아래 결과를 기록하고 (b)(c)(f) 선택안을 사용자 확정에 올린다. 스펙과 어긋나면 인터뷰로 되돌린다 — 검증: 확인 절차
  - (a) 세 체인 AllowanceHolder 주소(후보 0x0000000000001fF3684f28c67538d4D072C22734)를 0x 문서와 포크 블록·공개 RPC cast code로 확인하고, ETH 입력 응답의 allowanceTarget 형태와 route.tokens의 경유 토큰 정의를 기록한다
  - (b) 가짜 실행기(승인 토큰 transferFrom 후 받는 토큰 지급, forge 컴파일 또는 리터럴), 실행기 주소 받는 토큰 조달, snapshot/revert 원복, Simple7702 executeBatch 경로, 승인 뒤 allowance maxUint256(USDT 초기화 표본 포함), V3 no-route ERC-20 페어 표본(`e2e/quote.spec.ts:311` 후보)
  - (c) E2E 0x 응답 방식 비교: ① Playwright webServer 상류 스텁 + E2E 빌드 상류 교체 + 앱 env 가짜 키, ② 테스트 워커 안 서버, ③ E2E 빌드 키 검사 우회. 기존 E2E가 스텁 기본 응답(유동성 없음 권장)에서 V3 동작 그대로인지, 응답 생성 방식(echo·제어 끝점)
  - (d) 접두어·매처 라우팅 추가가 기존 export·정확 URL 우선을 바꾸지 않는지, 기본 503이 기존 bun run test에 주는 영향(사본 실행), 스텁 없는 wallet 테스트 영향
  - (e) AbortController 5초 시간 제한의 가짜 타이머 판정, Next 16 route typegen과 0x 세그먼트
  - (f) 사본에 SwapQuote union(source 필수·선택안), 가격 영향 nullable, allowance 선택자화, spender 입력을 적용한 tsc 결과. 깨지지 않아야 하는 확인 대상(F5 approve-swap-button:341, F10 network-fee-display:1471, F4 slippage-quote:615)을 사본에서 실행해 통과를 확인한다. EC-3 계정 변경 loading, EC-1 0x 대기로 타이밍이 바뀌는 case와 allowance 요청 정확 집계 case를 찾아 §4.5 보고 후보 목록을 만든다
  - (g) 키만 있는 카나리아 형태, E2E 상류 교체 분기가 일반 빌드 서버 산출물에서 제거되는지
  - (h) 0x 대상 allowance와 0x 포커스 갱신을 넣은 WAF 최악 산정
- 실행 명령: `anvil --fork-url $ETH_MAINNET_RPC_URL --fork-block-number 26250000 --port 8575`, 같은 포크 `--block-time 1 --port 8576`, `cast code`, `cast rpc`, `cast send`, 저장소 밖 `bun` 스크립트·`forge build`, 사본에서 `bunx tsc --noEmit`·`bun run test`
- 수정 금지: 저장소 파일
- 구현 기록: general-purpose(조사 전용 에이전트 없음, 이전 계획 선례), 저장소 밖 `/root/study/.pipeline-scratch/zerox-quote/t1/`, 2026-12-01. 저장소 수정 없음, 8575·8576·18575 종료 확인. anvil/forge 1.8.1, solc 0.8.28, next 16.4.6, bun 1.4.2. (a) AllowanceHolder `0x0000000000001fF3684f28c67538d4D072C22734` 코드가 포크·Ethereum·Base·Arbitrum에 동일. `allowanceTarget`은 nullable(ETH 입력이면 null), `route.fills[].proportionBps`는 문자열, `route.tokens`는 `{address,symbol}`이고 sell·buy 토큰을 포함하므로 경유 토큰은 둘을 뺀 나머지, `liquidityAvailable:false` 응답은 `liquidityAvailable`·`zid`뿐. (b) 가짜 실행기 `FakeZeroExExecutor`(`fakeSwap(address,uint256,address,uint256)` selector `0xdf57da0e`, 런타임 1020 bytes, 리터럴 `t1/fake-executor.literal.ts`, 소스 `t1/executor/src/FakeZeroExExecutor.sol`)를 AH 주소에 setCode해 ERC-20·USDT 0 초기화·ETH 입력·Simple7702 executeBatch(원자 원복) 모두 체결, snapshot/revert 원복 확인. V3 no-route 표본 DAI→PENDLE(`e2e/quote.spec.ts:311`). 받는 토큰은 `anvil_dealERC20(AH, …)`. (c) ① 채택(사용자 확정 2026-12-01): `config/e2e.ts`에 `E2E_ZEROX_STUB_PORT`, `config/zerox-proxy.ts` E2E 분기 `http://127.0.0.1:${E2E_ZEROX_STUB_PORT}/swap/allowance-holder`, `playwright.config.ts` webServer에 스텁(`bun e2e/support/zerox-stub-server.ts`)과 앱 env `ZEROX_API_KEY: "e2e-fake-key"`. 스텁은 쿼리 echo + 규칙(`POST /__control/rules`, `DELETE /__control`, `GET /__control/requests`), 기본 응답 유동성 없음, `/quote`에만 `transaction{to:AH,data:fakeSwap(...),value}`. 프로토타입 `t1/stub/zerox-stub-server.ts`. (d) `routeMatch` 추가(정확 URL 우선)와 `/api/0x/` 기본 503 프로토타입으로 사본 `bun run test` 전체 통과. (e) AbortController 5초 경합 가짜 타이머 판정, Next 16 typegen `/api/0x/[chainId]/price|quote` 확인. (f) B2 채택(사용자 확정): `source` 선택 판별 union + 0x variant `fee?: undefined` + V3 읽기 결과 타입 `V3SwapQuote` 분리 + 0x 가격 영향 nullable. 동결 테스트 tsc 3줄은 스펙 §4.5 추가 항목으로 판정 보조 수정. 확인 대상 F5 `approve-swap-button:341`, F10 `network-fee-display:1471`, F4 `slippage-quote:615` 사본 통과. §4.5 보고 후보(EC-3 계정 변경, T-15에서 실측 후 결정): `approve-swap-button.test.tsx:343`, `token-allowance.test.tsx:436`, `network-fee-refresh.test.tsx:1434`, `swap-execution-progress.test.tsx:888`, `batch-progress.test.tsx:1206`, `balances.test.tsx:751`. (g) 카나리아는 키만 있는 형태로 static·server 0건. 일반 빌드 서버 `.js`에 E2E 분기 없음(단 `.js.map`에 `config/zerox-proxy.ts` 원문이 남아 `127.0.0.1` 3건). (h) WAF 최악 119 + 0x 대상 allowance 포커스 1건 = 120/120, 경로 전환·0x 성공↔실패 시 초과 가능 → 그대로 두고 운영 관찰(사용자 확정)

### T-2 — 0x 프록시 라우트·서버 설정·빌드 검사

- 사이드: 백엔드
- 상태: 완료
- 목적: 0x 프록시 두 라우트, 서버 전용 키 읽기, 카나리아, 환경 변수 예시를 만든다
- 선행: T-1
- 연결 항목: DoD-24, DoD-25, DoD-26, DoD-27, DoD-28, EC-2, EC-5
- 수정 대상: `config/zerox-proxy.ts`(신규, 상류 URL·엔드포인트·허용 쿼리·5000ms·키 읽기·T-1 (c) 확정 E2E 상류 교체 분기), `lib/zerox-proxy.ts`(신규, §4.1 판정 순서·400 기준·허용 쿼리 전달·헤더·502/504·200 원문), `app/api/0x/[chainId]/price/route.ts`·`app/api/0x/[chainId]/quote/route.ts`(신규 GET), `lib/rpc-proxy.ts`(isSameSiteRequest export만), `config/e2e.ts`(T-1 (c) ①이면 스텁 포트 상수만), `scripts/check-build-artifacts.ts`(카나리아), `.env.example`(ZEROX_API_KEY 빈 값)
- 따라야 할 패턴: 얇은 route + lib 핸들러, JSON 오류 응답, setTimeout 경합, 요청 시점 정적 env 접근, NEXT_PUBLIC_E2E_MOCK 분기 — 근거: `app/api/rpc/[chainId]/route.ts:1-9`, `lib/rpc-proxy.ts:35-87,229-276,516-518`, `config/rpc.ts:28-57`, `scripts/check-build-artifacts.ts:20-37,91-106`
- 완료 조건: 연결 항목 충족. 키가 응답·로그에 없다. 허용 밖 쿼리는 거절하지 않고 버린다. rpc-proxy는 export 외 불변. 일반 빌드에 E2E 상류 URL이 없다 — 검증: T-11, T-18 `bun run check:build`
- 실행 명령: `bun run typecheck`, `bun run lint`, `bun run test __tests__/api`, `bun run build`
- 수정 금지: config/rpc.ts, export 외 rpc-proxy, config/wagmi.ts, config/e2e-mock.ts, 다른 lib, hooks, providers, components, 테스트 파일, playwright.config.ts
- 구현 기록: seongho:backend-dev, 작성 영역 `config/zerox-proxy.ts`·`lib/zerox-proxy.ts`·`app/api/0x/[chainId]/price/route.ts`·`app/api/0x/[chainId]/quote/route.ts`(신규), `lib/rpc-proxy.ts`(isSameSiteRequest export만), `config/e2e.ts`(`E2E_ZEROX_STUB_PORT = 8548`), `scripts/check-build-artifacts.ts`(키 카나리아 `KEY_CANARIES`), `.env.example`. 수정 0/3. typecheck 자기 파일 통과, `bun run test __tests__/api` 통과, build 통과(카나리아 static 0건, `.js`에 E2E URL 0건). `bun run lint` 실패 73건은 모두 동결 골격 `it.todo`의 warn-todo로 T-10~T-14 본문 채우기 뒤 해소(오케스트레이터 판단, T-2 파일만 oxlint 0건). E2E URL 자동 검사는 check:build에 넣지 않음(T-18에서 필요 시 `.js` 대상) / 수정 1/3(2026-12-01): 원인은 스펙 결함 — 브라우저는 같은 출처 GET에 Origin을 붙이지 않아 모든 브라우저 0x 요청이 403(T-17 E2E에서 발견, 통합 테스트는 프록시를 fetch 스텁으로 대신해 놓침). 사용자 결정으로 DoD-25 개정(Origin 있으면 기존 검사, 없으면 `Sec-Fetch-Site: same-origin`만 허용). `lib/zerox-proxy.ts`에 `isSameSiteZeroExRequest` 래퍼, `lib/rpc-proxy.ts` 동작 불변. typecheck 0, rpc-proxy 테스트 통과

### T-3 — 프론트 config·lib 순수 함수와 타입

- 사이드: 프론트
- 상태: 완료
- 목적: 0x 클라이언트 설정, SwapQuote 확장, 파싱·검증, 실패 조합·선택·우대·가격 영향·더 받는 양, 0x approve·배치 조립, 주 버튼·수수료 조립의 0x 대응을 만든다
- 선행: T-1
- 연결 항목: DoD-2, DoD-8, DoD-14, DoD-16, DoD-17, DoD-18, DoD-21, DoD-22, EC-6, EC-7, EC-8, EC-9, EC-10, EC-11, EC-12, EC-15, EC-16, EC-19, EC-20, EC-21
- 수정 대상: `config/zerox.ts`(신규, 허용 목록·0x ETH 주소·프록시 경로), `lib/swap-quote.ts`(union, 기존 export·동작 불변), `lib/zerox-quote.ts`(신규), `lib/swap-route.ts`(신규, allowance 입력이 없거나 실패이거나 미연결이면 우대 없음, 차이 음수 허용), `lib/zerox-transaction.ts`(신규), `lib/primary-button-state.ts`(가격 영향 null이면 등급 null), `lib/network-fee.ts`(0x 조립 변형 추가만)
- 따라야 할 패턴: React·wagmi import 없는 lib, bigint·교차곱, 기존 조립 재사용, 체인 ID 리터럴 없음 — 근거: `lib/swap-quote.ts:233-253`, `lib/token-usd-price.ts:33`, `lib/swap-transaction.ts:39-66`, `lib/batch-calls.ts:38-67`, `lib/network-fee.ts:80-99`, `CLAUDE.md`
- 완료 조건: 연결 항목 판정 함수가 있다. swap-transaction·batch-calls 불변. V3 입력은 기존 판정과 같다. source 필수·선택은 T-1 (f)를 따른다 — 검증: T-10, `bun run test __tests__/lib`
- 실행 명령: `bun run typecheck`, `bun run lint`, `bun run test __tests__/lib`
- 수정 금지: lib/swap-transaction.ts, lib/batch-calls.ts, lib/rpc-proxy.ts, config/zerox-proxy.ts, config/contracts.ts, hooks, providers, components, 테스트 파일
- 구현 기록: seongho:frontend-dev, 작성 영역 `config/zerox.ts`·`lib/zerox-quote.ts`·`lib/swap-route.ts`·`lib/zerox-transaction.ts`(신규), `lib/swap-quote.ts`(`V3SwapQuote`·`ZeroExSwapQuote`·`SwapQuote` union·`isZeroExSwapQuote`, `SwapQuoteResult`는 V3로 좁힘), `lib/primary-button-state.ts`(가격 영향 null이면 등급 null), `lib/network-fee.ts`(`buildZeroExNetworkFeeTxRequest` 추가). 수정 0/3. `bun run test __tests__/lib` 통과. typecheck: 예상 동결 3줄(§4.5) + 범위 밖 6건(`components/quote-details.tsx` 3, `providers/network-fee-provider.tsx` 1, `providers/swap-execution-provider.tsx` 2)은 T-5~T-8에서 해소 예정. 결정 메모: 0x 가격 영향은 파싱 결과에 없고 T-5가 `calculateZeroExPriceImpactBps`로 채운다, 배치 0x value 0도 싣는다, `liquidityAvailable` 비불리언·형태 불일치 응답은 invalid

### T-4 — 0x 읽기 함수·훅과 allowance spender 확장

- 사이드: 프론트
- 상태: 완료
- 목적: 프록시를 부르는 0x 읽기와 주기·포커스·복원 조건 쿼리 훅을 만들고 allowance 읽기가 spender를 받게 한다
- 선행: T-3
- 연결 항목: DoD-1, DoD-4, DoD-5, DoD-6, DoD-8, DoD-29, DoD-30, EC-2, EC-5, EC-10, EC-14
- 수정 대상: `lib/read-zerox-quote.ts`(신규, 503 no-key·그 밖 unavailable·200 파싱), `hooks/use-zerox-quote-read.ts`(신규, 키는 revision·체인·엔드포인트·소문자 토큰·금액 문자열·ppm·소문자 taker 또는 null, gcTime 0, retry false, 15초, 백그라운드 끔, focus 리스너, 복원 중 비활성), `hooks/use-token-allowance-read.ts`(spender 입력, 기본 키 모양 유지, 무효화 접두어 불변)
- 따라야 할 패턴: 한 곳에서만 observer, 키에 bigint 없음 — 근거: `hooks/use-swap-quote-read.ts:39-89`, `hooks/use-token-allowance-read.ts:25-110`, `hooks/use-wallet-restore.ts`
- 완료 조건: 연결 항목 충족. V3 대상 allowance 키·요청 수 불변. SSR에서 queryFn 미실행 — 검증: T-12
- 실행 명령: `bun run typecheck`, `bun run lint`
- 수정 금지: hooks/use-swap-quote-read.ts, providers, components, T-3 파일, 테스트 파일
- 구현 기록: seongho:frontend-dev(T-3 에이전트 이어서), 작성 영역 `lib/read-zerox-quote.ts`·`hooks/use-zerox-quote-read.ts`(신규), `hooks/use-token-allowance-read.ts`(spender 입력·키 마지막 요소, 기본 SwapRouter02, 무효화 접두어 불변). 수정 0/3. 새 typecheck 오류 0(기존 9건 유지), 자기 파일 oxlint 0, 회귀 `token-allowance`·`approve-swap-button` 통과. 결정 메모: 프록시 fetch `cache: "no-store"`, 훅 반환 `{ data, isError, request }`

### T-5 — 견적·allowance provider 결합

- 사이드: 프론트
- 상태: 완료
- 목적: V3·0x·allowance·단가 대기 규칙으로 경로를 고르고 선택 경로 기준 견적·allowance·최소 수령량과 표시용 경로 정보를 제공한다
- 선행: T-4
- 연결 항목: DoD-1, DoD-2, DoD-3, DoD-4, DoD-7, DoD-9, DoD-16, DoD-17, DoD-30, EC-1, EC-3, EC-8, EC-9, EC-10, EC-11, EC-12, EC-14, EC-15, EC-16, EC-17, EC-18, EC-19, EC-20, EC-21, EC-22, EC-23, EC-24, EC-25
- 수정 대상: `providers/swap-quote-provider.tsx`(V3·0x revision 분리, 결합 loading 조건, 두 대상 allowance 읽기 이전, 단가로 가격 영향, 선택과 슬리피지 변경 시 재선택, 표시용 두 번째 context), `providers/token-allowance-provider.tsx`(자체 읽기 제거, 선택 경로 대상 선택자, 반환 형태 불변), `hooks/use-amount-out-minimum.ts`(0x면 minBuyAmount)
- 따라야 할 패턴: 렌더 중 revision 증가로 즉시 loading, 300ms 반영 대기, 상태 참조 안정, Provider와 훅 한 파일 — 근거: `providers/swap-quote-provider.tsx:38-118`, `providers/token-allowance-provider.tsx:33-76`, `docs/plans/batch-calls.md:12`
- 완료 조건: 연결 항목 충족. wrap 페어 0x 요청 0건. 슬리피지·계정 변경 시 V3 견적 RPC 0건. EC-18 대기는 두 견적 모두 성공 + 연결 + ERC-20 입력일 때만이고 한쪽만 성공·ETH 입력이면 success + checking-allowance 흐름이다. 선택 경로 V3에서 슬리피지 변경 시 success 유지와 즉시 재계산, 0x에서 loading. 키 없음 기본 환경에서 V3 요청 수·allowance 요청 수·상태 흐름 불변. 세 훅 반환 형태 불변 — 검증: T-12, T-15
- 실행 명령: `bun run typecheck`, `bun run lint`, `bun run test __tests__/swap`
- 수정 금지: providers/swap-execution-provider.tsx, providers/network-fee-provider.tsx, providers/app-providers.tsx(마운트 순서 불변), lib, components, config
- 구현 기록: seongho:frontend-dev(T-3·T-4 에이전트 이어서), 작성 영역 `providers/swap-quote-provider.tsx`(V3·0x revision 분리, 결합 loading, 두 대상 allowance 읽기 이전, 가격 영향, 선택, `useSwapRoute()`·`useRouteAllowances()` 두 번째 context), `providers/token-allowance-provider.tsx`(선택 경로 대상 선택자), `hooks/use-amount-out-minimum.ts`(0x면 minBuyAmount). 수정 1/3: 원인은 스펙 빈틈(복원 중 0x 상태) — 사용자 결정으로 스펙 EC-28 추가 후 복원 중 `zeroEx` null로 수정. 결과: 새 typecheck 오류 0(알려진 9건), 자기 파일 oxlint 0, 에이전트 `bun run test` 전체 511 통과·45 todo, 오케스트레이터 회귀 6파일 55/55 통과(F5·F10·F4 확인 대상 포함). 결정 메모: 0x 읽기는 V3와 같은 300ms 반영 대기에 묶음, 0x 대상 allowance는 V3 대상과 같은 계정·토큰 조건일 때만

### T-6 — 실행 provider 0x 분기

- 사이드: 프론트
- 상태: 완료
- 목적: 0x 경로의 approve 대상, transaction 그대로 전송, 0x 배치를 실행한다
- 선행: T-5
- 연결 항목: DoD-3, DoD-18, DoD-19, DoD-20, DoD-21, DoD-23, EC-4, EC-7
- 수정 대상: `providers/swap-execution-provider.tsx`(approve·swap·batch의 스냅샷 source 분기, execute·executeBatch 공통부 불변)
- 따라야 할 패턴: latestRef 스냅샷, 잠금·세대 가드, 체인 확인 → 비교 → 전송 — 근거: `providers/swap-execution-provider.tsx:272-489,547-720`
- 완료 조건: 연결 항목 충족. V3 요청 불변. 0x 전송에 gas·gasPrice 없음. 진행 중 갱신이 전송 값을 바꾸지 않는다 — 검증: T-14, T-17
- 실행 명령: `bun run typecheck`, `bun run lint`, `bun run test __tests__/swap`
- 수정 금지: lib, hooks, components, 다른 providers, config
- 구현 기록: seongho:frontend-dev(T-3~T-5 에이전트 이어서), 작성 영역 `providers/swap-execution-provider.tsx`(approve·swap·batch의 클릭 시점 스냅샷 0x 분기, 공통부 불변). 수정 0/3. 이 파일 typecheck 오류 해소, oxlint 0, `swap-execute`·`batch-send`·`approve-swap-button`·`native-eth-swap` 31/31 통과. 결정 메모: 0x value 0도 싣는다, transaction·allowanceTarget이 없는 0x 견적은 지갑 요청 없이 끝낸다

### T-7 — 네트워크 수수료 0x 분기

- 사이드: 프론트
- 상태: 완료
- 목적: 0x swap 수수료를 transaction 추정으로, approve 수수료를 allowanceTarget 대상으로 낸다
- 선행: T-5
- 연결 항목: DoD-22
- 수정 대상: `providers/network-fee-provider.tsx`(0x 분기), `hooks/use-network-fee-reads.ts`(추정 키에 source)
- 따라야 할 패턴: 추정 시점 값은 latestRef, 키에 bigint 없음 — 근거: `providers/network-fee-provider.tsx:127-176`, `hooks/use-network-fee-reads.ts:43-51`
- 완료 조건: 연결 항목 충족. 응답 gas 미사용. V3 추정 불변. NetworkFeeState 불변 — 검증: T-14
- 실행 명령: `bun run typecheck`, `bun run lint`, `bun run test __tests__/swap`
- 수정 금지: lib, components, 다른 providers, 그 밖의 hooks
- 구현 기록: seongho:frontend-dev(새 인스턴스), 작성 영역 `providers/network-fee-provider.tsx`(0x 분기, 0x면 cachedAllowance 키 spender=allowanceTarget), `hooks/use-network-fee-reads.ts`(키에 source). 수정 0/3. 이 파일 typecheck 오류 해소, oxlint 0, network-fee 4파일 45/45 통과. 결정 메모: 추정 시점 transaction·allowanceTarget이 없으면 error, 같은 키 안 새 0x transaction은 재추정 안 함(기존 DoD-35 방식)

### T-8 — 화면: 경로 행·펼치기

- 사이드: 프론트
- 상태: 완료
- 목적: 티어 행을 경로 행으로 바꾸고 §4.4 DOM, 펼친 상세, 0x 견적 없음, 가격 영향 unknown을 표시한다
- 선행: T-5
- 연결 항목: DoD-10, DoD-11, DoD-12, DoD-13, DoD-14, DoD-15, DoD-17, EC-13, EC-16, EC-21
- 수정 대상: `components/quote-route.tsx`(신규, §4.4 경로 행·상세·fill), `components/quote-details.tsx`(티어 행 제거, 경로 행 배치, 가격 영향 unknown)
- 따라야 할 패턴: QuoteRow dt/dd, JSX 리터럴 testid, quote-skeleton, 등급 색 — 근거: `components/quote-details.tsx:22-169`, `docs/design/README.md`
- 완료 조건: 연결 항목 충족. 새 testid는 §4.4뿐이고 quote-fee-tier가 없다. EC-13·EC-21에서 경고색·주 버튼 변화 없음. 빌드 통과 — 검증: T-13, `bun run build`
- 실행 명령: `bun run typecheck`, `bun run lint`, `bun run build`
- 수정 금지: lib, hooks, providers, components/primary-button.tsx, components/swap-card.tsx, app/globals.css
- 구현 기록: seongho:frontend-dev(새 인스턴스), 작성 영역 `components/quote-route.tsx`(신규), `components/quote-details.tsx`(quote-fee-tier 제거, 경로 행, 가격 영향 unknown). 수정 0/3. components typecheck 오류 해소, oxlint 0. build는 동결 테스트 3줄(§4.5, T-16) 때문에 TS 단계 실패. 오케스트레이터 전체 `bun run test`: 506 passed·5 failed·46 todo, 실패 5건 모두 `quote-fee-tier` 판정(quote-display 2, quote-read 2, quote-refresh 1, §4.5 허용, T-16 대상). 화면 문구(가격 영향 '알 수 없음', 경로 요약 'Uniswap V3 · 0.05%'·'0x · USDC 경유', 차이 'N 심볼 더 받음'·'승인된 경로로 N 심볼 적게 받음', '0x 견적 없음')는 에이전트가 정함 — 8단계 사용자 확인 대상

### T-9 — 테스트 지원 확장: fetch 라우팅·0x 프록시 스텁

- 사이드: 테스트
- 상태: 완료
- 목적: 쿼리가 붙은 0x 요청을 라우팅·기록·제어하고 기존 테스트 기본 환경을 키 없음으로 둔다
- 선행: T-1
- 연결 항목: DoD-28
- 수정 대상: `__tests__/support/rpc-fetch-stub.ts`(추가만, 매처·접두어 라우트, 정확 URL 우선), `__tests__/support/zerox-stub.ts`(신규, price·quote·유동성 없음·fills·tokens·허용 목록 밖·ETH 입력 응답, 503·502·504, 붙잡기·지연, 파싱 쿼리 기록), `__tests__/support/rpc-balance-stub.ts`(추가만, 기본 0x 503과 0x 제어 노출)
- 따라야 할 패턴: 기록·응답·붙잡기 형태, 기본 동작 유지 — 근거: `__tests__/support/rpc-fetch-stub.ts:43-131`, `__tests__/support/rpc-balance-stub.ts:1632,2077`, `docs/plans/batch-calls.md` T-6
- 완료 조건: 기존 export·RPC 기본 동작 불변. 확장 뒤 bun run test 결과가 T-1 (d)(f) 예측 안이다 — 검증: `bun run test`
- 실행 명령: `bun run test`
- 수정 금지: 제품 코드, 기존 테스트 파일, stub-eip1193, wagmi-harness, 파일을 쓰는 실행 옵션
- 구현 기록: seongho:test-dev, 작성 영역 `__tests__/support/rpc-fetch-stub.ts`(`routeMatch` 추가만), `__tests__/support/zerox-stub.ts`(신규, `installZeroxStub`·`zeroxReply`·`ZeroxStub`·`matchZerox`), `__tests__/support/rpc-balance-stub.ts`(`zerox` 필드와 기본 503 설치, 추가만). 수정 0/3. 자기 파일 oxlint·oxfmt·tsc 0건. 오케스트레이터 실행 `bun run test`: 58 passed·6 skipped, 483 passed·73 todo(기존 테스트 전부 통과)
- 테스트 파일·runner: 지원 파일, Vitest
- mock 허용 경계: 전역 fetch URL 라우팅 스텁에 0x 프록시 응답을 더한 것. 실제 0x 응답 형태는 증명하지 못한다
- 데이터 격리: 테스트마다 설치·reset

### T-10 — 단위 테스트

- 사이드: 테스트
- 상태: 완료
- 목적: 응답 검증, 선택·우대, 0x 가격 영향, ppm 변환의 경계를 검증한다
- 선행: T-3
- 연결 항목: DoD-2, DoD-8, DoD-16, EC-6, EC-7, EC-15
- 수정 대상: `__tests__/lib/zerox-quote.test.ts`, `__tests__/lib/swap-route.test.ts`(신규)
- 따라야 할 패턴: 기대값은 리터럴·테스트 쪽 계산 — 근거: `__tests__/lib/token-usd-price.test.ts`, `__tests__/lib/network-fee.test.ts`
- 완료 조건: 연결 항목 판정. DoD-2는 같음(V3)·0x 1 wei 많음, EC-15는 정확히 10bps(우대)·10bps+1(미우대)·양쪽 충분·양쪽 부족, DoD-16은 분수 단가·버림, EC-6은 토큰·금액 각각(체인은 판정 밖), EC-7은 두 주소 각각·ETH 입력에서 allowanceTarget 무관·대소문자, DoD-8은 세 프리셋 — 검증: 테스트
- 실행 명령: `bun run test __tests__/lib/zerox-quote.test.ts __tests__/lib/swap-route.test.ts`
- 수정 금지: 제품 코드, 기존 테스트, 파일을 쓰는 실행 옵션
- 구현 기록: seongho:test-dev(골격 작성자, 살 모드), `__tests__/lib/zerox-quote.test.ts` 8·`__tests__/lib/swap-route.test.ts` 7 case 채움, todo 0. 수정 0/3. 오케스트레이터 실행: 통과(T-11과 함께 3파일 28/28). 골자 동결 유지 38033f85070ad008
- 테스트 파일·runner: 위 두 파일, Vitest
- mock 허용 경계: 없음(순수 함수)
- 데이터 격리: 정적 데이터

### T-11 — 라우트 단위 테스트

- 사이드: 테스트
- 상태: 완료
- 목적: 0x 프록시의 Origin, 허용 쿼리, 400 기준, 판정 순서, 헤더, 상태 코드, 시간 제한을 검증한다
- 선행: T-2, T-9
- 연결 항목: DoD-25, DoD-26, DoD-27, EC-2, EC-5
- 수정 대상: `__tests__/api/zerox-proxy.test.ts`(신규)
- 따라야 할 패턴: node 환경 주석, route GET 직접 호출, NextRequest, vi.stubEnv, 가짜 타이머 — 근거: `__tests__/api/rpc-proxy.test.ts:1-80`
- 완료 조건: 연결 항목 판정. Origin은 RPC 프록시와 같은 표본, 허용 밖 쿼리가 상류 URL에 없음, §4.1 400 기준 각각, 두 조건을 함께 어긴 표본으로 판정 순서, 헤더 두 값, 502(상류 4xx·5xx·429·네트워크·비JSON), 504(5초 경계 직전·직후), 키가 응답에 없음 — 검증: 테스트
- 실행 명령: `bun run test __tests__/api/zerox-proxy.test.ts`
- 수정 금지: 제품 코드, 테스트 지원 파일, 기존 테스트, 파일을 쓰는 실행 옵션
- 구현 기록: seongho:test-dev(골격 작성자, 살 모드), `__tests__/api/zerox-proxy.test.ts` 13 case 채움, todo 0. 상류 헤더는 `vi.mocked(globalThis.fetch).mock.calls`의 init에서 읽음. 수정 0/3. 오케스트레이터 실행 통과. 골자 동결 유지 / test-design update(DoD-25 개정): 허용·거절 case `@given` 표본 갱신(Origin 없음 + Sec-Fetch-Site 값별), 오케스트레이터 `__tests__/api` 37/37 통과
- 테스트 파일·runner: `__tests__/api/zerox-proxy.test.ts`, Vitest node
- mock 허용 경계: 전역 fetch(0x 상류), env stub, 가짜 타이머. 실제 상류는 증명하지 못한다(비목표)
- 데이터 격리: 테스트마다 스텁 설치·unstubAllEnvs·타이머 원복

### T-12 — 통합 테스트: 0x 요청·결합·실패·갱신

- 사이드: 테스트
- 상태: 완료
- 목적: 연결·복원별 요청, 주기·포커스·숨김 탭, wrap 제외, ppm, 최소 수령량, 도착 대기, 입력·슬리피지 경합, 실패 조합, allowance 두 대상·대기·실패·미연결을 검증한다
- 선행: T-5, T-9
- 연결 항목: DoD-1, DoD-4, DoD-5, DoD-6, DoD-7, DoD-8, DoD-9, DoD-29, DoD-30, EC-1, EC-2, EC-3, EC-5, EC-8, EC-9, EC-10, EC-11, EC-12, EC-14, EC-17, EC-18, EC-19, EC-20, EC-23, EC-24, EC-25
- 수정 대상: `__tests__/swap/zerox-quote-read.test.tsx`(신규)
- 따라야 할 패턴: 앱 전체 렌더 하네스, setInterval 계열만 가짜 타이머, visibility 스텁, focus 이벤트, 붙잡기·지연, 요청 기록 — 근거: `__tests__/swap/quote-refresh.test.tsx:36,525-536`, `__tests__/support/wagmi-harness.tsx`
- 완료 조건: 연결 항목 판정. DoD-1 taker는 연결 계정, DoD-4는 quote 0건, DoD-30은 복원 중 0건·복원 뒤 연결 quote·미연결 price, EC-3은 체인·토큰·금액·계정 각각, EC-17은 슬리피지 변경 시 0x 1건·V3 견적 RPC 0건, EC-23은 0x 선택에서 즉시 loading·이전 minBuyAmount 미표시, EC-24는 V3 선택에서 success 유지·최소 수령량 즉시 재계산·새 0x 응답 뒤 재선택, EC-5는 503·502·504·검증 실패 각각, EC-10은 키 없음과 그 밖, EC-18은 두 견적 성공 시 allowance 붙잡기 중 loading과 한쪽만 성공·ETH 입력 대조(success + checking-allowance), EC-19는 allowance 실패 시 DoD-2 선택, EC-25는 V3 선택 중 슬리피지 변경 뒤 새 0x 응답 전까지 data-advantage-raw 없음 — 검증: 테스트
- 실행 명령: `bun run test __tests__/swap/zerox-quote-read.test.tsx`
- 수정 금지: 제품 코드, 테스트 지원 파일, 기존 테스트, 파일을 쓰는 실행 옵션
- 구현 기록: seongho:test-dev(골격 작성자, 살 모드), `__tests__/swap/zerox-quote-read.test.tsx` 28 case. 수정 1/3: 원인 ① 스펙 충돌(EC-3 체인 표본 vs F3 EC-13) — 사용자 결정으로 스펙 EC-3에서 체인을 빼고 F3 EC-13을 따르게 함(test-design update, case 분리), ② 본문 결함(EC-18 'V3만 성공' 표본 가격 영향 15% 초과) — 표본 규칙 수정. 오케스트레이터 실행 28/28 통과
- 테스트 파일·runner: `__tests__/swap/zerox-quote-read.test.tsx`, Vitest jsdom
- mock 허용 경계: §1 통합 경계에 0x 프록시 응답 스텁. 프록시 라우트는 거치지 않는다. 실제 0x·탭 스로틀링은 증명하지 못한다
- 데이터 격리: 테스트마다 config·스텁·QueryClient 새로 생성, clearCookies, 타이머 원복

### T-13 — 통합 테스트: 경로 표시·가격 영향

- 사이드: 테스트
- 상태: 완료
- 목적: 경로 행 속성·펼치기·fills, data-zerox, 우대 음수, 0x 가격 영향 등급·unknown·단가 조회 중을 검증한다
- 선행: T-8, T-9
- 연결 항목: DoD-10, DoD-11, DoD-12, DoD-13, DoD-14, DoD-15, DoD-17, EC-13, EC-16, EC-21, EC-22
- 수정 대상: `__tests__/swap/zerox-route-display.test.tsx`(신규)
- 따라야 할 패턴: testid·data 속성·role 판정, 문구 판정 금지 — 근거: `CLAUDE.md` 테스트 규칙, `__tests__/swap/quote-display.test.tsx`
- 완료 조건: 연결 항목 판정. DoD-10은 quote-fee-tier 없음, DoD-13은 경유 있음·없음(빈 문자열), DoD-14는 양수와 다른 경로 없을 때 속성 없음, DoD-15는 aria-expanded 전환·fill 개수와 네 속성, DoD-17은 표시 bps 300·301·1500·1501, EC-13은 data-zerox 세 값과 같은 입력 정상 대비 주 버튼 상태·등급 동일, EC-16은 in·out 단가 없음·실패 각각 unknown이고 막지 않음, EC-21은 음수, EC-22는 단가 붙잡기 중 loading — 검증: 테스트
- 실행 명령: `bun run test __tests__/swap/zerox-route-display.test.tsx`
- 수정 금지: 제품 코드, 테스트 지원 파일, 기존 테스트, 파일을 쓰는 실행 옵션
- 구현 기록: seongho:test-dev(골격 작성자, 살 모드), `__tests__/swap/zerox-route-display.test.tsx` 11 case. 수정 0/3. 오케스트레이터 실행 통과(T-14와 함께 19/19)
- 테스트 파일·runner: `__tests__/swap/zerox-route-display.test.tsx`, Vitest jsdom
- mock 허용 경계: T-12와 같음(F9 단가 스텁·붙잡기 포함)
- 데이터 격리: T-12와 같음

### T-14 — 통합 테스트: 실행 스냅샷·수수료·검증 실패 차단

- 사이드: 테스트
- 상태: 완료
- 목적: 0x 수수료 추정, tx-status 규칙, 진행 중 갱신 무영향, 허용 목록 밖 응답의 승인·전송 차단을 검증한다
- 선행: T-6, T-7, T-9
- 연결 항목: DoD-22, DoD-23, EC-4, EC-7
- 수정 대상: `__tests__/swap/zerox-execution.test.tsx`(신규)
- 따라야 할 패턴: 스텁 EIP-1193 전송 기록·붙잡기, 수수료 매처 디코드 — 근거: `__tests__/support/stub-eip1193.ts`, `__tests__/swap/network-fee-estimate.test.tsx`, `__tests__/swap/batch-send.test.tsx`
- 완료 조건: 연결 항목 판정. DoD-22는 추정 to·data·value가 transaction과 같고 응답 gas를 바꿔도 같음, EC-4는 서명 대기·pending 중 응답 변경 뒤에도 전송이 클릭 시점 값, EC-7은 전송·wallet_sendCalls·0x 대상 approve 0건 — 검증: 테스트
- 실행 명령: `bun run test __tests__/swap/zerox-execution.test.tsx`
- 수정 금지: 제품 코드, 테스트 지원 파일, 기존 테스트, 파일을 쓰는 실행 옵션
- 구현 기록: seongho:test-dev(골격 작성자, 살 모드), `__tests__/swap/zerox-execution.test.tsx` 8 case(DoD-18 0 초기화 포함). 수정 0/3. 오케스트레이터 실행 통과
- 테스트 파일·runner: `__tests__/swap/zerox-execution.test.tsx`, Vitest jsdom
- mock 허용 경계: T-12에 스텁 EIP-1193 전송과 F10 수수료 스텁. 실제 체결은 증명하지 못한다(T-17)
- 데이터 격리: T-12와 같음

### T-15 — 기존 테스트 회귀 확인

- 사이드: 테스트
- 상태: 완료
- 목적: 키 없음 기본 환경에서 기존 테스트를 수정 없이 실행해 결과를 기록한다
- 선행: T-6, T-7, T-8, T-9
- 연결 항목: DoD-28
- 수정 대상: 없음. 결과는 구현 기록에 남긴다
- 따라야 할 패턴: 동결 확인, 명령 순차 실행 — 근거: `docs/plans/batch-calls.md` T-11
- 완료 조건: bun run test 3회, test:fork, test:e2e, typecheck 결과를 기록한다. 실패를 (1) §4.5 허용(F3 quote-fee-tier 판정), (2) 깨지지 않아야 하는 확인 대상(F5 approve-swap-button:341, F10 network-fee-display:1471, F4 slippage-quote:615 — 실패하면 제품 결함으로 보고), (3) 그 밖(§4.5 마지막 항목 절차로 보고)으로 나눈다. 고치지 않는다. 기존 digest 일치 — 검증: 명령 실행
- 실행 명령: `bun run test`(3회), `bun run test:fork`, `bun run test:e2e`, `bun run typecheck`
- 수정 금지: 저장소 파일
- 구현 기록: seongho:test-runner, 수정 없음. typecheck: §4.5 3줄만 실패. `bun run test` 3회 동일(553 passed·5 failed), 실패 5건 모두 §4.5 F3 `quote-fee-tier`(quote-display 2, quote-read 2, quote-refresh 1), flaky 없음. 확인 대상(F5 :341, F10 :1471, F4 :615)과 EC-3 계정 변경 후보 6개 모두 통과 → §4.5 추가 보고 없음. `test:fork` 25/25 통과(PATH에 `~/.foundry/bin` 필요). `test:e2e` 미실행: `next build`가 `__tests__`도 타입 검사해 §4.5 3줄로 E2E 앱 빌드 실패 → T-16 뒤 T-17에서 실행
- 테스트 파일·runner: 기존 파일, Vitest·Playwright
- mock 허용 경계: 기존 그대로
- 데이터 격리: 기존 그대로
- 실행 환경: 앱 3100·anvil 8546 독점, check:build와 동시 실행 금지

### T-16 — §4.5 동결 테스트 회귀 갱신

- 사이드: 테스트
- 상태: 완료
- 목적: 스펙 §4.5가 허용한 판정 보조만 고친다
- 선행: T-15
- 연결 항목: DoD-10, DoD-28
- 수정 대상: `__tests__/swap/quote-read.test.tsx`, `__tests__/swap/quote-refresh.test.tsx`, `__tests__/swap/quote-display.test.tsx`, `e2e/quote.spec.ts`, `e2e/support/quote.ts`(quote-fee-tier 판정을 quote-route data-fee 판정으로), §4.5에 승인이 추가된 case(T-15 보고분)만
- 따라야 할 패턴: assertion·판정 보조만 바꾸고 given/when/then과 it 이름 불변 — 근거: 스펙 §4.5, `docs/plans/network-fee.md` T-13
- 완료 조건: 승인 범위만 바뀌고 해당 기능 digest 전후 동일, 티어 판정 의도 유지 — 검증: 해당 파일 실행, 동결 확인 명령
- 실행 명령: 해당 파일 경로를 붙인 `bun run test`, `bun run test:e2e e2e/quote.spec.ts`
- 수정 금지: 제품 코드, 승인 밖 기존 테스트, 테스트 지원 파일
- 구현 기록: seongho:test-dev(T-12 작성자), §4.5 판정 보조만: `quote-display`·`quote-read`·`quote-refresh`의 `quote-fee-tier` → `quote-route`(타입·selector), `e2e/support/quote.ts` `quoteFeeTierRow` selector 교체(함수 이름 유지로 `e2e/quote.spec.ts` 무변경), `batch-send:303`·`native-eth-swap:398`·`quote-display:308`에 `source` 좁히기 한 줄. given/when/then·제목 불변. 수정 0/3. 오케스트레이터: typecheck 0건, 대상 5파일 48/48 통과
- 테스트 파일·runner: 위 파일, Vitest jsdom·Playwright chromium
- mock 허용 경계: 기존 그대로
- 데이터 격리: 기존 그대로
- 실행 환경: E2E는 앱 3100·anvil 8546

### T-17 — E2E

- 사이드: E2E
- 상태: 완료
- 목적: 고정 0x 응답과 포크 가짜 실행기로 V3 no-route 페어를 0x로 승인·스왑하고 배치 경로를 검증한다
- 선행: T-1, T-2, T-6, T-8, T-16
- 연결 항목: DoD-3, DoD-18, DoD-19, DoD-20, DoD-21
- 수정 대상: `e2e/zerox-quote.spec.ts`(신규), `e2e/support/zerox.ts`(신규, locator·실행기 바이트코드·심기·조달·응답 생성 또는 스텁 제어), `e2e/support/zerox-upstream-stub.ts`(T-1 (c) ①이면 신규), `playwright.config.ts`(스텁 webServer·앱 env, 사용자 승인 뒤), `e2e/support/anvil.ts`(필요하면 추가만)
- 따라야 할 패턴: mock 커넥터 연결, walletRequests 집계, setErc20Balance, setAccountCode, snapshot/revert, 배치 opt-in·위임 표식, page.route 금지 — 근거: `e2e/batch-calls.spec.ts:38`, `e2e/support/batch-calls.ts:13-68`, `e2e/support/anvil.ts:53-60,198-209,402`, `config/e2e-mock.ts:41-49`
- 완료 조건: 연결 항목 판정. DoD-18은 러너 직접 읽기 allowance(account, allowanceTarget) = maxUint256, DoD-19는 walletRequests 전송 to·data·value가 고정 응답과 같음, DoD-20은 러너 직접 읽기 잔액 대소, DoD-21은 wallet_sendCalls 1건과 calls 구성. 기존 E2E 불변, check:build 통과 — 검증: E2E, 단독 `bun run check:build`
- 실행 명령: `bun run test:e2e e2e/zerox-quote.spec.ts`, `bun run test:e2e`, 그 뒤 단독 `bun run check:build`
- 수정 금지: 제품 코드(config/e2e-mock.ts 포함), 기존 e2e spec, e2e/support/app.ts, e2e/support/network.ts, e2e/support/batch-calls.ts
- 구현 기록: seongho:e2e-dev(골격 작성자, 살 모드), `e2e/zerox-quote.spec.ts` 본문, `e2e/support/zerox.ts`(가짜 실행기 리터럴·Solidity 소스 주석·스텁 제어), `e2e/support/zerox-stub-server.ts`(node:http), `playwright.config.ts`(zerox-stub webServer, app env ZEROX_API_KEY). 1차 실행 2건 실패: 원인은 T-2 Origin 검사(스펙 결함, 위 T-2 기록) — 테스트 결함 아님. DoD-25 개정·T-2 수정 뒤 오케스트레이터 재실행 2/2 통과(31초). 기존 E2E 전체는 미실행
- 테스트 파일·runner: `e2e/zerox-quote.spec.ts`, Playwright chromium
- mock 허용 경계: mock 커넥터 + E2E 빌드 전용 0x 상류 스텁(서버 쪽, page.route 금지) + 러너→anvil 준비(AllowanceHolder 주소 가짜 실행기, 조달, 잔액, Simple7702 위임 표식, snapshot/revert). 실제 0x·실제 AllowanceHolder·Base·Arbitrum은 증명하지 못한다
- 데이터 격리: snapshot/revert(원복은 T-1 (b) 확인), workers 1, 테스트별 컨텍스트
- 실행 환경: 앱 3100(NEXT_PUBLIC_E2E_MOCK=1, .next-e2e, T-1 (c) 확정 env), anvil 8546(block-time 1), 스텁 포트(config/e2e.ts), 블록 26250000, Ethereum만, check:build와 동시 실행 금지

### T-18 — 전체 검사

- 사이드: 테스트
- 상태: 완료
- 목적: 전체 명령, 카나리아, 동결, 코드 대조를 확인한다
- 선행: T-1, T-2, T-3, T-4, T-5, T-6, T-7, T-8, T-9, T-10, T-11, T-12, T-13, T-14, T-15, T-16, T-17
- 연결 항목: DoD-24, DoD-28
- 수정 대상: 없음. 결과는 구현 기록에 남긴다
- 따라야 할 패턴: 순차 실행, check:build는 test:e2e 뒤 단독 — 근거: `docs/plans/batch-calls.md` T-14
- 완료 조건: 명령 모두 통과, bun run test 1회 통과(사용자 결정 2026-12-01), digest 일치(T-16 갱신분은 기록값). 코드 대조: 0x용 NEXT_PUBLIC 변수 없음, 키 읽기는 config/zerox-proxy.ts뿐, swap-transaction·batch-calls·config/rpc.ts·package.json·bun.lock 무변경, 새 testid는 §4.4뿐, 0x 전송에 gas 없음, .env.example에 키 — 검증: 명령 실행
- 실행 명령: `bun run format:check`, `bun run lint`, `bun run typecheck`, `bun run test`(1회, 사용자 결정 2026-12-01: 기존 테스트는 T-15에서 3회 동일 결과 확인), `bun run build`, `bun run test:fork`, `bun run test:e2e`, 그 뒤 단독 `bun run check:build`
- 수정 금지: 저장소 파일
- 구현 기록: seongho:test-runner, 수정 없음, 기준 HEAD 9011ba3 + 작업 트리. PASS: format·lint·typecheck 통과, `bun run test` 558/558(197초), build 통과, `test:fork` 25/25(19초), `test:e2e` 41/41(13 spec, 198초), `check:build` 통과(DoD-24 카나리아 0건), 골자 동결 2c88df8171628ec8 일치, 코드 대조 6항목 충족. 참고: 기존 `e2e/swap-form.spec.ts:286` [DoD-30]이 업체·공개 RPC 시간 초과 로그 뒤 45초 걸려 통과(외부 RPC 지연)
- 테스트 파일·runner: 전체, Vitest·Playwright
- mock 허용 경계: 각 파일 경계 그대로
- 데이터 격리: 각 파일 격리 그대로
- 실행 환경: 앱 3100·anvil 8546·스텁 포트 독점

## 3. 항목 coverage

- DoD-1: T-4, T-5, T-12
- DoD-2: T-3, T-5, T-10
- DoD-3: T-5, T-6, T-17
- DoD-4: T-4, T-5, T-12
- DoD-5: T-4, T-12
- DoD-6: T-4, T-12
- DoD-7: T-5, T-12
- DoD-8: T-3, T-4, T-10, T-12
- DoD-9: T-5, T-12
- DoD-10: T-8, T-13, T-16
- DoD-11: T-8, T-13
- DoD-12: T-8, T-13
- DoD-13: T-8, T-13
- DoD-14: T-3, T-8, T-13
- DoD-15: T-8, T-13
- DoD-16: T-3, T-5, T-10
- DoD-17: T-3, T-5, T-8, T-13
- DoD-18: T-1, T-3, T-6, T-17
- DoD-19: T-6, T-17
- DoD-20: T-1, T-6, T-17
- DoD-21: T-1, T-3, T-6, T-17
- DoD-22: T-3, T-7, T-14
- DoD-23: T-6, T-14
- DoD-24: T-1, T-2, T-18
- DoD-25: T-2, T-11
- DoD-26: T-2, T-11
- DoD-27: T-2, T-11
- DoD-28: T-1, T-2, T-9, T-15, T-16, T-18
- DoD-29: T-4, T-12
- DoD-30: T-4, T-5, T-12
- EC-1: T-5, T-12
- EC-2: T-2, T-4, T-11, T-12
- EC-3: T-5, T-12
- EC-4: T-6, T-14
- EC-5: T-2, T-4, T-11, T-12
- EC-6: T-3, T-10
- EC-7: T-1, T-3, T-6, T-10, T-14
- EC-8: T-3, T-5, T-12
- EC-9: T-3, T-5, T-12
- EC-10: T-3, T-4, T-5, T-12
- EC-11: T-3, T-5, T-12
- EC-12: T-3, T-5, T-12
- EC-13: T-8, T-13
- EC-14: T-4, T-5, T-12
- EC-15: T-3, T-5, T-10
- EC-16: T-3, T-5, T-8, T-13
- EC-17: T-5, T-12
- EC-18: T-1, T-5, T-12
- EC-19: T-3, T-5, T-12
- EC-20: T-3, T-5, T-12
- EC-21: T-3, T-5, T-8, T-13
- EC-22: T-5, T-13
- EC-23: T-5, T-12
- EC-24: T-5, T-12
- EC-25: T-5, T-12

## 4. 실행 순서

- 1구간(단독): T-1. 저장소 수정 없음, anvil 8575·8576, 스텁 18575. 결과를 사용자 확정에 올린다
- 2구간(병렬): T-2(프록시·서버 config·route·rpc-proxy export·config/e2e.ts·check-build·.env.example) / T-3(config/zerox.ts와 lib 7파일) / T-9(테스트 지원 3파일). 공유 파일 없음
- 3구간(병렬): T-4(읽기 함수·훅 3파일) / T-10(신규 단위 2파일) / T-11(신규 라우트 1파일, T-2·T-9 뒤)
- 4구간(단독): T-5(견적 provider, allowance provider, 최소 수령량 훅)
- 5구간(병렬): T-6(실행 provider) / T-7(수수료 provider·훅) / T-8(quote-details, quote-route)
- 6구간(병렬): T-12 / T-13 / T-14. 각자 신규 파일 하나만, 테스트 지원 파일 수정 금지
- 7구간(단독): T-15. 수정 없음, E2E 포트 독점
- 8구간(단독): T-16
- 9구간(단독): T-17. 3100·8546·스텁 포트 독점, playwright.config.ts 유일 소유자
- 10구간(단독): T-18
- 테스트 설계(골격 동결)는 구현 전에 T-10~T-14·T-17 골격을 고정한다. 제외 후보는 DoD-24(check:build 명령)와 DoD-28(기존 테스트 명령)이다

## 5. 차단 사항

- ZEROX_API_KEY 미발급은 구현 차단이 아니다. 자동 테스트는 실제 0x를 부르지 않고(§2 비목표) 라우트 테스트는 env stub, E2E는 상류 스텁과 가짜 키를 쓴다. 실제 키는 배포 후 수동 확인에만 필요하고 CI 시크릿도 필요 없다
- T-1 (a)에서 포크 블록에 AllowanceHolder 코드가 없거나 (b) 가짜 실행기를 만들 수 없으면 DoD-3·18~21의 E2E 검증 방법을 인터뷰로 다시 정한다
- T-1 (c)의 E2E 키·스텁 방식은 사용자 확정 뒤 진행한다. 그 전에는 T-2의 E2E 분기와 T-17을 시작하지 않는다

## 테스트 설계 증거

- 상태: 동결 (사람 승인 2026-11-30). 마지막 reviewer(5회차) 판정은 NEEDS-DECISION이었고, 사람 결정 2건을 스펙에 반영하고 나머지 finding을 골격에 고친 뒤 재검토 없이 동결했다(사용자 결정)
- 기준 스펙: docs/specs/zerox-quote.md (커밋 95aee99, 항목 58개)
- 골자 digest: 2c88df8171628ec8 (2026-12-01 update 3: 사용자 결정으로 스펙 DoD-25 개정, `__tests__/api/zerox-proxy.test.ts` DoD-25 case 2개의 `@given` 표본 변경, case 77개, reviewer 재검토 없음). 이전 update 2: c45b090e09728680 (2026-12-01 update 2: 사용자 결정으로 스펙 EC-3에서 체인을 빼고 F3 EC-13을 따르게 함, EC-3 case를 둘로 나눔, case 77개, reviewer 재검토 없음). 이전 update 1: 624acda4127a8ce7 (2026-12-01 update: 사용자 결정으로 스펙 EC-28 추가, `__tests__/swap/zerox-quote-read.test.tsx`에 EC-28 case 1개 추가, 기존 case 골자 불변, reviewer 재검토 없음. 이전 38033f85070ad008, case 75개 → 76개)
- 골격 파일:
  - `__tests__/lib/zerox-quote.test.ts` (T-10)
  - `__tests__/lib/swap-route.test.ts` (T-10)
  - `__tests__/api/zerox-proxy.test.ts` (T-11)
  - `__tests__/swap/zerox-quote-read.test.tsx` (T-12)
  - `__tests__/swap/zerox-route-display.test.tsx` (T-13)
  - `__tests__/swap/zerox-execution.test.tsx` (T-14)
  - `e2e/zerox-quote.spec.ts` (T-17)
- reviewer: 5회(새 general-purpose 에이전트, 매회 파일 무변경 확인). finding 14 → 8 → 5 → 5 → 9. 자동 반복 3회 뒤 사용자 승인으로 4·5회차를 진행했다
- 검토 중 찾아 스펙에 반영한 결함: §4.5 이전 스펙 개정 범위, EC-18 ETH 기존 흐름 문구, EC-13 판정 수단, 상류 `chainId` 전달(DoD-31), `/price` 응답 검증(EC-26), 보내는 USD 0의 가격 영향(EC-27)
- 사람 확정:
  - 제외: DoD-24(`bun run check:build` 명령으로 확인), DoD-28(기존 테스트 전체 명령으로 확인)
  - 계약으로만 둠: §4.1의 0x 요청 ETH 표기(`0xEeee…`)는 자동 검증 대상이 아니다. 구현·검증 단계에서 코드 대조로 확인한다
  - 계획 밖 연결: DoD-18의 0 초기화 규칙은 E2E 대신 T-14 통합 테스트가 덮는다. DoD-31은 T-11, EC-26은 T-10·T-12, EC-27은 T-10·T-13이 덮는다
  - mock 경계: 계획 §1 "mock 경계"대로
- 미검증·검증 불가:
  - 실제 0x API 응답 형태와 호환성(배포 후 실제 키로 수동 확인)
  - 실제 AllowanceHolder·Settler 컨트랙트 실행(E2E는 같은 주소의 가짜 실행기)
  - Base·Arbitrum 체인 실행(E2E는 Ethereum 포크만)
  - 실제 브라우저 탭 스로틀링·타이밍
- 마지막 reviewer의 관찰(요구 아님): DoD-23 실패 표본은 일부 상태만 쓴다. E2E의 maxUint256 allowance는 스왑 전에 읽어야 한다(USDC처럼 max도 차감하는 토큰). EC-7 통합 case의 `wallet_sendCalls` 0건은 배치 지갑 표본이 없어 항상 참이다
- 독립 검증(2026-12-01): 실행은 T-18(seongho:test-runner, 같은 코드 기준)을 7단계 실행 근거로 사용(사용자 결정). 스펙 대조는 새 general-purpose 에이전트가 `seongho:verify`로 수행, 58개 항목 충족(DoD-24는 check:build로 판정), 문서 수준 스펙 결함 2건(§4.5 줄 참조, DoD-28 문구) 정정. 사용자 화면 검토 후 경로 요약·fill 줄 구분자를 괄호로 변경(T-8 수정 2/3), 경로 표시 테스트 재통과. 실제 0x `/price`·`/quote` 응답이 앱 파서에서 ok임을 개발 서버로 확인(Settler 체결·Base·Arbitrum은 미검증)
