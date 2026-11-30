import { describe, it } from "vitest";

// 골격: 테스트 설계 단계 산출물. 본문은 구현 단계에서 채운다.
// 통합 경계: 실제 wagmi·Provider·화면, mock 커넥터·스텁 EIP-1193, fetch URL 라우팅 스텁(0x 프록시 응답 스텁 포함), 가짜 타이머, visibility·focus 이벤트. vi.mock 금지.
// 프록시 라우트는 거치지 않는다. 프록시 응답 코드 자체(EC-2의 504 생성 등)는 라우트 단위 테스트(T-11)가 맡는다.
// slippagePpm 변환 표본 목록은 단위 테스트(__tests__/lib/zerox-quote.test.ts, T-10)가 가지고, 이 파일은 EC-17 case에서 바뀐 프리셋 하나(1.0%)를 요청에 실린 값으로 본다(DoD-8).

describe("0x와 V3를 함께 견적해 직접 풀이 없는 페어도 스왑하고 같은 페어는 더 많이 받는다", () => {
  describe("0x 견적 요청 조건", () => {
    /**
     * @spec DoD-1
     * @given 지갑이 연결되어 있고 ERC-20 페어와 보내는 금액을 입력했다
     * @when 견적을 요청한다
     * @then V3 견적과 0x `/quote`를 함께 요청한다
     * @then 0x `/quote` 요청의 `taker`는 연결 계정이다
     */
    it.todo("[DoD-1] 연결 상태에서 V3 견적과 taker가 연결 계정인 0x /quote를 함께 요청한다");

    /**
     * @spec DoD-4 EC-26
     * @given 지갑이 연결되어 있지 않고 ERC-20 페어와 보내는 금액을 입력했으며, `/price` 응답에는 `transaction`이 없다(실제 형태). 표본은 V3 `no-route`, `/price` `buyAmount`가 V3 `amountOut`보다 많음이다
     * @when 견적을 요청한다
     * @then 0x `/price` 요청이 기록된다
     * @then 0x `/quote`를 요청하지 않는다
     * @then 선택 경로는 0x다(`quote-route[data-source]`=`0x`)
     * @then 표시 수령량은 `/price` 응답의 `buyAmount`다
     */
    it.todo("[DoD-4][EC-26] 미연결이면 0x /price로 견적을 표시하고 /quote를 요청하지 않는다");

    /**
     * @spec DoD-30
     * @given 지갑 복원 중이고 복원 결과가 연결이다
     * @when 복원 중 입력이 갖춰진 뒤 복원이 끝난다
     * @then 복원 중에는 0x를 요청하지 않는다
     * @then 복원이 끝나면 0x `/quote`를 요청한다
     */
    it.todo("[DoD-30] 복원 중에는 0x를 요청하지 않고 복원 뒤 연결이면 /quote를 요청한다");

    /**
     * @spec DoD-30
     * @given 지갑 복원 중이고 복원 결과가 미연결이다
     * @when 복원 중 입력이 갖춰진 뒤 복원이 끝난다
     * @then 복원 중에는 0x를 요청하지 않는다
     * @then 복원이 끝나면 0x `/price`를 요청한다
     */
    it.todo("[DoD-30] 복원 중에는 0x를 요청하지 않고 복원 뒤 미연결이면 /price를 요청한다");

    /**
     * @spec DoD-7
     * @given ETH ↔ WETH 페어(ETH → WETH, WETH → ETH)와 보내는 금액을 입력했다
     * @when 견적 단계를 거친다
     * @then 지금처럼 견적 없이 `wrap`이다
     * @then 0x를 요청하지 않는다
     */
    it.todo("[DoD-7] ETH ↔ WETH는 견적 없이 wrap이고 0x를 요청하지 않는다");
  });

  describe("0x 견적 갱신", () => {
    /**
     * @spec DoD-5
     * @given 0x 견적이 표시되어 있고 탭이 보인다
     * @when 가짜 시계를 0x 견적 주기 시작 시점부터 15초 진행한다
     * @then 15초 직전까지 0x 요청 수가 늘지 않는다
     * @then 15초가 되면 0x 요청이 정확히 1건 늘어난다
     */
    it.todo("[DoD-5] 0x 견적도 V3와 같이 15초마다 다시 요청한다");

    /**
     * @spec DoD-6
     * @given 0x 견적이 표시된 뒤 브라우저 탭이 숨겨졌다
     * @when 숨겨진 동안 15초 주기가 지난다
     * @then 0x 주기 요청을 하지 않는다
     */
    it.todo("[DoD-6] 탭이 숨겨진 동안에는 0x 주기 요청을 하지 않는다");

    /**
     * @spec DoD-29
     * @given 0x 견적이 표시되어 있고 창 포커스가 떠나 있다
     * @when 창 포커스가 돌아온다
     * @then V3와 같이 0x 견적도 즉시 다시 요청한다
     */
    it.todo("[DoD-29] 창 포커스가 돌아오면 V3와 같이 0x 견적도 즉시 다시 요청한다");
  });

  describe("두 견적의 결합", () => {
    /**
     * @spec EC-1
     * @given 지연 표본은 0x 응답 지연, V3 응답 지연이다
     * @when 지연되지 않은 쪽 견적이 먼저 끝난다
     * @then 두 견적이 모두 끝날 때까지 견적 상태는 `loading`이다
     */
    it.todo("[EC-1] V3와 0x 견적이 모두 끝날 때까지 견적 상태는 loading이다");

    /**
     * @spec DoD-9
     * @given 선택 경로가 0x인 견적을 받았고 0x 응답 `minBuyAmount`는 F4 식(`getAmountOutMinimum(buyAmount, slippage)`) 결과와 다른 값이다
     * @when 최소 수령량을 표시한다
     * @then 최소 수령량은 0x 응답의 `minBuyAmount`다(F4 식 결과가 아니다)
     */
    it.todo("[DoD-9] 선택 경로가 0x이면 최소 수령량은 0x 응답의 minBuyAmount다");

    /**
     * @spec DoD-9
     * @given 0x 견적도 성공했지만 수령량이 V3보다 적어 V3가 선택되었고, 0x 응답 `minBuyAmount`는 F4 식(`getAmountOutMinimum(buyAmount, slippage)`) 결과와 다른 값이다
     * @when 최소 수령량을 표시한다
     * @then 최소 수령량은 지금 계산 그대로다
     */
    it.todo("[DoD-9] 선택 경로가 V3이면 최소 수령량은 지금 계산 그대로다");
  });

  describe("입력이 바뀌는 동안의 경합", () => {
    /**
     * @spec EC-3
     * @given 선택 경로 견적이 `success`로 표시된 상태에서 바뀌기 전 입력으로 보낸 0x 요청(예: 주기 재요청)의 응답을 붙잡아 두었고(붙잡은 이전 응답의 `buyAmount`는 새 응답과 구별되는 값), 입력 표본은 체인, 토큰, 금액, 연결 계정이다
     * @when 표본 입력 하나를 바꾼 뒤 붙잡아 둔 바뀌기 전 입력의 0x 응답이 늦게 도착한다
     * @then 입력이 바뀌는 즉시 견적 상태는 `loading`이 된다
     * @then 바뀌기 전 입력으로 보낸 0x 요청의 응답이 늦게 도착해도 표시와 상태에 반영하지 않는다
     */
    it.todo(
      "[EC-3] 체인·토큰·금액·연결 계정이 바뀌면 즉시 loading이고 이전 입력의 0x 응답을 반영하지 않는다",
    );
  });

  describe("0x 실패 조합", () => {
    /**
     * @spec EC-2 EC-5 EC-8
     * @given V3 견적이 성공하고 0x 프록시 응답 표본은 503(키 없음), 502(HTTP 오류·429), 504(시간 초과), 응답 검증 실패, `liquidityAvailable: false`다(`liquidityAvailable: false` 응답은 `liquidityAvailable`과 `zid`만 가진다)
     * @when 두 견적을 결합한다
     * @then 선택 경로는 V3다(`quote-route[data-source]`=`v3`)
     * @then `quote-route[data-zerox]`는 503이면 `no-key`, 502·504·응답 검증 실패이면 `unavailable`, `liquidityAvailable: false`이면 `no-liquidity`다
     */
    it.todo(
      "[EC-2][EC-5][EC-8] V3 성공 + 0x 사용 불가(키 없음·HTTP 오류·429·시간 초과·응답 검증 실패) 또는 liquidityAvailable false이면 V3 경로이고 data-zerox가 0x 상태를 드러낸다",
    );

    /**
     * @spec EC-9 EC-10
     * @given 표본은 V3 `no-route` + 0x `liquidityAvailable: false`, V3 `no-route` + 0x 키 없음(503)이다(`liquidityAvailable: false` 응답은 `liquidityAvailable`과 `zid`만 가진다)
     * @when 두 견적을 결합한다
     * @then 견적 상태는 `no-route`다
     */
    it.todo("[EC-9][EC-10] V3 no-route + 0x liquidityAvailable false 또는 키 없음이면 no-route다");

    /**
     * @spec EC-10
     * @given V3 견적이 `no-route`이고 0x 표본은 키 없음 밖의 사용 불가(HTTP 오류·429, 시간 초과, 응답 검증 실패)다
     * @when 두 견적을 결합한다
     * @then 견적 상태는 `quote-error`다
     */
    it.todo("[EC-10] V3 no-route + 키 없음 밖의 0x 사용 불가이면 quote-error다");

    /**
     * @spec EC-11
     * @given V3 견적이 `error`이고 0x 견적이 성공했다
     * @when 두 견적을 결합한다
     * @then 선택 경로는 0x다
     */
    it.todo("[EC-11] V3 error + 0x 성공이면 0x 경로다");

    /**
     * @spec EC-12
     * @given V3 견적이 `error`이고 0x 표본은 키 없음(503), 그 밖의 사용 불가(502 등), `liquidityAvailable: false`다(`liquidityAvailable: false` 응답은 `liquidityAvailable`과 `zid`만 가진다)
     * @when 두 견적을 결합한다
     * @then 견적 상태는 `quote-error`다
     */
    it.todo("[EC-12] V3 error + 0x 사용 불가 또는 liquidityAvailable false이면 quote-error다");
  });

  describe("승인 경로 우대", () => {
    /**
     * @spec EC-14
     * @given 지갑이 연결되어 있고 ERC-20을 보내며 V3와 0x 견적이 모두 성공했다
     * @when 경로를 고른다
     * @then V3 대상(SwapRouter02)의 allowance를 읽는다
     * @then 0x 대상(`allowanceTarget`)의 allowance를 읽는다
     */
    it.todo("[EC-14] V3 대상과 0x 대상의 allowance를 모두 읽는다");

    /**
     * @spec EC-18
     * @given 연결 상태에서 ERC-20을 보내고 V3와 0x 견적이 모두 성공했으며, 붙잡기 표본은 V3 대상만 붙잡음, 0x 대상만 붙잡음, 두 대상 함께 붙잡음이다
     * @when 붙잡은 allowance 읽기가 끝나기 전 견적 상태를 본다
     * @then 각 표본에서 두 대상 allowance 읽기가 끝날 때까지 견적 상태는 `loading`이다
     */
    it.todo("[EC-18] 두 견적이 모두 성공하면 두 대상 allowance 읽기가 끝날 때까지 loading이다");

    /**
     * @spec EC-18
     * @given 연결 상태에서 ERC-20을 보내고 표본은 V3 견적만 성공, 0x 견적만 성공이며 allowance 읽기가 붙잡혀 있다
     * @when allowance 읽기가 끝나기 전 견적 상태와 주 버튼을 본다
     * @then 견적 상태는 `success`다
     * @then 주 버튼은 allowance 확인 중 `checking-allowance`다
     */
    it.todo(
      "[EC-18] ERC-20 입력에서 한쪽 견적만 성공하면 allowance를 기다리지 않고 success와 checking-allowance다",
    );

    /**
     * @spec EC-18
     * @given 연결 상태에서 보내는 토큰이 ETH이고 V3와 0x 견적이 모두 성공했다
     * @when 견적 상태와 주 버튼을 본다
     * @then allowance 대기 없이 견적 상태는 `success`다
     * @then 주 버튼은 `swap-ready`다
     */
    it.todo("[EC-18] ETH 입력이면 allowance를 기다리지 않고 success와 swap-ready다");

    /**
     * @spec EC-19
     * @given 연결 상태에서 V3와 0x 견적이 모두 성공했고 allowance 읽기 실패 표본은 V3 대상, 0x 대상이다. 읽기에 실패한 쪽이 10bps 이하로 더 받고 다른 쪽 allowance는 충분하다(우대가 적용됐다면 결과가 달라진다)
     * @when 경로를 고른다
     * @then 승인 경로 우대 없이 DoD-2로 골라 더 받는 쪽(읽기에 실패한 쪽)이 선택 경로다
     */
    it.todo("[EC-19] allowance 읽기가 실패하면 승인 경로 우대 없이 DoD-2로 고른다");

    /**
     * @spec EC-20
     * @given 직전 연결 계정에서 한쪽 경로만 allowance가 충분했고 그 경로가 10bps 이하로 적게 받는다. 이후 연결이 해제되었고 미연결 상태에서 V3와 0x 견적이 모두 성공했다
     * @when 경로를 고른다
     * @then 승인 경로 우대를 하지 않고 DoD-2대로 수령량이 많은 경로를 고른다
     */
    it.todo("[EC-20] 미연결이면 승인 경로 우대를 하지 않는다");
  });

  describe("슬리피지 변경", () => {
    /**
     * @spec EC-17 DoD-8
     * @given 0x와 V3 견적이 표시되어 있다(변환 표본 목록은 __tests__/lib/zerox-quote.test.ts와 공유한다)
     * @when 슬리피지만 기본값이 아닌 프리셋 1.0%로 바꾼다
     * @then 0x는 다시 요청한다
     * @then 새 0x 요청의 `slippagePpm`은 바뀐 슬리피지 설정값 1.0%에 해당하는 10000이다
     * @then V3는 견적 RPC를 다시 보내지 않는다
     */
    it.todo(
      "[EC-17][DoD-8] 슬리피지만 바뀌면 0x는 다시 요청하고 V3는 견적 RPC를 다시 보내지 않는다",
    );

    /**
     * @spec EC-23
     * @given 선택 경로가 0x인 견적이 표시되어 있고 그 0x 응답 `minBuyAmount`는 F4 식(`getAmountOutMinimum(buyAmount, slippage)`) 결과와 다른 값이다
     * @when 슬리피지를 바꾼다
     * @then 견적 상태는 즉시 `loading`이다
     * @then 이전 0x 응답의 `minBuyAmount`를 최소 수령량으로 쓰지 않는다
     */
    it.todo(
      "[EC-23] 선택 경로가 0x이면 슬리피지 변경 시 즉시 loading이고 이전 minBuyAmount를 쓰지 않는다",
    );

    /**
     * @spec EC-24 EC-25
     * @given 0x 견적도 성공했지만 수령량이 V3보다 적어 V3가 선택되어 있고(0x 응답 `minBuyAmount`는 F4 식 결과와 다른 값), 슬리피지 변경 뒤 새 0x 응답의 `buyAmount`는 V3 `amountOut`보다 많다
     * @when 슬리피지를 바꾸고 새 0x 응답이 도착한다
     * @then 도착 전: 견적 상태는 `success`를 유지하고 최소 수령량을 F4 규칙대로 즉시 다시 계산한다
     * @then 도착 전: `quote-route`에 `data-advantage-raw` 속성이 없고 차이를 표시하지 않는다(판정: 속성 유무)
     * @then 도착 뒤: DoD-2로 다시 골라 `quote-route[data-source]`=`0x`다
     */
    it.todo(
      "[EC-24][EC-25] 선택 경로가 V3이면 슬리피지 변경 시 success를 유지하고 최소 수령량을 바로 다시 계산하며 새 0x 응답 전까지 차이를 표시하지 않고 응답 뒤 다시 고른다",
    );
  });
});
