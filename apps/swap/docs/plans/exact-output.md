# 구현 계획: exact-output (받는 금액 지정)

- 상태: 승인
- Spec: docs/specs/exact-output.md
- 기준 코드: f19ed7e (branch feat/exact-output). 미커밋 변경은 `docs/specs/exact-output.md` 신규(확정 2026-12-09, AC-031 포함)뿐
- 최종 갱신: 2026-12-11

## 1. 현재 코드와 변경 대상

### 현재 구조

- **입력 상태**: `providers/swap-form-provider.tsx`에 상태가 하나 있습니다(`useState`: `chainId`, `tokenIn`, `tokenOut`, `amountIn`, `userChangeCount`).
  - 공개하는 값은 §4.3 계약 `SwapFormValue`입니다. `amountInRaw`는 렌더할 때 `parseAmountRaw`로 계산합니다.
  - 사용자 동작은 `selectToken`, `flipTokens`, `setAmountInput`, `setMaxAmount`, 앱 전용 동작은 `clearAmountInput`입니다. `userChangeCount`는 실행 결과를 지우는 신호로 쓰입니다.
  - 맞바꿈과 뒤집기는 `amountIn`을 비웁니다(154~182행). 보내는 토큰을 바꾸면 `truncateAmountDecimals`로 소수 자릿수를 자릅니다.
  - 선택 체인이 바뀌면 렌더 중에 `defaultState`로 되돌립니다(115~119행). 값이 같은지는 `sameFormValues`(92~98행)로 판정합니다.
- **금액 칸**: `components/token-field.tsx`
  - 보내는 칸은 편집할 수 있는 `input`이고, 포커스할 때 값을 선택하는 처리가 없습니다.
  - 받는 칸은 `readOnly`와 `tabIndex=-1`(123~143행)이고 `data-amount-out-raw`를 둡니다. 값은 `formatTokenAmount`로 표시하며 천 단위 쉼표를 넣고 소수 4자리에서 버립니다. `loading`이면 `QuoteSkeleton`을 겹칩니다.
  - USD 행 금액은 보내는 칸이 `amountInRaw`, 받는 칸이 견적 `amountOut`입니다. `최대` 버튼은 보내는 칸에만 있습니다.
- **잔액 판정**: `lib/swap-input-state.ts`의 `getSwapInputState`는 `amountInRaw > balanceInRaw`이면 견적 전에도 `insufficient-balance`입니다.
- **V3 견적**
  - `lib/swap-quote.ts`: `planSwapQuote`(idle/wrap/quote, 199~247행), `selectFeeTier`(수령량 최대, 동률이면 낮은 수수료, revert·0·유동성 소진 제외), `calculatePriceImpactBps`, `buildSwapQuote`
  - `lib/read-swap-quote.ts`: slot0 4개와 `quoteExactInputSingle` 4개를 aggregate3 한 번으로 읽습니다.
  - `hooks/use-swap-quote-read.ts`: 키는 revision과 `amountIn`, 주기는 15초, 포커스 리스너가 있습니다.
  - `config/uniswap-v3.ts`: ABI에 `quoteExactOutputSingle`, `exactOutputSingle`, `refundETH`가 없습니다.
- **0x 견적**
  - `lib/zerox-quote.ts`: `ZeroExQuoteRequest.sellAmount`가 필수입니다. 쿼리 순서는 sellToken, buyToken, sellAmount, slippagePpm(, taker)입니다. `parseZeroExQuoteResponse`의 EC-6은 `sellAmount === request.sellAmount`이고 `minBuyAmount`가 필수입니다.
  - `lib/read-zerox-quote.ts`
  - `hooks/use-zerox-quote-read.ts`: 키에 sellAmount가 있고, 지갑 복원 중에는 요청하지 않습니다.
- **0x 프록시**: `config/zerox-proxy.ts`의 `ZEROX_ALLOWED_QUERY`는 5개입니다. `lib/zerox-proxy.ts`의 `isValidQuery`(97~123행)는 sellAmount가 있어야 하고 양의 정수여야 합니다.
- **경로 선택**: `lib/swap-route.ts`
  - `selectRoute`: allowance ≥ `amountInRaw`일 때 승인 경로를 10bps 우대합니다. 그 밖에는 수령량이 많은 쪽, 같으면 V3입니다.
  - `combineRouteOutcomes`(EC-8~12 실패 조합), `getRouteAdvantageRaw`, `calculateZeroExPriceImpactBps`
- **견적 결합**: `providers/swap-quote-provider.tsx`
  - V3 시그니처는 체인·토큰·금액이고, 0x 시그니처는 여기에 계정과 슬리피지를 더합니다. 시그니처가 바뀌면 revision이 오르고 300ms 디바운스를 거칩니다.
  - 분기: 복원 중이면 V3만 씁니다. 슬리피지만 바뀌면 `lastSelection`으로 V3 선택을 유지합니다. allowance를 읽는 동안과 0x 단가를 기다리는 동안은 `loading`입니다.
  - 0x 가격 영향은 `zeroExRequest.sellAmount`로 계산합니다(238~250행).
  - context는 `useSwapQuote`, `useSwapRoute`, `useRouteAllowances`, `useRouteComparison`입니다.
- **보호 금액과 주 버튼**
  - `hooks/use-amount-out-minimum.ts`: 0x이면 `minBuyAmount`, V3이면 `getAmountOutMinimum`입니다.
  - `lib/primary-button-state.ts`: `getPrimaryButtonState`가 F7 DoD-6 순서로 판정하고 allowance 비교 금액은 `amountInRaw`입니다. `getPrimaryButtonStateParams`는 `components/primary-button.tsx`, `providers/swap-execution-provider.tsx`, `providers/network-fee-provider.tsx` 세 곳이 씁니다.
- **실행**
  - `lib/swap-transaction.ts`: `getApproveAmount`(0 초기화 비교 금액은 `amountInRaw`), `buildSwapTransactionRequest`(exactInputSingle. ETH를 받으면 `ADDRESS_THIS`와 `unwrapWETH9(최소 수령량)`, ETH를 보내면 `value = amountInRaw`), wrap·unwrap 빌더
  - `lib/batch-calls.ts`의 `buildBatchCalls`, `lib/zerox-transaction.ts`(`getApproveAmount` 재사용, transaction은 받은 그대로)
  - `providers/swap-execution-provider.tsx`: 클릭 시점의 `latestRef` 스냅숏으로 approve(396~448행), swap(450~527행), wrap·unwrap(529~584행), batch(704~781행)를 보냅니다. `amountInRaw`나 `amountOutMinimum`이 `null`이면 보내지 않습니다.
- **네트워크 수수료**: `providers/network-fee-provider.tsx`
  - kind는 `amountInRaw !== null`일 때만 정합니다.
  - 추정 키(`hooks/use-network-fee-reads.ts` 27~63행)에 `amountInRaw`가 있습니다. 최소 수령량, allowance, 0x 견적은 `latestRef`로 읽습니다(DoD-35).
  - `getNetworkFeeValueWei`는 ETH swap과 wrap이면 `amountInRaw`입니다. 수수료 비율도 `amountInRaw` 기준입니다.
- **표시**
  - `components/quote-details.tsx`: 환율(`amountInRaw`), 예상 수령량과 최소 수령량 행, `QuoteRoute`
  - `components/quote-route.tsx`: 더 받는 양을 `tokenOut` 단위로 표시합니다.
  - `components/route-panel.tsx`: `PanelFrame`, `AlternativeArea`의 `route-panel-amount`가 `amountOut`을 `tokenOut` 단위로 표시합니다.
  - `components/usd-value.tsx`: `InlineUsd`의 testId가 리터럴 union입니다.
- **테스트 기반**
  - `__tests__/support/zerox-stub.ts`: `zeroxLiquidityBody`가 쿼리의 sellAmount를 그대로 돌려주고, `buyAmount` 옵션이 필수입니다.
  - `e2e/support/zerox-stub-server.ts`: 규칙은 sellToken·buyToken으로 맞추고 sellAmount를 그대로 돌려줍니다. ETH를 보내면 `value = sellAmount`입니다.
  - 가짜 실행기(`e2e/support/zerox.ts`)는 `msg.value == sellAmount`를 요구합니다.
  - 포크 테스트는 `anvil_dealERC20`, `anvil_setBalance`, `evm_snapshot`과 프록시 경유 읽기를 씁니다(`__tests__/fork/approve-swap.fork.test.ts`, `native-eth.fork.test.ts`).
  - `tsconfig` include가 `**/*.ts(x)`라서 typecheck가 `__tests__`도 검사합니다.

### 변경 대상

- **생성**
  - `hooks/use-amount-in-maximum.ts`: 최대 지불량. `exact-out`이고 견적이 `success`일 때만 값이 있습니다(V3는 계산값, 0x는 `maxSellAmount`).
  - 테스트:
    - lib: `__tests__/lib/exact-output-quote.test.ts`, `exact-output-route.test.ts`, `exact-output-button-state.test.ts`, `exact-output-transaction.test.ts`, `zerox-exact-output.test.ts`
    - api: `__tests__/api/zerox-proxy-exact-output.test.ts`
    - 통합: `__tests__/swap/exact-output-input.test.tsx`, `exact-output-quote.test.tsx`, `exact-output-button.test.tsx`, `exact-output-execute.test.tsx`, `exact-output-network-fee.test.tsx`
    - 포크: `__tests__/fork/exact-output.fork.test.ts`
    - E2E: `e2e/exact-output.spec.ts`, `e2e/support/exact-output.ts`
- **수정**
  - `config/uniswap-v3.ts`: QuoterV2 `quoteExactOutputSingle`, SwapRouter02 `exactOutputSingle`과 `refundETH()` ABI를 추가합니다. 기존 항목은 그대로 둡니다.
  - `lib/swap-quote.ts`: 타입 `TradeType`, `ExactOutputQuoteRequest`, `TradeQuotePlan`을 추가합니다. 선택 필드 `V3SwapQuote.amountIn?`, `ZeroExSwapQuote.amountIn?`·`amountInMaximum?`를 더합니다. 함수 `planTradeQuote`, `selectExactOutputFeeTier`, `buildExactOutputSwapQuote`를 추가합니다. 기존 export는 바꾸지 않습니다.
  - `lib/read-swap-quote.ts`: `readExactOutputSwapQuote`를 추가합니다. `readSwapQuote`는 그대로 둡니다.
  - `lib/zerox-quote.ts`: `ZeroExBuyQuoteRequest`, `ZeroExAnyQuoteRequest`, `buildZeroExBuyQuoteRequest`를 추가하고, 쿼리 빌더와 파서가 두 방향을 받게 넓힙니다. `exact-in` 출력은 같습니다.
  - `lib/read-zerox-quote.ts`: 요청 타입을 union으로 넓힙니다(타입만).
  - `config/zerox-proxy.ts`·`lib/zerox-proxy.ts`: 허용 쿼리에 `buyAmount`를 넣고 sellAmount/buyAmount 정확히 하나를 검사합니다(AC-027).
  - `lib/swap-route.ts`: `selectExactOutputRoute`, `combineExactOutputRouteOutcomes`, `getExactOutputRouteAdvantageRaw`를 추가합니다. 실패 조합은 내부 공용 함수로 뽑되, 기존 export의 출력은 그대로입니다.
  - `lib/slippage.ts`: `getAmountInMaximum`(올림)을 추가합니다.
  - `lib/swap-input-state.ts`: `getExactOutputSwapInputState`, `getExactOutputRequiredAmount`를 추가합니다.
  - `lib/primary-button-state.ts`: `PrimaryButtonSourceParams`에 선택 필드 `exactOut?`를 추가합니다. `getPrimaryButtonState`는 그대로입니다.
  - `lib/swap-transaction.ts`: `buildExactOutputSingleParams`, `encodeExactOutputSingleCalldata`, `encodeRefundEthCalldata`, `buildExactOutputSwapTransactionRequest`를 추가합니다.
  - `lib/batch-calls.ts`: `buildExactOutputBatchCalls`를 추가합니다. approve 조립은 내부 공유 함수로 뽑고, `buildBatchCalls`의 출력은 바이트 단위로 같습니다.
  - `lib/network-fee.ts`: `NetworkFeeTxRequestParams`에 `{ kind: "swap"; tradeType: "exact-out" }` 변형을 추가하고 `getExactOutputNetworkFeeValueWei`를 추가합니다.
  - `providers/swap-form-provider.tsx`: 2절 "상태 관리"대로 바꿉니다.
  - `hooks/use-swap-quote-read.ts`·`hooks/use-zerox-quote-read.ts`: 방향별 입력 union을 받습니다. `exact-in` 키는 그대로이고 `exact-out` 키만 새로 둡니다.
  - `providers/swap-quote-provider.tsx`: 방향별 plan, 시그니처, 결합, 0x 가격 영향 입력을 바꿉니다.
  - `hooks/use-amount-out-minimum.ts`: `exact-out`이면 `null`을 돌려줍니다.
  - `hooks/use-network-fee-reads.ts`: `NetworkFeeEstimateInput.exactOutAmountRaw?`를 추가합니다. `exact-in` 키 배열은 그대로입니다.
  - `components/token-field.tsx`: 받는 칸 입력, `data-specified`, AC-031 포커스 선택, `exact-out` 보내는 칸 표시, USD 금액
  - `components/quote-details.tsx`: 최대 지불량 행, 방향별 행 구성, 환율 입력
  - `components/quote-route.tsx`: `exact-out`이면 덜 보내는 양을 `tokenIn` 단위로 표시합니다.
  - `components/route-panel.tsx`: `data-trade-type`을 두고, 다른 경로의 예상 보낼 양을 표시합니다.
  - `components/usd-value.tsx`: testId union에 `quote-amount-in-maximum-usd`를 추가합니다.
  - `components/primary-button.tsx`, `providers/swap-execution-provider.tsx`, `providers/network-fee-provider.tsx`: 2절대로 바꿉니다.
  - `__tests__/support/zerox-stub.ts`, `e2e/support/zerox-stub-server.ts`: buyAmount 요청의 응답을 추가합니다. `exact-in` 응답 본문은 그대로입니다.
  - `__tests__/swap/amount-input.test.tsx`: `[DoD-33]` case 하나만 AC-001 판정으로 대체합니다(AC-028).
  - 이전 Spec 10개(`token-amount-input`, `quote`, `slippage`, `approve-swap`, `native-eth`, `usd-price`, `network-fee`, `batch-calls`, `zerox-quote`, `route-panel`): AC-029 항목에 대체·한정 표기를 붙입니다.
  - `README.md`: 지원 범위 표의 스왑 행
- **이동·삭제**: 해당 없음
- **변경하지 않음**: `lib/zerox-transaction.ts`(최대 지불량을 비교 금액 인자로 넘기면 충분합니다), `providers/token-allowance-provider.tsx`(allowance 대상 선택 규칙이 같습니다), `lib/route-panel.ts`, `app/*`, `scripts/check-build-artifacts.ts`, `playwright.config.ts`, `vitest*.mts`

### 재사용 대상

- **입력 규칙**: `sanitizeAmountInput`, `parseAmountRaw`, `truncateAmountDecimals`, `formatTokenAmount`, `formatMaxAmount`(`lib/token-amount.ts`)
- **견적**: `resolveQuoteTokens`, `isZeroForOne`, `getPoolAddress`, `isLiquidityExhausted`, `calculatePriceImpactBps`(`amountIn`에 예상 보낼 양을 넣습니다), `isEthWethPair`, `withoutMulticallBatching`, `SWAP_QUOTE_MULTICALL_BATCH_SIZE`
- **0x**: `slippageBpsToPpm`, `getZeroExTokenAddress`, `isAllowedZeroExTarget`, `parseFills`, `parseRouteTokens`, `parseTransaction`, `getZeroExViaTokens`, `calculateZeroExPriceImpactBps`(`amountInRaw`에 0x `sellAmount`를 넣습니다)
- **실행**: `getApproveAmount`, `buildApproveRequest`, `buildZeroExApproveRequest`, `buildZeroExBatchCalls`(비교 금액은 최대 지불량), `encodeUnwrapWeth9Calldata`, `ADDRESS_THIS`, `getSwapDeadline`, `buildWrapRequest`·`buildUnwrapRequest`(금액은 지정 받는 금액), `buildZeroExNetworkFeeTxRequest`
- **판정**: `getPrimaryButtonState`(입력만 방향별로 만듭니다), `getNetworkFeeSeverity`, `isEthShortage`
- **화면**: `QuoteSkeleton`, `QuoteRow`, `InlineUsd`, `UsdValue`, `PanelFrame`
- **테스트**
  - 통합 지원: `wagmi-harness`, `rpc-balance-stub`, `rpc-fetch-stub`, `zerox-stub`(`hold`, `delay`, `respondWhen`, `zeroxReply.*`), `stub-eip1193`
  - 포크: `anvilRequest`, `proxyFetch`, snapshot 패턴
  - E2E: `openApp`, `selectToken`, `amountInput`, `warmUpSwapQuote`, `setZeroExStubRules`, `installFakeZeroExExecutor`, `expectedZeroExTransaction`

## 2. 구현 방법

### 연결 구조와 처리 흐름

#### 상태 관리 (지정 방향)

- **소유 위치**: `SwapFormProvider`의 `SwapFormState`에 `tradeType: TradeType`과 `amountOut: string`을 더합니다. 소유자는 이 provider 하나입니다.
  - 견적으로 채우는 값(예상 보낼 양, 최대 지불량)은 상태로 저장하지 않고 매 렌더 견적에서 파생합니다. 그래서 EC-02의 "이전 방향 견적 값을 남기지 않음"이 구조로 보장됩니다.
  - 불변식: `exact-in`이면 `amountOut === ""`, `exact-out`이면 `amountIn === ""`입니다. 따라서 `exact-in`에서는 기존 계약 필드 값이 이 기능 전과 같습니다(AC-028).
- **계약 확장**
  ```ts
  export type SwapFormValue = {
    chainId; tokenIn; tokenOut; amountIn: string; amountInRaw: bigint | null; // 기존
    tradeType: TradeType;          // "exact-in" | "exact-out"
    amountOut: string;             // 받는 칸 지정 문자열. exact-in이면 ""
    amountOutRaw: bigint | null;   // tokenOut decimals로 parse. 빈 값·"."·tokenOut 없음이면 null
  };
  // SwapFormActions에 추가
  setAmountOutInput: (input: string) => boolean;
  ```
- **동작별 상태 변화**
  - `setAmountInput`: `tradeType: "exact-in"`, `amountIn = sanitized`, `amountOut = ""`
  - `setAmountOutInput`: `tokenOut`이 없으면 반영하지 않습니다. 있으면 `sanitizeAmountInput(input, tokenOut.decimals)` 결과를 `amountOut`에 넣고 `tradeType: "exact-out"`, `amountIn = ""`입니다(AC-001·002).
  - 두 함수 모두 형식 검사에 걸리면 `false`를 돌려주고 상태를 바꾸지 않습니다. 값과 지정 방향이 그대로 남습니다(AC-031).
  - `selectToken` 맞바꿈과 `flipTokens`: 두 금액을 비우고 `exact-in`(AC-004)
  - 지정한 칸의 토큰 변경: 금액을 유지하고 새 decimals로 자릅니다. `exact-in`/in은 기존 동작 그대로, `exact-out`/out은 `amountOut`을 자릅니다.
  - 지정하지 않은 칸의 토큰 변경: 지정 금액과 방향은 그대로이고, 시그니처가 바뀌어 다시 견적합니다(AC-005).
  - `setMaxAmount`: `amountIn = max`, `exact-in`, `amountOut = ""`(AC-006)
  - `clearAmountInput`: 두 금액을 비우고 `exact-in`. 체인을 바꿀 때 쓰는 `defaultState`에도 `tradeType: "exact-in"`, `amountOut: ""`를 넣습니다(AC-007, F3 EC-13).
  - 초기 상태는 `exact-in`입니다(AC-002).
  - `sameFormValues`는 `tradeType`과 `amountOut`도 비교합니다. `exact-in`에서는 두 값이 늘 같아서 `userChangeCount`의 기존 증가 조건이 그대로입니다.

#### exact-in 무변경 보장 방식 (AC-028)

1. 공용 함수와 타입은 추가만 합니다. 기존 export의 시그니처와 반환값은 바꾸지 않고, 새 타입 필드는 선택 필드로만 둡니다. 테스트가 만드는 `V3SwapQuote` 리터럴 같은 코드가 그대로 컴파일되어야 하기 때문입니다.
2. 호출하는 쪽 맨 위에서 분기합니다. `tradeType === "exact-out"`이면 새 함수를 부르고, 아니면 기존 호출식을 글자 그대로 둡니다. 두 방향이 같이 쓰는 로직(실패 조합, approve 묶음)은 내부 함수로 뽑고, 기존 export의 출력은 기존 단위 테스트로 고정합니다.
3. V3·0x·수수료 추정의 쿼리 키와 견적 시그니처는 `exact-in`에서 지금과 같은 배열과 문자열입니다. `exact-out`만 `exact-out:` 접두 같은 다른 값을 씁니다.
4. `exact-in` 프록시 요청 URL의 쿼리 이름과 순서는 바이트 단위로 같습니다.
5. DOM 추가는 `token-field[data-specified]`와 `route-panel[data-trade-type]`뿐입니다. `exact-in`에서 `quote-skeleton` 개수, `role=alert`, 기존 data 속성 값은 같습니다.
   - AC-031의 포커스 선택은 지정하지 않은 칸에만 적용합니다. `exact-in`의 보내는 칸은 지금처럼 선택하지 않습니다.
   - `exact-in`에서 받는 칸에 포커스하면 값이 선택되는 것은 AC-001·031이 새로 정한 동작입니다.
6. 전체 회귀 테스트와 `git diff f19ed7e -- __tests__ e2e` 범위 대조로 확인합니다.

#### V3 exactOutput 견적과 티어 선택 (AC-008, AC-016, EC-01)

- **`planTradeQuote({ chainId, tokenIn, tokenOut, tradeType, amountInRaw, amountOutRaw })`**
  - `exact-in`이면 `planSwapQuote`에 그대로 위임합니다.
  - `exact-out`에서 토큰이 없거나 `amountOutRaw`가 null 또는 0이면 `idle`(AC-018)입니다.
  - ETH↔WETH이면 `{ status: "wrap", amountOut: amountOutRaw }`(AC-026)입니다.
  - 그 밖에는 `{ status: "quote-exact-out", request: { chainId, tokenIn, tokenOut(WETH 치환), amountOut, zeroForOne } }`입니다.
- **`readExactOutputSwapQuote`**: slot0 4개와 `quoteExactOutputSingle({tokenIn, tokenOut, amount, fee, sqrtPriceLimitX96: 0})` 4개를 aggregate3 한 번으로 묶습니다. 하위 호출 실패 판정은 `isSubcallFailure`의 functionName 범위를 넓혀 재사용하고, 결과는 `(amountIn, sqrtPriceX96After, …)`입니다.
- **`selectExactOutputFeeTier`**
  - 후보에서 뺄 티어: revert, `amountIn ≤ 0`, `isLiquidityExhausted`. QuoterV2는 limit 0에서 지정량을 채우지 못하면 revert하므로 유동성 부족은 대부분 revert로 걸러집니다.
  - 고르는 규칙: `amountIn`이 가장 작은 티어입니다. `FEE_TIERS`를 오름차순으로 돌며 더 작을 때만 교체하므로 동률이면 낮은 수수료 티어가 남습니다.
  - 후보가 없으면 `no-route`입니다.
- **`buildExactOutputSwapQuote`**: `{ amountIn, amountOut: request.amountOut, fee, priceImpactBps: calculatePriceImpactBps({ amountIn, amountOut: 지정 금액, sqrtPriceX96, fee }) }`입니다. 고른 티어의 slot0이 실패하면 throw하고 견적은 `error`가 됩니다.

#### 0x buyAmount 요청과 파싱 (AC-009, AC-027, §4.2, EC-05)

- **요청**: `buildZeroExBuyQuoteRequest({ chainId, tokenIn, tokenOut, amountOutRaw, slippageBps, taker })`는 `{ tradeType: "exact-out", endpoint: taker ? "quote" : "price", sellToken, buyToken, buyAmount, slippagePpm, taker }`를 만듭니다. 쿼리 빌더는 `exact-out`이면 sellAmount 대신 `buyAmount`를 싣습니다.
- **`exact-out` 파싱**
  - 유동성, 토큰, 허용 목록(EC-7), `transaction`(EC-26) 검사는 같습니다.
  - 금액 일치는 응답 `buyAmount`가 요청 `buyAmount`와 같은지로 봅니다.
  - `sellAmount`와 `maxSellAmount`는 0보다 큰 정수 문자열이어야 하고 `maxSellAmount ≥ sellAmount`여야 합니다. 어긋나면 `invalid`입니다.
  - 결과 quote는 `amountOut = buyAmount`, `amountIn = sellAmount`, `amountInMaximum = maxSellAmount`입니다.
  - `minBuyAmount`는 읽지 않고 `buyAmount`로 채웁니다. 받는 양이 고정이고 `exact-out`에서는 표시와 판정에 쓰지 않기 때문입니다.
- **프록시**: `pickAllowedQuery`에 `buyAmount`를 넣습니다. `isValidQuery`는 sellAmount와 buyAmount 중 정확히 하나가 있고 그 값이 `POSITIVE_INTEGER_PATTERN`에 맞는지 봅니다. 나머지 판정 순서는 같습니다.

#### 견적 provider 분기 (AC-010~012, EC-02·03)

- **시그니처**: `exact-in`은 지금과 같습니다. `exact-out`은 `${chain}:${in}:${out}:exact-out:${amountOut}`입니다. 방향, 지정 금액, 토큰, 계정이 바뀌면 revision이 오르고 즉시 `loading`입니다. 이전 응답은 다른 키에만 남습니다(EC-02).
- **V3 읽기 훅**: 입력은 `{ tradeType?: "exact-in"; request: SwapQuoteRequest } | { tradeType: "exact-out"; request: ExactOutputQuoteRequest }`입니다. queryFn은 방향에 맞는 reader를 부르고, `exact-out` 키 끝은 `["exact-out", amountOut]`입니다.
- **0x 읽기 훅**: `exact-out` 입력은 `amountOutRaw`를 받고, 키의 sellAmount 자리에 `buy:${buyAmount}`를 둡니다. 주기, 포커스, 복원 규칙은 같습니다(AC-012).
- **0x 가격 영향**: `exact-out`이면 `amountInRaw`로 `zeroExData.quote.amountIn`을 넘깁니다(AC-016).
- **결합**: `exact-out`이면 `combineExactOutputRouteOutcomes({ v3, zeroEx, slippageBps, allowances })`입니다.
  - 선택(AC-010): 예상 보낼 양이 적은 쪽, 같으면 V3입니다.
  - 우대(AC-011): 한쪽만 `allowance ≥ 그 경로 최대 지불량`이고 `(approved.amountIn − other.amountIn) × 10000 ≤ approved.amountIn × 10`이면 승인된 경로를 고릅니다. 최대 지불량은 V3가 `getAmountInMaximum(v3.amountIn, slippageBps)`, 0x가 `amountInMaximum`입니다.
  - `advantageRaw`: 다른 경로 `amountIn` − 선택 경로 `amountIn`(AC-015)
  - 실패 조합은 공용 내부 함수를 씁니다(EC-01, F13 EC-8~12).
  - 다음 분기는 그대로입니다: 복원 중, 슬리피지만 바뀐 V3 선택 유지(EC-03), allowance 대기, 0x 단가 대기.
  - 슬리피지만 바뀌면, V3 선택이면 `success`를 유지하고 최대 지불량은 훅이 즉시 다시 계산합니다. 0x 선택이면 시그니처가 바뀌어 `loading`입니다.
- **wrap**: `wrapState.amountOut = amountOutRaw`이고 0x는 요청하지 않습니다(AC-026).
- **최대 지불량 훅**: `useAmountInMaximum()`은 `exact-out`이고 견적이 `success`일 때만 값이 있습니다.
  - 0x: `quote.amountInMaximum`
  - V3: `getAmountInMaximum(quote.amountIn, slippageBps)`, 계산식은 `ceil(x × (10000 + bps) / 10000)`(AC-013)
  - `useAmountOutMinimum()`은 `exact-out`이면 `null`입니다. 그래서 최소 수령량 행이 없고 `amount-too-small`도 판정하지 않습니다(AC-029).

#### 최대 지불량과 하위 소비처

- **잔액 비교 금액**: `getExactOutputRequiredAmount({ quote, tokenIn, amountInMaximum, amountOutRaw })`
  - `wrap`이면 `amountOutRaw`(AC-026)
  - `success`이면 `max(amountInMaximum, ETH를 보내고 0x이며 transaction이 있으면 transaction.value, 아니면 0)`(AC-019)
  - 그 밖이면 `null`(EC-09)
- **입력 상태**: `getExactOutputSwapInputState`의 판정 순서는 select-token → enter-amount(`amountOutRaw`가 null 또는 0, AC-018) → insufficient-balance(`required !== null && balance !== null && required > balance`, EC-04) → input-valid입니다.
- **주 버튼**: `getPrimaryButtonStateParams({..., exactOut?: { amountOutRaw, amountInMaximum } })`에 `exactOut`이 있으면 다음 값으로 판정 입력을 만듭니다. `getPrimaryButtonState`는 바꾸지 않고, 세 호출처가 같은 인자를 넘깁니다.
  - `inputState`: 위 함수 결과
  - `amountOutMinimum: null`
  - `amountInRaw`: wrap이면 `amountOutRaw`, 그 밖이면 `amountInMaximum`. allowance 비교 금액이 됩니다(AC-020).
- **승인**: approve와 batch의 `getApproveAmount` 비교 금액은 최대 지불량입니다. V3는 `buildApproveRequest`에, 0x는 `buildZeroExApproveRequest`·`buildZeroExBatchCalls`의 `amountInRaw` 인자로 넘깁니다(AC-020).
- **수수료 valueWei**: `getExactOutputNetworkFeeValueWei`가 다음 값을 돌려줍니다. 매 렌더에 다시 계산해 `isEthShortage`에 넣습니다.
  - V3 ETH 보내기 swap: `amountInMaximum`
  - 0x ETH 보내기 swap: `transaction.value`, 없으면 `maxSellAmount`
  - wrap: `amountOutRaw`
  - 그 밖: 0
  - `maxSellAmount` 대체값(`/quote` 응답 전, 미연결 `/price`)은 실제로는 도달하지 않습니다. 미연결이면 주 버튼이 `disconnected`라 수수료 kind가 `null`이고, 연결 상태의 0x 견적은 `transaction`이 있어야 파싱을 통과하기 때문입니다. Spec 문면대로 대체값으로만 구현합니다.
- **DoD-35·36 재추정 키**
  - `exact-out`의 `NetworkFeeEstimateInput`은 `amountInRaw` 자리에 `amountOutRaw`(wrap deposit 금액과 같은 값)를 넣고 `exactOutAmountRaw`를 둡니다.
  - 키의 금액 칸은 `exact-out:${amountOutRaw}`입니다. `exact-in`은 `amountInRaw.toString()` 그대로입니다.
  - 최대 지불량, 예상 보낼 양, 0x transaction은 키에 넣지 않고 `latestRef`로 추정 시점에 읽습니다. 그래서 15초 갱신으로 최대 지불량만 바뀌면 다시 추정하지 않습니다.
  - approve 금액(0 또는 max)은 기존처럼 키에 있습니다.
- **수수료 비율**: 예상 보낼 양 기준입니다. success이면 `quote.amountIn`, wrap이면 `amountOutRaw`입니다(AC-017). kind 판정의 `amountInRaw !== null` 조건도 방향별 실효 금액으로 바꿉니다.

#### 실행 트랜잭션 구성 (AC-021~026, EC-06·07·08)

- **V3**: `buildExactOutputSwapTransactionRequest({ chainId, tokenIn, tokenOut, fee, account, amountOut, amountInMaximum, deadline })`
  - `params = { tokenIn, tokenOut(WETH 치환), fee, recipient: ETH 받기면 ADDRESS_THIS 아니면 account, amountOut, amountInMaximum, sqrtPriceLimitX96: 0 }`, `calls = [exactOutputSingle(params)]`
  - ETH 보내기: `refundETH()`를 붙이고 `value = amountInMaximum`(AC-022)
  - ETH 받기: `unwrapWETH9(amountOut, account)`를 붙입니다(AC-023).
  - 그 밖: value 없음
  - `to`는 SwapRouter02이고 `multicall(deadline, calls)`로 보냅니다.
- **batch**: `buildExactOutputBatchCalls`는 approve 묶음(비교 금액 `amountInMaximum`)과 위 swap입니다(AC-025).
- **0x**: transaction을 그대로 보내고 `refundETH`는 붙이지 않습니다(AC-024, EC-08).
- **wrap·unwrap**: `buildWrapRequest`·`buildUnwrapRequest({ amountInRaw: amountOutRaw })`(AC-026)
- **실행 provider**: `latest` 스냅숏에 `tradeType`, `amountOutRaw`, `amountInMaximum`을 더합니다.
  - 클릭 시점 값으로 조립하고 deadline만 전송 직전에 정합니다(EC-07).
  - `exact-out` 가드는 `amountOutRaw`와 `amountInMaximum`이 null이 아닌지 보고, `exact-in` 가드는 그대로입니다.
  - revert는 기존 F6 실패 경로를 탑니다. `clearAmountInput`을 부르지 않으므로 입력과 방향이 유지됩니다(EC-06).

#### 표시와 DOM (AC-002·003·013~017·031)

- **`token-field` 공통**: `const specified = side === "in" ? tradeType === "exact-in" : tradeType === "exact-out"`, `data-specified={String(specified)}`
- **받는 칸**
  - `readOnly`와 `tabIndex`를 없애고, 입력 속성(`inputMode="decimal"` 등)은 보내는 칸과 같게 둡니다.
  - `disabled={tokenOut === null}`, `onChange`는 `setAmountOutInput`, placeholder는 `"0"`입니다.
  - `exact-out`: 값은 `amountOut`, `data-amount-out-raw`는 `amountOutRaw`입니다.
  - `exact-in`: 값, raw, 스켈레톤이 지금과 같습니다.
- **보내는 칸**
  - `exact-out`: 값은 `formatTokenAmount(추정 보낼 양)`입니다(success면 `quote.amountIn`, wrap이면 `amountOutRaw`). `data-amount-in-raw`를 둡니다. loading이면 placeholder `""`와 `QuoteSkeleton`, idle·no-route·error이면 빈 값입니다. `onChange`는 `setAmountInput`이고, 입력하면 방향이 바뀝니다.
  - `exact-in`: 지금과 같습니다.
- **AC-031 포커스 선택**
  - `onFocus`에서 `specified`가 거짓일 때만 `event.currentTarget.select()`를 부릅니다. 지정한 칸은 지금 보내는 칸처럼 선택하지 않습니다.
  - 마우스로 포커스할 때 첫 `mouseup`이 선택을 caret으로 바꾸지 않도록, 포커스 직후 한 번만 `mouseup`의 기본 동작을 막습니다(ref 플래그). 키보드 포커스는 `select()`만으로 충분합니다.
  - 선택 상태에서 입력하면 브라우저가 표시값 전체를 바꾼 문자열을 `onChange`로 넘깁니다. 선택을 풀고 일부를 고치면 고친 문자열 전체가 넘어옵니다. 어느 경우든 기존 입력 규칙(`sanitizeAmountInput`, 쉼표는 소수점)으로 판정합니다.
  - 포커스 중 표시(결정 9, 2026-12-11): `token-field`에 포커스 여부 상태를 둡니다. 지정하지 않은 칸이 포커스 중이면 값은 `formatTokenAmount(...)`에서 천 단위 쉼표만 뺀 문자열이고, 견적이 갱신돼도 같은 규칙으로 다시 계산합니다. blur하면 원래 `formatTokenAmount` 표기로 돌아갑니다. 포커스로 값이 바뀐 뒤에 선택해야 하므로, 전체 선택은 값이 바뀐 렌더 직후(`useLayoutEffect`)에 한 번 수행합니다. raw 속성과 지정 방향은 건드리지 않습니다.
  - 반영되면 그 칸이 지정 칸이 됩니다. 반영되지 않으면 상태가 그대로이고, 제어 컴포넌트라 표시값도 이전 견적 표기(포커스 중이면 쉼표 없는 표기)로 남습니다.
  - 새 DOM 속성은 두지 않습니다.
- **USD**: 보내는 칸은 `exact-out`이면 추정 보낼 양, 받는 칸은 `amountOutRaw`입니다(AC-017).
- **`quote-details` (`exact-out`)**
  - 환율 입력은 `amountIn = quote.amountIn`, 예상 수령량 행 raw는 지정 금액입니다.
  - 최대 지불량 행: `QuoteRow label="최대 지불량" data-testid="quote-amount-in-maximum" data-amount-in-maximum-raw`, 값은 `tokenIn` 단위입니다. USD는 `InlineUsd testId="quote-amount-in-maximum-usd"`에 보내는 칸 단가로 표시하고, loading이면 스켈레톤입니다.
  - 최소 수령량 행은 렌더링하지 않습니다.
- **`quote-route`**: `exact-out`이면 `tokenIn` 단위로 "X SYM 덜 보냄", 음수면 "승인된 경로로 X SYM 더 보냄"입니다. `data-advantage-raw`는 provider 값을 씁니다.
- **`route-panel`**: `PanelFrame`에 `data-trade-type`을 모든 상태에서 둡니다. `AlternativeArea` 금액은 `exact-out`이면 다른 경로의 `amountIn`을 `tokenIn` 단위로 표시합니다.

#### 오류와 비동기 처리

- 새 타이머, 재시도, 요청 종류는 없습니다. 디바운스, revision, `gcTime 0`, `retry false`, 포커스 리스너는 기존 훅 그대로입니다.
- 0x 파싱 실패는 `unavailable`이 되어 기존 조합 규칙을 따릅니다(EC-05).
- V3 exactOutput 요청 자체가 실패하면 throw하고 견적은 `error`입니다.

### 적용 패턴과 기술 선택

- **따를 기존 패턴**
  - context는 `null`/`undefined` 기본값과 throw, export는 named, 파일명은 kebab-case입니다.
  - 숫자와 주소는 `font-mono tabular-nums`, 색은 의미 토큰만 씁니다(`docs/design/README.md`).
  - 견적 중에는 `QuoteSkeleton`(`motion-safe:animate-pulse`)을 씁니다. 지정한 칸은 사용자 입력과 같은 전경색, 견적으로 채운 칸은 지금 받는 칸처럼 `text-primary`입니다.
  - 새 경고색, `role="alert"`, `aria-live`는 두지 않습니다.
  - 순수 함수는 bigint와 교차곱으로 계산합니다(`lib/swap-route.ts`).
  - Spec 대체 표기는 `docs/specs/zerox-quote.md` DoD-15·EC-13의 "→ route-panel AC-017로 대체: …" 형식을 따릅니다.
- **기술 선택**
  - 견적 결과 타입은 선택 필드(`amountIn?`, `amountInMaximum?`)로 넓힙니다. typecheck가 테스트까지 검사하므로, 기존 리터럴과 접근식이 깨지지 않게 하려는 것입니다.
  - 0x 요청 타입은 새 타입을 만들고 union으로 넓힙니다. `buildZeroExQuoteRequest`의 반환 타입은 그대로입니다.
  - AC-031 선택은 네이티브 `select()`와 한 번만 막는 `mouseup` 처리로 하고, 라이브러리를 쓰지 않습니다.
- **재사용 기반과 의존성**: 패키지와 설정 추가는 없습니다. ABI는 배포된 컨트랙트 인터페이스(IQuoterV2, IV3SwapRouter, IPeripheryPayments)에서 출처 주석과 함께 옮깁니다. selector가 맞는지는 포크 테스트의 실제 호출이 확인합니다.

## 3. 검증 방법

### 구현 단계 검증

상세 case는 Test Design에서 정합니다. 판정은 testid·role과 data 속성으로 합니다.

- **단위**
  - `exact-output-quote`: plan, 티어 선택(최소값, 동률, revert·0·소진, 후보 없음), 가격 영향 입력, slot0 실패
  - `zerox-exact-output`: 요청과 쿼리, 정상 파싱, EC-05 다섯 표본, EC-6·7·26 불변
  - `exact-output-route`: 선택 동률, 우대 10bps 경계, 최대 지불량 기준 allowance, advantage 부호, 실패 조합, 올림
  - `exact-output-button-state`: 판정 순서, EC-04, EC-09, ETH 0x `transaction.value`, wrap, allowance 비교 금액, amount-too-small 미판정
  - `exact-output-transaction`: calldata 디코드, refundETH와 unwrapWETH9 위치, value, batch 순서와 0 초기화, 수수료 요청이 전송 요청과 같음, valueWei 표
- **라우트**: `zerox-proxy-exact-output`. buyAmount 전달, 둘 다 있음과 둘 다 없음은 400, buyAmount 형식 오류는 400, 판정 순서
- **통합**(실제 Provider와 화면, mock 커넥터, fetch URL 스텁, `vi.mock` 금지)
  - input: AC-001~007, AC-031, EC-02
  - quote: AC-003·008~017, EC-01·02·03·05
  - button: AC-018~020·026, EC-04·09
  - execute: AC-007·021~026, EC-06·07·08
  - network-fee: AC-017 비율, AC-025, DoD-35·36 대응
- **AC-031 통합 판정**
  - 지정하지 않은 칸을 `focus()`한 뒤 `selectionStart === 0`이고 `selectionEnd === value.length`인지 봅니다.
  - 선택 상태의 입력은 전체 교체 문자열로 `change`를 일으키고, 칸 값, `data-specified`, 반대 칸 raw가 바뀌는지 봅니다.
  - 일부를 고친 문자열(예: `0.5123` → `0.512`)은 반영되고 방향이 바뀌어야 합니다. 규칙 위반 문자열(쉼표가 섞여 소수점이 둘이 되는 표본, 문자)은 값과 `data-specified`가 그대로여야 합니다.
  - 포커스 중 표시: 천 단위 쉼표가 있는 견적 값에 포커스하면 값이 쉼표 없는 문자열이고, 포커스 중 견적 갱신 뒤에도 쉼표가 없으며, 입력 없이 blur하면 쉼표 표기로 돌아오는지 봅니다. 쉼표 없는 값 끝에 숫자를 덧붙이면 의도한 금액(예: `2500` → `25000`)으로 반영되는지 봅니다.
  - 지정한 칸에 포커스하면 선택이 없습니다(selection 길이 0 또는 caret).
  - 이 판정은 jsdom의 selection API로 합니다. 실제 마우스 클릭의 `mouseup` 처리는 E2E 권장 case 1건으로 봅니다.
- **포크** `exact-output.fork.test.ts`: QuoterV2 `quoteExactOutputSingle`(AC-008), ERC-20 exactOutputSingle의 받는 양과 지불량 상한(AC-021), ETH 보내기 refundETH(ETH 감소량 = 실제 지불량 + 가스, 라우터 잔액 0, AC-022), ETH 받기 unwrapWETH9(AC-023), 최대 지불량을 낮춘 표본의 revert(EC-06). 요청은 제품 함수로 조립합니다.
- **E2E** `exact-output.spec.ts`
  - V3 받는 금액 지정 스왑과 잔액 증가량
  - 0x 스텁 buyAmount 상류 쿼리와 transaction 그대로 전송(AC-024)
  - (권장) 견적으로 채운 칸을 마우스로 클릭하면 값 전체가 선택되고, 한 글자 입력으로 교체되어 그 칸이 지정 칸이 됨(AC-031)

**AC 연결표**

| AC/EC | 검증 |
|---|---|
| AC-001 | 통합 input, DoD-33 대체 case, E2E |
| AC-002 | 통합 input, E2E |
| AC-003 | 통합 quote, E2E |
| AC-004·005·006 | 통합 input |
| AC-007 | 통합 execute(스왑·wrap·batch 성공), 통합 input(체인 변경) |
| AC-008 | 단위, 통합 quote(디코드한 quoteExactOutputSingle 인자), 포크 |
| AC-009 | 단위, 통합 quote, E2E(상류 쿼리) |
| AC-010·011 | 단위, 통합 quote·button |
| AC-012 | 통합 quote(15초, 숨김, 포커스, 복원, 실패 조합 표본) |
| AC-013·014·015·016 | 단위, 통합 quote |
| AC-017 | 통합 quote(USD), 통합 network-fee(비율) |
| AC-018·019·020 | 단위, 통합 button(AC-020 approve 디코드는 execute) |
| AC-021·022·023 | 단위, 통합 execute, 포크 |
| AC-024 | 통합 execute, E2E |
| AC-025 | 단위, 통합 execute(batch, tx 상태), 통합 network-fee |
| AC-026 | 단위, 통합 button·execute |
| AC-027 | 라우트 |
| AC-028 | 전체 회귀, diff 범위 대조 |
| AC-029 | 문서 표기 코드 대조, 각 대응 AC의 검증 |
| AC-030 | 후속 수동 |
| AC-031 | 통합 input(포커스 뒤 selectionStart/End, 입력 결과), E2E 선택 |
| EC-01·02·03·05 | 통합 quote(EC-05는 단위도) |
| EC-04·09 | 단위, 통합 button |
| EC-06 | 포크, 통합 execute |
| EC-07 | 통합 execute |
| EC-08 | 통합 execute, AC-030 수동 |

- **프로젝트 규칙과의 관계**: 환율과 경로 요약 문구는 data 속성 판정과 함께만 봅니다. 색과 칸 전경색은 spec-check 코드 대조로 넘깁니다.

### 후속 Test 검증

- **AC-030(EC-08)**: 배포 후 실제 0x API로 수동 확인합니다.
  - 실행: ETH 보내기 0x `exact-out` 스왑 1회, ERC-20 보내기 0x `exact-out` 스왑 1회
  - 확인할 것:
    - 받는 토큰 증가량 = 지정 금액
    - ETH 감소량에서 가스비를 뺀 값 ≤ `maxSellAmount`
    - `transaction.value` > 실제 지불량이면 같은 트랜잭션에서 차액이 계정으로 돌아왔는지(탐색기 internal tx)
  - 결과는 세션 인계와 Test 기록에 남깁니다.
  - 배정 이유: Spec §2와 F13 정책상 실제 0x를 부르는 자동 테스트가 없고, E2E 가짜 실행기는 `msg.value == sellAmount`를 요구해서 남은 ETH 반환을 재현하지 못합니다.
  - 실행 조건: production 배포, `ZEROX_API_KEY`, 소액 메인넷 자금

### 회귀 확인

- **깨질 것으로 예상하는 기존 테스트**: `__tests__/swap/amount-input.test.tsx`의 "[DoD-33] 받는 칸 금액 칸은 사용자 입력을 받지 않는다" 하나입니다(266~289행, `readOnly` 판정). Phase 4 화면 Task 뒤에 실패하고, AC-001 판정으로 대체합니다. 이름의 `[DoD-33]`은 지우고 `@spec`은 exact-output AC-001·AC-028로 바꿉니다. AC-028이 허용하는 유일한 기존 테스트 수정입니다.
- **스텁 지원 파일 해석(2026-12-09 사용자 결정)**: `__tests__/support/zerox-stub.ts`와 `e2e/support/zerox-stub-server.ts`에 buyAmount 응답만 추가하는 것은 AC-028의 "기존 자동 테스트 수정"에 해당하지 않습니다. 조건은 `exact-in` 응답 본문이 그대로이고 기존 옵션과 규칙의 의미가 같은 것입니다. route-panel의 스텁 옵션 추가와 같은 경우입니다. 이 조건은 diff 대조와 기존 0x 테스트 통과로 확인합니다.
- **영향 경계(수정 없이 통과해야 하는 기존 테스트)**
  - `quote-skeleton` 개수 판정(`quote-read.test.tsx:175`, `slippage-quote.test.tsx:168`, `quote-display.test.tsx:124`)
  - `__tests__/api/zerox-proxy.test.ts`의 "허용 쿼리 5개 외 없음"
  - `swap-route`, `swap-quote`, `zerox-quote`, `native-eth-button-state`, `network-fee`, `route-panel` 단위 테스트
  - 기존 export를 import하는 포크 테스트
  - `zerox-quote-read`, `zerox-route-display`, `route-panel-*`
  - `eth_estimateGas` 횟수 판정(`network-fee-estimate`, `network-fee-refresh`, `batch-network-fee`)
  - `swap-form-state`, `token-select`, `balances`(alert 0건), `usd-price-*`, E2E 전체
- **확인 방법**: 공식 명령 전체를 실행하고, `git diff f19ed7e -- __tests__ e2e`에 새 파일, 두 스텁 지원 파일의 추가, DoD-33 case만 있는지 대조합니다.

### 외부 의존성 경계

- 0x: 단위와 통합은 `zerox-stub` fetch 스텁, E2E는 상류 스텁 서버와 가짜 실행기, 실제 0x는 AC-030 수동 확인
- V3 exactOutput 견적과 실행, refundETH, unwrapWETH9: anvil Ethereum 포크(`FORK_BLOCK_NUMBER`)
- 지갑: mock 커넥터와 `stub-eip1193`
- RPC: 통합은 `rpc-fetch-stub`·`rpc-balance-stub`, 포크와 E2E는 프록시를 거친 anvil
- AC-031 선택: 통합은 jsdom selection API, 실제 클릭은 Playwright chromium

### 실행 방법

작업 디렉터리는 `apps/swap`입니다.

- `bun run format:check`, `bun run lint`, `bun run typecheck`, `bun run test`, `bun run build`
- `bun run test:fork`, `bun run test:e2e`: `ETH_MAINNET_RPC_URL`(환경 변수 또는 `.env.local`), `anvil`, Playwright chromium, 빈 포트(8546·8547·8548·3100)가 필요합니다.
- `bun run check:build`는 `test:e2e`가 끝난 뒤 단독으로 실행합니다.
- 테스트 골격의 `it.todo`는 oxlint `vitest(warn-todo)` 오류로 잡힙니다. 그래서 Phase 2~4 Task의 lint 인계는 그 Task가 쓴 파일 범위로 판정하고, 전체 `bun run lint` 0건은 Phase 5 구체화 뒤 Phase 6에서 확인합니다.

## 4. 구현 순서 (Tasks)

### Phase 1. 공통 기반, 테스트 지원, 문서

- **거래 방향 타입과 컨트랙트 ABI**
  - 범위: `lib/swap-quote.ts`에 타입만 추가하고(`TradeType`, `ExactOutputQuoteRequest`, `TradeQuotePlan`, `V3SwapQuote.amountIn?`, `ZeroExSwapQuote.amountIn?`·`amountInMaximum?`), `config/uniswap-v3.ts`의 `quoterV2Abi`에 `quoteExactOutputSingle`, `swapRouter02Abi`에 `exactOutputSingle`·`refundETH`를 추가합니다. 동작 변경은 없습니다.
  - 인계 결과: typecheck에 새 오류가 없고 `bun run test` 전체가 통과합니다. 자기 파일의 lint·format 오류는 0건입니다.
  - 경계: 이 두 파일은 Phase 2 "V3 받는 금액 지정 견적"이 이어서 씁니다(순차).
- **이전 Spec 대체·한정 표기**
  - 범위: AC-029 목록의 각 항목 끝에 "→ exact-output AC-0xx로 한정: `exact-in`에만 적용하고 `exact-out`은 …" 또는 "→ … 대체: …"를 붙이고 각 문서의 최종 갱신일을 바꿉니다. 상태는 바꾸지 않습니다.
    - `token-amount-input.md`: DoD-33(대체), DoD-37, EC-25~27
    - `quote.md`: DoD-11·14·15·31
    - `slippage.md`: DoD-24
    - `approve-swap.md`: DoD-8·10·11, EC-12·16
    - `native-eth.md`: 비목표 35행(대체), DoD-3·6·8·21·22
    - `usd-price.md`: DoD-16
    - `network-fee.md`: DoD-24·30·31·35·36, EC-23
    - `batch-calls.md`: DoD-8
    - `zerox-quote.md`: 비목표 19행(해소), DoD-2·9·14, EC-15, §4.1
    - `route-panel.md`: AC-004·015
  - 인계 결과: AC-029 목록의 모든 항목에 표기가 하나씩 있고(코드 대조) `format:check`가 통과합니다.
  - 경계: `docs/specs/`는 이 Task만 씁니다(`exact-output.md` 제외).
- **README 지원 범위 갱신**
  - 범위: `README.md` 지원 범위 표의 "스왑" 행만 바꿉니다. 경로(Uniswap V3 단일 홉과 0x)와 금액 지정 방식(보내는 금액 지정 exactInput, 받는 금액 지정 exactOutput), ETH ↔ WETH 전환을 함께 적습니다. 한계 절은 만들지 않고, 다른 절도 바꾸지 않습니다(2026-12-09 사용자 결정).
  - 인계 결과: 스왑 행이 Spec 범위(V3 단일 홉, 0x, 두 방향, ETH↔WETH)와 맞고 diff가 그 행 하나이며 `format:check`가 통과합니다.
  - 경계: `README.md`만 씁니다.
- **테스트 지원: 0x 스텁 받는 금액 지정 응답**
  - 범위:
    - `__tests__/support/zerox-stub.ts`: 쿼리에 `buyAmount`가 있으면 그 값을 그대로 돌려줍니다. `sellAmount` 옵션 값과 `maxSellAmount` 옵션(생략하면 sellAmount, `null`이면 필드 없음)을 넣습니다.
    - `e2e/support/zerox-stub-server.ts`: 규칙에 선택 필드 `sellAmount`·`maxSellAmount`를 추가해 buyAmount 요청에 씁니다. `fakeSwap` value는 sellAmount입니다.
    - 두 파일 모두 `exact-in` 응답은 필드 하나도 바꾸지 않습니다.
  - 인계 결과: 기존 `zerox-*`·`route-panel-*` 통합 테스트와 `e2e/zerox-quote.spec.ts`가 통과하고 자기 파일의 tsc·oxlint 오류가 0건입니다.
  - 경계: 이 두 지원 파일은 이 Task만 씁니다.

### Phase 2. 순수 로직과 입력 상태 (병렬)

- **V3 받는 금액 지정 견적**
  - 범위: `lib/swap-quote.ts`(`planTradeQuote`, `selectExactOutputFeeTier`, `buildExactOutputSwapQuote`), `lib/read-swap-quote.ts`(`readExactOutputSwapQuote`). 기존 함수는 바꾸지 않습니다. 테스트 구체화는 `__tests__/lib/exact-output-quote.test.ts`입니다.
  - 인계 결과: 새 단위 테스트(AC-008·016·018·026 plan)와 기존 `swap-quote.test.ts`가 통과하고 typecheck·lint가 통과합니다.
  - 선행: Phase 1 "거래 방향 타입과 컨트랙트 ABI"
  - 경계: 위 두 lib 파일과 테스트 하나만 씁니다.
- **0x buyAmount 요청·파싱과 프록시 허용 쿼리**
  - 범위: `lib/zerox-quote.ts`, `lib/read-zerox-quote.ts`(타입), `config/zerox-proxy.ts`, `lib/zerox-proxy.ts`. 테스트 구체화는 `__tests__/lib/zerox-exact-output.test.ts`, `__tests__/api/zerox-proxy-exact-output.test.ts`입니다.
  - 인계 결과: 새 테스트(AC-009·027, EC-05)와 기존 `zerox-quote.test.ts`·`zerox-proxy.test.ts`가 수정 없이 통과합니다.
  - 선행: Phase 1 "거래 방향 타입과 컨트랙트 ABI"
  - 경계: 위 네 파일과 테스트 둘만 씁니다.
- **경로 선택, 최대 지불량, 주 버튼 판정**
  - 범위: `lib/swap-route.ts`, `lib/slippage.ts`, `lib/swap-input-state.ts`, `lib/primary-button-state.ts`(`exactOut?`). 테스트 구체화는 `__tests__/lib/exact-output-route.test.ts`, `__tests__/lib/exact-output-button-state.test.ts`입니다.
  - 인계 결과: 새 테스트(AC-010·011·013·015·018~020, EC-04·09)와 기존 `swap-route`, `slippage`, `swap-input-state`, `native-eth-button-state` 테스트가 통과합니다.
  - 선행: Phase 1 "거래 방향 타입과 컨트랙트 ABI"
  - 경계: 위 네 lib 파일과 테스트 둘만 씁니다.
- **받는 금액 지정 트랜잭션 조립**
  - 범위: `lib/swap-transaction.ts`, `lib/batch-calls.ts`, `lib/network-fee.ts`. 테스트 구체화는 `__tests__/lib/exact-output-transaction.test.ts`입니다.
  - 인계 결과: 새 테스트(AC-020~023·025·026 조립)와 기존 `network-fee.test.ts`가 통과합니다. `buildBatchCalls`·`buildSwapTransactionRequest`의 출력은 바뀌지 않습니다.
  - 선행: Phase 1 "거래 방향 타입과 컨트랙트 ABI"
  - 경계: 위 세 lib 파일과 테스트 하나만 씁니다.
- **입력 상태와 지정 방향**
  - 범위: `providers/swap-form-provider.tsx`(2절 "상태 관리". 반영하지 않는 입력은 `false`를 돌려주고 상태를 유지합니다).
  - 인계 결과: typecheck가 통과하고 `swap-form-state`, `amount-input`, `token-select`, `balances` 테스트가 수정 없이 통과합니다.
  - 선행: Phase 1 "거래 방향 타입과 컨트랙트 ABI"
  - 경계: 이 파일만 씁니다.

### Phase 3. 견적 상태 연결

- **견적 읽기와 provider 방향 분기**
  - 범위: `hooks/use-swap-quote-read.ts`, `hooks/use-zerox-quote-read.ts`, `providers/swap-quote-provider.tsx`, `hooks/use-amount-in-maximum.ts`(신규), `hooks/use-amount-out-minimum.ts`. 기존 context 이름과 타입은 유지합니다.
  - 인계 결과: typecheck가 통과하고 `quote-read`, `quote-refresh`, `quote-display`, `slippage-quote`, `zerox-quote-read`, `zerox-route-display`, `route-panel-*`, `token-allowance` 테스트가 수정 없이 통과합니다.
  - 선행: Phase 2 "V3 받는 금액 지정 견적", "0x buyAmount 요청·파싱과 프록시 허용 쿼리", "경로 선택, 최대 지불량, 주 버튼 판정", "입력 상태와 지정 방향"
  - 경계: 위 다섯 파일만 씁니다.

### Phase 4. 화면, 실행, 수수료 (병렬)

- **금액 칸과 견적 정보 표시**
  - 범위: `components/token-field.tsx`(받는 칸 입력, `data-specified`, AC-031 포커스 선택과 첫 `mouseup` 처리, `exact-out` 보내는 칸 표시, USD), `quote-details.tsx`, `quote-route.tsx`, `route-panel.tsx`, `usd-value.tsx`(2절 "표시와 DOM", 디자인 규칙)
  - 인계 결과:
    - typecheck·lint·build가 통과합니다. `bun run test`의 실패는 `amount-input.test.tsx` `[DoD-33]` case 하나뿐입니다.
    - `bun run dev`에서 눈으로 확인할 것: 받는 칸 입력, 보내는 칸 추정 표시, 최대 지불량 행, 스켈레톤, 견적으로 채운 칸을 클릭·Tab으로 포커스할 때 전체 선택과 한 글자 입력 교체, 지정한 칸 포커스 때 선택 없음
  - 선행: Phase 3 "견적 읽기와 provider 방향 분기"
  - 경계: 위 다섯 컴포넌트만 씁니다.
- **주 버튼과 실행**
  - 범위: `components/primary-button.tsx`(`exactOut` 인자), `providers/swap-execution-provider.tsx`(2절 "실행 트랜잭션 구성")
  - 인계 결과: typecheck가 통과하고 `swap-execute`, `approve-*`, `batch-*`, `native-eth-swap`, `wrap-*`, `tx-status-*`, `zerox-execution`, `primary-button`, `quote-button` 테스트가 수정 없이 통과합니다.
  - 선행: Phase 3 "견적 읽기와 provider 방향 분기", Phase 2 "받는 금액 지정 트랜잭션 조립"
  - 경계: 위 두 파일만 씁니다.
- **네트워크 수수료 연결**
  - 범위: `providers/network-fee-provider.tsx`, `hooks/use-network-fee-reads.ts`(2절의 valueWei, 키, 비율)
  - 인계 결과: typecheck가 통과하고 `network-fee-*`·`batch-network-fee` 테스트가 수정 없이 통과합니다.
  - 선행: Phase 3 "견적 읽기와 provider 방향 분기", Phase 2 "받는 금액 지정 트랜잭션 조립"
  - 경계: 위 두 파일만 씁니다.

### Phase 5. 통합, 포크, E2E 테스트 구체화 (병렬, 파일별)

- **통합: 입력, 지정 방향, 포커스 선택, DoD-33 대체**
  - 범위: `__tests__/swap/exact-output-input.test.tsx`(AC-001~007 입력 부분, AC-031, EC-02 방향 전환), `amount-input.test.tsx`의 `[DoD-33]` case만 AC-001 판정으로 대체합니다.
  - AC-031 판정: 포커스 뒤 selectionStart/End, 전체 교체와 부분 편집의 반영 결과(`data-specified`, raw), 규칙 위반 입력에서 값과 방향 유지, 지정한 칸 포커스 때 선택 없음
  - 인계 결과: 두 파일이 단독으로 통과하고 `amount-input.test.tsx`의 diff가 그 case 하나 범위 안입니다.
  - 선행: Phase 4 "금액 칸과 견적 정보 표시"
  - 경계: 이 두 파일만 씁니다.
- **통합: 견적, 경로, 표시**
  - 범위: `__tests__/swap/exact-output-quote.test.tsx`(AC-003·008~017, EC-01·02·03·05)
  - 인계 결과: 단독으로 통과하고 `@spec`이 연결됩니다.
  - 선행: Phase 4 "금액 칸과 견적 정보 표시", Phase 1 "테스트 지원: 0x 스텁 받는 금액 지정 응답"
  - 경계: 이 파일만 씁니다. 스텁이 부족하면 보고합니다.
- **통합: 주 버튼**
  - 범위: `__tests__/swap/exact-output-button.test.tsx`(AC-018~020·026, EC-04·09)
  - 인계 결과: 단독으로 통과합니다.
  - 선행: Phase 4 "주 버튼과 실행"
  - 경계: 이 파일만 씁니다.
- **통합: 실행**
  - 범위: `__tests__/swap/exact-output-execute.test.tsx`(AC-007·021~026, EC-06·07·08)
  - 인계 결과: 단독으로 통과합니다.
  - 선행: Phase 4 "주 버튼과 실행"
  - 경계: 이 파일만 씁니다.
- **통합: 네트워크 수수료**
  - 범위: `__tests__/swap/exact-output-network-fee.test.tsx`(AC-017 비율, AC-025, DoD-35·36 대응, valueWei)
  - 인계 결과: 단독으로 통과합니다.
  - 선행: Phase 4 "네트워크 수수료 연결"
  - 경계: 이 파일만 씁니다.
- **포크: exactOutputSingle 체결**
  - 범위: `__tests__/fork/exact-output.fork.test.ts`(AC-008·021~023, EC-06)
  - 인계 결과: `bun run test:fork __tests__/fork/exact-output.fork.test.ts`가 통과합니다.
  - 선행: Phase 2 "V3 받는 금액 지정 견적", "받는 금액 지정 트랜잭션 조립"
  - 경계: 이 파일만 씁니다.
- **E2E: V3와 0x 받는 금액 지정 스왑**
  - 범위: `e2e/exact-output.spec.ts`, `e2e/support/exact-output.ts`(신규). AC-031 클릭 선택 case 1건은 권장입니다. config와 기존 support는 바꾸지 않습니다.
  - 인계 결과: `bun run test:e2e e2e/exact-output.spec.ts`가 통과합니다(AC-001~003·009·021·024, 선택적으로 AC-031).
  - 선행: Phase 4의 세 Task, Phase 1 "테스트 지원: 0x 스텁 받는 금액 지정 응답"
  - 경계: 이 두 파일만 씁니다.

### Phase 6. 검증

- **전체 검사** (검증 전용)
  - 범위:
    - 공식 명령 전체(`format:check`, `lint`, `typecheck`, `test`, `build`, `test:fork`, `test:e2e`)를 실행하고, 마지막에 `check:build`를 단독으로 실행합니다.
    - AC 연결표의 모든 행(AC-001~031, EC-01~09)에 `@spec`이 있는지 대조합니다.
    - AC-028: `git diff f19ed7e -- __tests__ e2e` 범위를 대조하고(스텁 지원 파일은 추가만인지 확인), 3절 회귀 목록이 통과하는지 봅니다.
    - 코드 대조: `exact-in`의 쿼리 키, 시그니처, 0x 쿼리가 그대로인지 / 새 DOM 속성이 `data-specified`·`data-trade-type`·§4.4 목록뿐인지 / `role="alert"`와 경고색 추가가 없는지 / 기존 export 시그니처가 그대로인지 / AC-031 선택이 지정하지 않은 칸에만 적용되는지 / AC-029 표기 항목 수 / README diff가 스왑 행 하나인지
    - 색과 전경색은 spec-check, AC-030은 후속 수동 검증으로 넘깁니다.
  - 선행: Phase 1~5의 모든 Task. `ETH_MAINNET_RPC_URL`, anvil, chromium, 빈 포트(8546·8547·8548·3100)
