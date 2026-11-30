// @vitest-environment node
import { describe, it } from "vitest";

// 골격(T-11). 0x 프록시 라우트(GET /api/0x/[chainId]/price·quote)를 직접 호출해 프록시 응답 쪽 결과만 다룬다.
// mock 경계: 전역 fetch(0x 상류), env stub, 가짜 타이머. 실제 0x 상류는 다루지 않는다(스펙 §2 비목표).
// 프록시 응답을 앱이 0x 사용 불가로 보는 결과(EC-2·EC-5 앱 쪽)는 통합 테스트(T-12)가 맡는다.

describe("0x 프록시 — 같은 사이트의 허용 쿼리만 API 키를 붙여 0x로 전달하고 키를 서버 밖으로 내보내지 않는다", () => {
  describe("같은 사이트 요청만 받는다", () => {
    /**
     * @spec DoD-25
     * @given RPC 프록시 테스트와 같은 같은 사이트 표본(Origin이 Host와 일치, Host는 다르지만 Origin이 X-Forwarded-Host와 일치)과 엔드포인트(price, quote)를 하나씩 반복해 유효한 쿼리로 요청하고 ZEROX_API_KEY가 있다
     * @when GET /api/0x/[chainId]/price 또는 /quote를 호출한다
     * @then 상류로 요청을 전달한다
     * @then 상태 200을 돌려준다
     */
    it.todo("[DoD-25] Origin이 Host 또는 X-Forwarded-Host와 일치하면 같은 사이트로 보고 전달한다");

    /**
     * @spec DoD-25
     * @given RPC 프록시 테스트와 같은 거절 Origin 표본(Origin 없음, Host·X-Forwarded-Host와 모두 다른 사이트의 Origin, 같은 사이트 호스트를 부분 문자열로 포함한 Origin, 같은 사이트 호스트로 끝나는 다른 도메인 Origin, 포트가 다른 Origin, null Origin, 형식 오류 Origin)과 엔드포인트(price, quote)를 하나씩 반복해 그 외에는 유효한 요청을 보낸다
     * @when GET /api/0x/[chainId]/price 또는 /quote를 호출한다
     * @then 상태 403을 돌려준다
     * @then 상류 호출이 0회다
     */
    it.todo(
      "[DoD-25] 다른 사이트의 요청과 Origin 없는 요청은 403을 돌려주고 상류로 전달하지 않는다",
    );
  });

  describe("허용 쿼리만 인증·버전 헤더를 붙여 상류로 전달한다", () => {
    /**
     * @spec DoD-26 DoD-27 DoD-31
     * @given 서버 환경 변수 ZEROX_API_KEY가 있고, 같은 사이트에서 체인 경로 표본(Ethereum 1, Base 8453, Arbitrum 42161)과 엔드포인트(price, quote)를 하나씩 반복해 허용 쿼리(sellToken, buyToken, sellAmount, slippagePpm, taker)를 모두 담아 요청한다
     * @when GET /api/0x/[chainId]/price 또는 /quote를 호출한다
     * @then 상류 URL은 엔드포인트에 따라 https://api.0x.org/swap/allowance-holder/price 또는 /quote다
     * @then 상류 URL에 허용 쿼리 다섯 개가 요청 값 그대로 있다
     * @then 상류 쿼리 chainId가 경로의 체인 ID와 같다
     * @then 상류 URL에 허용 쿼리 5개와 경로에서 온 chainId 외의 쿼리가 없다
     * @then 상류 요청의 0x-api-key 헤더가 ZEROX_API_KEY 값이다
     * @then 상류 요청의 0x-version 헤더가 v2다
     * @then 상태 200과 상류 0x 응답 JSON을 그대로 돌려준다
     */
    it.todo(
      "[DoD-26][DoD-27][DoD-31] 허용 쿼리를 경로의 체인 ID, 인증·버전 헤더와 함께 0x 상류로 전달하고 0x 응답을 그대로 돌려준다",
    );

    /**
     * @spec DoD-26
     * @given 같은 사이트에서 유효한 허용 쿼리와 함께 허용 밖 쿼리 표본(swapFeeBps, swapFeeRecipient, excludedSources, 임의 이름의 쿼리, 클라이언트가 보낸 chainId(경로와 다른 값))을 담아 엔드포인트(price, quote)를 하나씩 반복해 요청하고 ZEROX_API_KEY가 있다
     * @when GET /api/0x/[chainId]/price 또는 /quote를 호출한다
     * @then 요청을 거절하지 않고 상류로 전달한다
     * @then 상류 URL에 허용 쿼리 5개와 경로에서 온 chainId 외의 쿼리가 없다
     * @then 상류 chainId는 경로 값이다
     */
    it.todo("[DoD-26] 허용 밖 쿼리는 거절하지 않고 상류 URL에서 뺀다");

    /**
     * @spec DoD-26
     * @given 같은 사이트에서 선택 쿼리 경계 표본(price에 taker 없음, slippagePpm이 "0", slippagePpm 없음)을 하나씩 반복해 그 외에는 유효한 요청을 보내고 ZEROX_API_KEY가 있다
     * @when GET /api/0x/[chainId]/price 또는 /quote를 호출한다
     * @then 상태 400이 아니고 상류로 전달한다
     * @then 상류 URL에 허용 쿼리 5개와 경로에서 온 chainId 외의 쿼리가 없다
     */
    it.todo("[DoD-26] price의 taker 생략과 0 이상 정수 slippagePpm은 쿼리 오류가 아니다");

    /**
     * @spec DoD-26
     * @given 같은 사이트에서 §4.1 쿼리 오류 표본(sellToken·buyToken·sellAmount 각각 누락, quote의 taker 누락, sellToken·buyToken·taker 각각이 0x와 hex 40자가 아님(0x 없음, hex 39자, hex 41자, hex 아닌 문자), sellAmount가 양의 정수 문자열이 아님(0, 음수, 소수, 지수 표기, 숫자 아닌 문자, 빈 문자열), slippagePpm이 0 이상의 정수 문자열이 아님(음수, 소수, 숫자 아닌 문자, 빈 문자열))을 하나씩 반복해 요청하고 ZEROX_API_KEY가 있다. quote의 taker 누락 표본은 quote 엔드포인트로만, 나머지 표본은 price·quote 두 엔드포인트로 각각 보낸다
     * @when GET /api/0x/[chainId]/price 또는 /quote를 호출한다
     * @then 상태 400을 돌려준다
     * @then 상류 호출이 0회다
     */
    it.todo("[DoD-26] §4.1 쿼리 오류는 400을 돌려주고 상류로 전달하지 않는다");
  });

  describe("거절 조건이 겹치면 체인, Origin, 쿼리, 키, 상류 순서로 판정한다", () => {
    /**
     * @spec DoD-25
     * @given 지원하지 않는 chainId에 다른 사이트 Origin을 함께 담아 요청한다
     * @when GET /api/0x/[chainId]/quote를 호출한다
     * @then 상태 404를 돌려준다
     * @then 상류 호출이 0회다
     */
    it.todo("[DoD-25] 체인 판정이 Origin 판정보다 먼저다");

    /**
     * @spec DoD-25 DoD-26
     * @given 지원 체인에 다른 사이트 Origin과 쿼리 오류(sellAmount 누락)를 함께 담아 요청한다
     * @when GET /api/0x/[chainId]/quote를 호출한다
     * @then 상태 403을 돌려준다
     * @then 상류 호출이 0회다
     */
    it.todo("[DoD-25][DoD-26] Origin 판정이 쿼리 판정보다 먼저다");

    /**
     * @spec DoD-26 EC-5
     * @given 같은 사이트에서 지원 체인에 쿼리 오류(sellAmount 누락)를 담아 요청하고 ZEROX_API_KEY가 없다
     * @when GET /api/0x/[chainId]/quote를 호출한다
     * @then 상태 400을 돌려준다
     * @then 상류 호출이 0회다
     */
    it.todo("[DoD-26][EC-5] 쿼리 판정이 키 판정보다 먼저다");
  });

  describe("0x를 쓸 수 없으면 원인별 오류 상태를 돌려준다", () => {
    /**
     * @spec EC-5
     * @given 같은 사이트에서 유효한 쿼리로 요청하고, 키 표본(ZEROX_API_KEY 없음, 빈 값)을 하나씩 반복한다
     * @when GET /api/0x/[chainId]/price 또는 /quote를 호출한다
     * @then 상태 503을 돌려준다
     * @then 상류 호출이 0회다
     */
    it.todo("[EC-5] 키가 없으면 503을 돌려주고 상류로 전달하지 않는다");

    /**
     * @spec EC-5
     * @given ZEROX_API_KEY가 있고 같은 사이트에서 유효한 쿼리로 요청하며, 상류 실패 표본(4xx, 5xx, 429, 네트워크 오류, 상태 200의 비JSON 본문)을 하나씩 반복한다. 상류 오류 본문에는 키 값을 넣은 표본을 포함한다
     * @when GET /api/0x/[chainId]/price 또는 /quote를 호출한다
     * @then 상태 502를 돌려준다
     * @then 응답 본문과 헤더에 ZEROX_API_KEY 값이 없다
     */
    it.todo(
      "[EC-5] 상류 HTTP 오류·429·네트워크 오류·비JSON 응답은 502를 돌려주고 키를 노출하지 않는다",
    );

    /**
     * @spec EC-2 EC-5
     * @given ZEROX_API_KEY가 있고 같은 사이트에서 유효한 쿼리로 요청하며, 상류가 응답하지 않은 채 가짜 타이머로 5초를 넘긴다
     * @when GET /api/0x/[chainId]/price 또는 /quote를 호출한다
     * @then 상태 504를 돌려준다
     * @then 응답 본문과 헤더에 ZEROX_API_KEY 값이 없다
     */
    it.todo("[EC-2][EC-5] 상류 요청이 5초를 넘기면 504를 돌려준다");

    /**
     * @spec EC-2
     * @given ZEROX_API_KEY가 있고 같은 사이트에서 유효한 쿼리로 요청하며, 상류가 가짜 타이머로 5초가 되기 직전에 성공 응답한다
     * @when GET /api/0x/[chainId]/price 또는 /quote를 호출한다
     * @then 상태 504가 아니라 200과 상류 0x 응답 JSON을 그대로 돌려준다
     */
    it.todo("[EC-2] 상류가 5초 안에 응답하면 시간 초과로 보지 않는다");
  });
});
