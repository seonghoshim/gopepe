import { describe, it } from "vitest";

// 골격: 테스트 설계 단계 산출물. 살은 구현 단계에서 채운다.
// 판정은 지갑·RPC 요청 기록과 data-testid·data 속성으로 하고 문구로 하지 않는다.

describe("0x 경로 실행 — 클릭 시점 0x 견적 그대로 안전하게 스왑한다", () => {
  describe("스왑 수수료 추정", () => {
    /**
     * @spec DoD-22
     * @given 선택 경로가 0x인 견적이고 0x 응답의 gas 표본: 서로 다른 두 값
     * @when F10 스왑 수수료를 추정한다
     * @then eth_estimateGas 요청의 to·data·value가 0x 응답 transaction의 to·data·value와 같다
     * @then eth_estimateGas의 from은 연결 계정이다
     * @then 응답 gas 표본이 달라도 eth_estimateGas 요청과 추정 결과가 같다
     */
    it.todo(
      "[DoD-22] 0x 경로 수수료는 transaction에 대한 eth_estimateGas로 추정하고 응답 gas를 쓰지 않는다",
    );
  });

  describe("0x 대상 승인", () => {
    /**
     * @spec DoD-18
     * @given 선택 경로가 0x이고 보내는 토큰이 allowance 0 초기화 대상이며 allowanceTarget에 대한 allowance가 0보다 크고 보내는 금액보다 작다. SwapRouter02 대상 allowance는 allowanceTarget 대상 allowance와 다른 값(예: 0 또는 보내는 금액 이상)이다. 0x 수령량이 V3보다 10bps를 넘게 많아 0x가 선택된다
     * @when 승인 버튼을 누르고, approve(0) 영수증이 성공한 뒤 주 버튼이 다시 approve-required가 되면 다시 누른다
     * @then 첫 클릭의 지갑 요청은 allowanceTarget 대상 approve(0)이다
     * @then 다음 클릭의 지갑 요청은 allowanceTarget 대상 approve(maxUint256)이다(기존 0 초기화 규칙과 같은 순서)
     */
    it.todo(
      "[DoD-18] 0 초기화 대상 토큰은 allowanceTarget에 approve(0) 다음 approve(maxUint256)을 보낸다",
    );
  });

  describe("트랜잭션 상태", () => {
    /**
     * @spec DoD-23
     * @given 선택 경로가 0x이고 표본: allowanceTarget approve 전송, 0x transaction 스왑 전송. 영수증을 붙잡는다
     * @when 전송이 pending이다
     * @then tx-status[data-status]는 pending이고 data-kind는 표본의 종류(approve, swap)다
     * @then tx-link의 href는 tx 체인 탐색기의 /tx/{전송 해시}다
     */
    it.todo("[DoD-23] 0x 경로의 approve·swap pending에 기존 tx-status 규칙을 적용한다");

    /**
     * @spec DoD-23
     * @given 선택 경로가 0x이고 표본: allowanceTarget approve 성공 영수증, 0x transaction 스왑 성공 영수증
     * @when 영수증이 도착한다
     * @then tx-status[data-status]는 success이고 data-kind는 표본의 종류(approve, swap)다
     */
    it.todo("[DoD-23] 0x 경로의 approve·swap 성공에 기존 tx-status 규칙을 적용한다");

    /**
     * @spec DoD-23
     * @given 선택 경로가 0x인 스왑의 실패 표본: 서명 거부(4001), 그 밖의 전송 오류, reverted 영수증
     * @when 스왑을 실행한다
     * @then tx-status[data-status]는 표본별로 rejected, send-failed, reverted다
     */
    it.todo("[DoD-23] 0x 경로 스왑 실패에 기존 tx-status 결과 규칙을 적용한다");
  });

  describe("진행 중에 갱신 견적이 도착한 경우", () => {
    /**
     * @spec EC-4
     * @given 선택 경로가 0x인 견적에서 스왑을 눌러 서명 대기 중이다
     * @when 서명 대기 중 transaction·경로가 다른 갱신 견적이 도착한 뒤 서명이 진행된다
     * @then 지갑으로 보낸 트랜잭션의 to·data·value는 클릭 시점 견적의 transaction 값이다
     */
    it.todo("[EC-4] 서명 대기 중 도착한 갱신 견적은 전송할 경로와 transaction을 바꾸지 않는다");

    /**
     * @spec EC-4
     * @given 선택 경로가 0x인 스왑이 pending이다
     * @when pending 중 transaction·경로가 다른 갱신 견적이 도착한다
     * @then 진행 중인 전송의 경로와 transaction이 바뀌지 않는다(추가 전송 없음, tx-status의 해시 유지)
     */
    it.todo(
      "[EC-4] pending 중 도착한 갱신 견적은 진행 중인 전송의 경로와 transaction을 바꾸지 않는다",
    );
  });

  describe("0x 응답 주소가 허용 목록 밖인 경우", () => {
    /**
     * @spec EC-7
     * @given V3 견적이 성공하고, 검증을 통과했다면 0x가 선택될 수령량(0x buyAmount > V3 amountOut)이며, 0x 응답이 허용 목록 밖인 표본: ERC-20 입력에서 allowanceTarget이 밖, ERC-20 입력에서 transaction.to가 밖, ETH 입력에서 transaction.to가 밖
     * @when 사용자가 승인·스왑을 진행한다
     * @then quote-route[data-source]는 v3다
     * @then 0x 응답의 transaction.to·allowanceTarget으로 가는 전송·approve·wallet_sendCalls가 0건이다
     * @then 승인·스왑 요청은 V3 대상(SwapRouter02)으로만 간다
     */
    it.todo("[EC-7] 허용 목록 밖 주소를 담은 0x 응답으로는 승인·전송하지 않는다");
  });
});
