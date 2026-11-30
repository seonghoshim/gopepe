import { test } from "@playwright/test";

// zerox-quote E2E(T-17). 골격: 시나리오 본문은 구현 단계에서 채운다.
// 경계: mock 커넥터 + E2E 빌드 전용 0x 상류 스텁(서버 쪽 고정 응답) + 러너→anvil 준비
// (AllowanceHolder 주소 가짜 실행기, 조달, 잔액, Simple7702 위임 표식, snapshot/revert). `page.route`는 쓰지 않는다.
// 미검증: 실제 0x API·실제 AllowanceHolder·Base·Arbitrum은 증명하지 못한다.
// 격리: 테스트별 브라우저 컨텍스트, 테스트마다 snapshot을 잡고 끝에 revert, `workers: 1`. Ethereum만.

test.describe("0x 경로 스왑 — 직접 풀이 없는 페어도 0x 견적으로 승인하고 스왑할 수 있다", () => {
  test.describe("승인과 스왑을 따로 보내는 지갑", () => {
    /**
     * @spec DoD-3 DoD-18 DoD-19 DoD-20
     * @given 지갑이 연결되어 있고, V3 견적이 no-route이고 0x 견적이 성공하는 ERC-20 페어에 보내는 금액을 입력했으며, 보내는 토큰의 allowanceTarget 승인이 필요하다
     * @when 승인을 보내 확정된 뒤 스왑을 보낸다
     * @then 승인으로 연결 계정의 응답 allowanceTarget에 대한 allowance가 maxUint256이 된다
     * @then 스왑 전송의 to·data·value가 클릭 시점 0x 견적의 transaction to·data·value와 같다
     * @then 스왑이 성공하면 보내는 토큰과 받는 토큰의 잔액이 바뀐다
     */
    test.fixme("[DoD-3][DoD-18][DoD-19][DoD-20] V3 no-route 페어를 0x 경로로 승인한 뒤 스왑한다", async () => {
      // 사용자 행동:
      // 1. 지갑을 연결한다
      // 2. V3 직접 풀이 없고 0x 견적이 성공하는 ERC-20 페어와 보내는 금액을 입력한다
      // 3. 승인 버튼을 누르고 승인 확정을 기다린다
      // 4. 스왑 버튼을 누르고 스왑 확정을 기다린다
    });
  });

  test.describe("원자 배치를 쓸 수 있는 지갑", () => {
    /**
     * @spec DoD-21
     * @given 원자 배치를 쓸 수 있는 지갑이 연결되어 있고, 선택 경로가 0x이며 보내는 토큰의 allowanceTarget 승인이 필요하다
     * @when 주 버튼으로 승인과 스왑을 보낸다
     * @then wallet_sendCalls 요청이 한 번만 간다
     * @then 그 calls가 [approve(allowanceTarget), 0x transaction] 순서로 구성된다
     */
    test.fixme("[DoD-21] 0x 경로의 승인과 스왑을 wallet_sendCalls 한 번으로 보낸다", async () => {
      // 사용자 행동:
      // 1. 원자 배치를 쓸 수 있는 지갑을 연결한다
      // 2. 0x 경로가 선택되고 승인이 필요한 ERC-20 페어와 보내는 금액을 입력한다
      // 3. 주 버튼을 눌러 한 번에 보낸다
    });
  });
});
