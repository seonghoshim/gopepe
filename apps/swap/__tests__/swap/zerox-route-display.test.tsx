import { describe, it } from "vitest";

// 골격: 테스트 설계 단계 산출물. 살은 구현 단계에서 채운다.
// 판정은 data-testid·data 속성·role로 하고 문구로 하지 않는다.

describe("경로 표시 — 어느 경로가 얼마나 더 받는지 간단히, 0x 분할 경로는 자세히 본다", () => {
  describe("경로 행이 수수료 티어 행을 대체한다", () => {
    /**
     * @spec DoD-10
     * @given 견적이 성공한 상태다
     * @when 견적 정보를 본다
     * @then quote-route 행이 있다
     * @then quote-fee-tier 행이 없다
     */
    it.todo("[DoD-10] 견적 정보에 quote-route가 있고 quote-fee-tier가 없다");
  });

  describe("경로 요약", () => {
    /**
     * @spec DoD-11 DoD-12
     * @given 선택 경로가 V3인 견적이다
     * @when 견적 정보를 본다
     * @then quote-route[data-source]는 v3다
     * @then quote-route[data-fee]는 선택된 V3 견적의 수수료 티어다
     */
    it.todo("[DoD-11][DoD-12] 선택 경로가 V3이면 data-fee에 수수료 티어를 표시한다");

    /**
     * @spec DoD-11 DoD-13
     * @given 선택 경로가 0x인 견적의 route.tokens 표본: 경유 토큰이 있는 경로, 경유 토큰이 없는 경로
     * @when 견적 정보를 본다
     * @then quote-route[data-source]는 0x다
     * @then quote-route[data-via]는 route.tokens의 경유 토큰 주소를 소문자로 쉼표 구분한 값이다
     * @then 경유 토큰이 없는 표본에서는 data-via가 빈 문자열이다
     */
    it.todo("[DoD-11][DoD-13] 선택 경로가 0x이면 data-via에 경유 토큰을 표시한다");

    /**
     * @spec DoD-14
     * @given V3와 0x 견적이 모두 성공한 표본: V3 선택(V3가 더 받음), 0x 선택(0x가 더 받음)
     * @when 견적 정보를 본다
     * @then 각 표본에서 quote-route[data-advantage-raw]는 선택 경로 수령량 − 다른 경로 수령량의 raw 정수 문자열(양수)이다
     */
    it.todo(
      "[DoD-14] 두 견적이 모두 성공하면 선택 경로가 더 받는 양을 data-advantage-raw로 표시한다",
    );

    /**
     * @spec DoD-14
     * @given 한쪽 경로 견적만 성공해 다른 경로 견적이 없다
     * @when 견적 정보를 본다
     * @then quote-route에 data-advantage-raw 속성이 없다
     */
    it.todo("[DoD-14] 다른 경로 견적이 없으면 data-advantage-raw 속성이 없다");

    /**
     * @spec EC-21
     * @given 연결 상태에서 승인 경로 우대로 수령량이 적은 경로가 선택된 표본: 우대로 V3가 선택(0x가 더 받음), 우대로 0x가 선택(V3가 더 받음)
     * @when 견적 정보를 본다
     * @then 각 표본에서 quote-route[data-advantage-raw]는 선택 경로 수령량 − 다른 경로 수령량으로 음수다
     * @then 화면은 승인된 경로로 적게 받음을 표시한다(판정: data-advantage-raw 부호)
     */
    it.todo("[EC-21] 승인 경로 우대로 적게 받는 경로를 고르면 data-advantage-raw가 음수다");
  });

  describe("경로 상세 펼치기", () => {
    /**
     * @spec DoD-15
     * @given 선택 경로가 0x이고 route.fills가 여러 항목인 견적이며 경로 행이 접혀 있다(aria-expanded=false)
     * @when 경로 행을 누른다
     * @then quote-route[aria-expanded]가 true가 된다
     * @then 그 자리에 quote-route-details가 펼쳐진다
     * @then quote-route-fill이 route.fills 항목 수만큼 있다
     * @then 각 quote-route-fill의 data-from·data-to(소문자 주소), data-source(0x 소스 이름 그대로), data-proportion-bps가 대응하는 fill과 같다
     */
    it.todo("[DoD-15] 경로 행을 누르면 상세가 펼쳐지고 fill마다 quote-route-fill을 표시한다");
  });

  describe("0x를 쓸 수 없어 V3 경로가 선택된 경우", () => {
    /**
     * @spec EC-13
     * @given V3 견적은 성공하고 0x 사용 불가 표본: 키 없음(503 → no-key), 상류 오류(502 → unavailable). 정상 대비는 같은 입력에서 0x가 ok이지만 수령량이 V3보다 적어 V3가 선택되는 경우다
     * @when 경로 행을 펼친다
     * @then quote-route-details가 있고 quote-route[data-zerox]는 표본별 no-key, unavailable이다
     * @then quote-price-impact[data-severity]와 primary-button[data-state]는 정상 대비와 같다
     */
    it.todo(
      "[EC-13] 0x 사용 불가로 V3가 선택되면 data-zerox가 ok가 아니고 경고색·주 버튼 변화가 없다",
    );
  });
});

describe("0x 가격 영향 — 0x 경로에도 같은 기준으로 위험한 스왑을 막는다", () => {
  describe("가격 영향 등급", () => {
    /**
     * @spec DoD-17
     * @given 선택 경로가 0x이고 F9 단가로 계산한 표시 가격 영향 표본: 300bps, 301bps, 1500bps, 1501bps
     * @when 견적 정보와 주 버튼을 본다
     * @then quote-price-impact[data-severity]는 300bps에서 normal, 301bps·1500bps에서 warning, 1501bps에서 error다
     * @then primary-button[data-state]는 1501bps(15% 초과)에서 price-impact-too-high다
     * @then primary-button[data-state]는 1500bps(15% 이하)에서 price-impact-too-high가 아니다
     */
    it.todo("[DoD-17] 0x 경로 가격 영향에 기존 등급 경계와 15% 초과 차단을 적용한다");
  });

  describe("USD 단가를 알 수 없는 경우", () => {
    /**
     * @spec EC-16 EC-27
     * @given 선택 경로가 0x이고 단가 표본: 보내는 토큰 단가 없음, 받는 토큰 단가 없음, 보내는 토큰 단가 조회 실패, 받는 토큰 단가 조회 실패, 보내는 금액의 USD 환산값이 0(소액 버림)
     * @when 견적 정보와 주 버튼을 본다
     * @then quote-price-impact[data-severity]는 unknown이다
     * @then primary-button[data-state]는 price-impact-too-high가 아니다
     */
    it.todo(
      "[EC-16][EC-27] 0x 경로에서 단가가 없거나 조회에 실패하거나 보내는 USD 환산값이 0이면 가격 영향은 unknown이고 막지 않는다",
    );

    /**
     * @spec EC-22
     * @given 선택 경로가 0x가 될 견적이고 USD 단가 요청을 붙잡아 조회 중이다
     * @when 견적 상태를 본다
     * @then 견적 상태는 loading이다
     */
    it.todo("[EC-22] 0x 경로에서 USD 단가 조회 중이면 견적 상태는 loading이다");
  });
});
