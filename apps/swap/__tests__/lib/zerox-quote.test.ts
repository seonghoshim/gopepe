import { describe, it } from "vitest";

// 골격(T-10). 0x 요청 쿼리의 슬리피지 변환과 0x 응답 파싱·검증(토큰·금액 일치, 허용 목록, /price·/quote 차이, 유동성 없음)의 순수 규칙만 다룬다.
// 판정 방법: 정적 표본을 순수 함수에 넣고 결과를 스펙 리터럴이나 테스트 쪽 계산과 비교한다. 기대값은 구현 출력에서 베끼지 않는다.
// 검증 실패 견적으로 승인·전송하지 않는 화면 쪽 결과(EC-7)는 통합 테스트(T-14)가 맡는다.

describe("0x 견적 — 요청한 조건과 허용된 컨트랙트로만 0x 응답을 받아들인다", () => {
  describe("슬리피지 설정을 0x 요청에 싣는다", () => {
    /**
     * @spec DoD-8
     * @given F4 슬리피지 프리셋 표본(0.1%, 0.5%, 1.0%)을 하나씩 반복해 0x 요청 입력을 만든다. 이 파일이 변환 표본 목록의 단일 출처이고, 통합(__tests__/swap/zerox-quote-read.test.tsx)은 이 목록 중 1.0%만 요청 값으로 확인한다
     * @when 0x 요청 쿼리를 만든다
     * @then slippagePpm은 0.1%이면 1000, 0.5%이면 5000, 1.0%이면 10000이다
     */
    it.todo("[DoD-8] slippagePpm은 F4 슬리피지 설정값을 ppm으로 나타낸 값이다");
  });

  describe("응답이 요청과 같고 주소가 허용 목록 안일 때", () => {
    /**
     * @spec EC-6 EC-7
     * @given /quote 응답이고 보내는 토큰이 ERC-20이며 보내는 토큰, 받는 토큰, 보내는 금액이 요청과 같고 allowanceTarget과 transaction.to가 모두 §4.2 허용 목록 주소다. 허용 목록 주소 표기 표본(허용 목록과 같은 표기, 소문자 표기, 대소문자 혼합 체크섬 표기)과 토큰 주소 표기 표본(응답과 요청의 표기가 소문자·체크섬으로 서로 다름)을 하나씩 반복한다. 응답에 체인 필드가 없으므로 체인은 비교 입력이 아니다
     * @when 0x 응답을 요청에 대해 검증한다
     * @then 응답 검증 실패가 아니다
     */
    it.todo("[EC-6][EC-7] 토큰·보내는 금액이 요청과 같고 두 주소가 허용 목록 안이면 받아들인다");
  });

  describe("응답이 요청한 토큰·금액과 다를 때", () => {
    /**
     * @spec EC-6
     * @given /quote 응답이고, 요청과 다른 응답 표본(보내는 토큰만 다름, 받는 토큰만 다름, 보내는 금액만 다름)을 하나씩 반복하고, 그 밖의 필드는 요청과 일치하고 주소는 허용 목록 안이다
     * @when 0x 응답을 요청에 대해 검증한다
     * @then 응답 검증 실패다
     */
    it.todo("[EC-6] 토큰 또는 보내는 금액이 요청과 다르면 응답 검증 실패다");
  });

  describe("응답의 컨트랙트 주소가 허용 목록 밖일 때", () => {
    /**
     * @spec EC-7
     * @given /quote 응답이고, 허용 목록 밖 주소 표본(보내는 토큰이 ERC-20이고 allowanceTarget만 목록 밖, 보내는 토큰이 ERC-20이고 transaction.to만 목록 밖, 보내는 토큰이 ETH이고 transaction.to가 목록 밖)을 하나씩 반복하고, 토큰·금액은 요청과 같다
     * @when 0x 응답을 요청에 대해 검증한다
     * @then 응답 검증 실패다
     */
    it.todo("[EC-7] allowanceTarget 또는 transaction.to가 허용 목록 밖이면 응답 검증 실패다");

    /**
     * @spec EC-7
     * @given /quote 응답이고 보내는 토큰이 ETH이며 transaction.to는 허용 목록 주소이고, allowanceTarget 표본(허용 목록 밖 주소, 허용 목록 주소, null)을 하나씩 반복한다
     * @when 0x 응답을 요청에 대해 검증한다
     * @then allowanceTarget과 무관하게 응답 검증 실패가 아니다
     */
    it.todo(
      "[EC-7] 보내는 토큰이 ETH이면 allowanceTarget을 검사하지 않고 transaction.to만 검사한다",
    );
  });

  describe("/price 응답은 transaction 없이 검증한다", () => {
    /**
     * @spec EC-26
     * @given transaction이 없는 /price 응답이고 보내는 토큰, 받는 토큰, 보내는 금액이 요청과 같다. 표본(보내는 토큰이 ERC-20이고 allowanceTarget이 허용 목록 안, 보내는 토큰이 ETH)을 하나씩 반복한다
     * @when 0x 응답을 /price 요청에 대해 검증한다
     * @then 응답 검증 실패가 아니다
     */
    it.todo(
      "[EC-26] transaction이 없는 /price 응답은 토큰·금액과 ERC-20 allowanceTarget이 맞으면 받아들인다",
    );

    /**
     * @spec EC-26 EC-6 EC-7
     * @given transaction이 없는 /price 응답이고, 표본(보내는 토큰이 ERC-20이고 allowanceTarget이 허용 목록 밖, 보내는 토큰만 요청과 다름, 받는 토큰만 요청과 다름, 보내는 금액만 요청과 다름)을 하나씩 반복한다
     * @when 0x 응답을 /price 요청에 대해 검증한다
     * @then 응답 검증 실패다
     */
    it.todo(
      "[EC-26][EC-6][EC-7] /price 응답도 ERC-20 allowanceTarget이 목록 밖이거나 토큰·금액이 다르면 검증 실패다",
    );
  });

  describe("유동성이 없다는 응답", () => {
    /**
     * @spec EC-9
     * @given 필드가 liquidityAvailable: false와 zid뿐인 응답이고, 엔드포인트 표본(/price, /quote)을 하나씩 반복한다
     * @when 0x 응답을 요청에 대해 파싱·검증한다
     * @then 응답 검증 실패가 아니라 유동성 없음으로 구분한다
     */
    it.todo("[EC-9] liquidityAvailable이 false인 응답은 검증 실패가 아니라 유동성 없음이다");
  });
});
