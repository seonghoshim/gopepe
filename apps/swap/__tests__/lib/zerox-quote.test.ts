import { type Address, getAddress } from "viem";
import { mainnet } from "viem/chains";
import { describe, expect, it } from "vitest";

import type { SlippageBps } from "@/lib/slippage";

import { ZEROX_ALLOWANCE_HOLDERS_BY_CHAIN, ZEROX_NATIVE_TOKEN_ADDRESS } from "@/config/zerox";
import {
  type ZeroExQuoteRequest,
  buildZeroExQuerySearchParams,
  buildZeroExQuoteRequest,
  parseZeroExQuoteResponse,
} from "@/lib/zerox-quote";

// 골격(T-10). 0x 요청 쿼리의 슬리피지 변환과 0x 응답 파싱·검증(토큰·금액 일치, 허용 목록, /price·/quote 차이, 유동성 없음)의 순수 규칙만 다룬다.
// 판정 방법: 정적 표본을 순수 함수에 넣고 결과를 스펙 리터럴이나 테스트 쪽 계산과 비교한다. 기대값은 구현 출력에서 베끼지 않는다.
// 검증 실패 견적으로 승인·전송하지 않는 화면 쪽 결과(EC-7)는 통합 테스트(T-14)가 맡는다.

const CHAIN_ID = mainnet.id;
// §4.2 허용 목록 주소(설정 값 그대로).
const ALLOWANCE_HOLDER: Address = ZEROX_ALLOWANCE_HOLDERS_BY_CHAIN[CHAIN_ID][0];
const OUTSIDE_ADDRESS: Address = "0x1111111111111111111111111111111111111111";

const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const DAI: Address = "0x6B175474E89094C44Da98b954EedeAC495271d0F";
const TAKER: Address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

const SELL_AMOUNT = 1_000_000_000n;
const BUY_AMOUNT = 400_000_000_000_000_000n;
const MIN_BUY_AMOUNT = 398_000_000_000_000_000n;

type ResponseJson = Record<string, unknown>;

function quoteRequest(overrides: Partial<ZeroExQuoteRequest> = {}): ZeroExQuoteRequest {
  return {
    chainId: CHAIN_ID,
    endpoint: "quote",
    sellToken: USDC,
    buyToken: WETH,
    sellAmount: SELL_AMOUNT,
    slippagePpm: 5000,
    taker: TAKER,
    ...overrides,
  };
}

function priceRequest(overrides: Partial<ZeroExQuoteRequest> = {}): ZeroExQuoteRequest {
  return quoteRequest({ endpoint: "price", taker: null, ...overrides });
}

function ethSellRequest(base: ZeroExQuoteRequest): ZeroExQuoteRequest {
  return { ...base, sellToken: ZEROX_NATIVE_TOKEN_ADDRESS };
}

// 0x v2 /price 응답 형태(유동성 있음). 보내는 토큰이 ETH이면 allowanceTarget은 null이다(계획 T-1 (a)).
function priceResponse(request: ZeroExQuoteRequest, overrides: ResponseJson = {}): ResponseJson {
  const isEthSell = request.sellToken.toLowerCase() === ZEROX_NATIVE_TOKEN_ADDRESS.toLowerCase();
  return {
    allowanceTarget: isEthSell ? null : ALLOWANCE_HOLDER,
    blockNumber: "21000000",
    buyAmount: BUY_AMOUNT.toString(),
    buyToken: request.buyToken,
    fees: { integratorFee: null, zeroExFee: null, gasFee: null },
    gas: "180000",
    gasPrice: "20000000000",
    issues: {
      allowance: null,
      balance: null,
      simulationIncomplete: false,
      invalidSourcesPassed: [],
    },
    liquidityAvailable: true,
    minBuyAmount: MIN_BUY_AMOUNT.toString(),
    route: {
      fills: [
        {
          from: request.sellToken,
          to: request.buyToken,
          source: "Uniswap_V3",
          proportionBps: "10000",
        },
      ],
      tokens: [
        { address: request.sellToken, symbol: "IN" },
        { address: request.buyToken, symbol: "OUT" },
      ],
    },
    sellAmount: request.sellAmount.toString(),
    sellToken: request.sellToken,
    totalNetworkFee: "3600000000000000",
    zid: "0x1234567890abcdef12345678",
    ...overrides,
  };
}

// 0x v2 /quote 응답 형태. /price 형태에 transaction이 더해진다.
function quoteResponse(request: ZeroExQuoteRequest, overrides: ResponseJson = {}): ResponseJson {
  const isEthSell = request.sellToken.toLowerCase() === ZEROX_NATIVE_TOKEN_ADDRESS.toLowerCase();
  return priceResponse(request, {
    transaction: {
      to: ALLOWANCE_HOLDER,
      data: "0x2213bc0b",
      gas: "180000",
      gasPrice: "20000000000",
      value: isEthSell ? request.sellAmount.toString() : "0",
    },
    ...overrides,
  });
}

function withTransactionTo(response: ResponseJson, to: Address): ResponseJson {
  return { ...response, transaction: { ...(response.transaction as ResponseJson), to } };
}

describe("0x 견적 — 요청한 조건과 허용된 컨트랙트로만 0x 응답을 받아들인다", () => {
  describe("슬리피지 설정을 0x 요청에 싣는다", () => {
    /**
     * @spec DoD-8
     * @given F4 슬리피지 프리셋 표본(0.1%, 0.5%, 1.0%)을 하나씩 반복해 0x 요청 입력을 만든다. 이 파일이 변환 표본 목록의 단일 출처이고, 통합(__tests__/swap/zerox-quote-read.test.tsx)은 이 목록 중 1.0%만 요청 값으로 확인한다
     * @when 0x 요청 쿼리를 만든다
     * @then slippagePpm은 0.1%이면 1000, 0.5%이면 5000, 1.0%이면 10000이다
     */
    it("[DoD-8] slippagePpm은 F4 슬리피지 설정값을 ppm으로 나타낸 값이다", () => {
      const samples: [SlippageBps, string][] = [
        [10, "1000"],
        [50, "5000"],
        [100, "10000"],
      ];
      for (const [slippageBps, expectedPpm] of samples) {
        for (const taker of [null, TAKER]) {
          const label = `슬리피지 ${slippageBps}bps / taker ${String(taker)}`;
          const request = buildZeroExQuoteRequest({
            chainId: CHAIN_ID,
            tokenIn: { address: USDC },
            tokenOut: { address: WETH },
            amountInRaw: SELL_AMOUNT,
            slippageBps,
            taker,
          });

          const query = buildZeroExQuerySearchParams(request);

          expect(query.get("slippagePpm"), label).toBe(expectedPpm);
        }
      }
    });
  });

  describe("응답이 요청과 같고 주소가 허용 목록 안일 때", () => {
    /**
     * @spec EC-6 EC-7
     * @given /quote 응답이고 보내는 토큰이 ERC-20이며 보내는 토큰, 받는 토큰, 보내는 금액이 요청과 같고 allowanceTarget과 transaction.to가 모두 §4.2 허용 목록 주소다. 허용 목록 주소 표기 표본(허용 목록과 같은 표기, 소문자 표기, 대소문자 혼합 체크섬 표기)과 토큰 주소 표기 표본(응답과 요청의 표기가 소문자·체크섬으로 서로 다름)을 하나씩 반복한다. 응답에 체인 필드가 없으므로 체인은 비교 입력이 아니다
     * @when 0x 응답을 요청에 대해 검증한다
     * @then 응답 검증 실패가 아니다
     */
    it("[EC-6][EC-7] 토큰·보내는 금액이 요청과 같고 두 주소가 허용 목록 안이면 받아들인다", () => {
      const holderForms: [string, Address][] = [
        ["허용 목록 표기", ALLOWANCE_HOLDER],
        ["소문자", ALLOWANCE_HOLDER.toLowerCase() as Address],
        ["체크섬", getAddress(ALLOWANCE_HOLDER.toLowerCase())],
      ];
      const tokenForms: {
        label: string;
        request: ZeroExQuoteRequest;
        responseTokens: [Address, Address];
      }[] = [
        { label: "토큰 표기 같음", request: quoteRequest(), responseTokens: [USDC, WETH] },
        {
          label: "요청 체크섬 / 응답 소문자",
          request: quoteRequest(),
          responseTokens: [USDC.toLowerCase() as Address, WETH.toLowerCase() as Address],
        },
        {
          label: "요청 소문자 / 응답 체크섬",
          request: quoteRequest({
            sellToken: USDC.toLowerCase() as Address,
            buyToken: WETH.toLowerCase() as Address,
          }),
          responseTokens: [USDC, WETH],
        },
      ];
      for (const [holderLabel, holder] of holderForms) {
        for (const tokenForm of tokenForms) {
          const label = `${holderLabel} / ${tokenForm.label}`;
          const [sellToken, buyToken] = tokenForm.responseTokens;
          const response = withTransactionTo(
            quoteResponse(tokenForm.request, { allowanceTarget: holder, sellToken, buyToken }),
            holder,
          );

          const result = parseZeroExQuoteResponse(response, tokenForm.request);

          expect(result.status, label).toBe("ok");
        }
      }
    });
  });

  describe("응답이 요청한 토큰·금액과 다를 때", () => {
    /**
     * @spec EC-6
     * @given /quote 응답이고, 요청과 다른 응답 표본(보내는 토큰만 다름, 받는 토큰만 다름, 보내는 금액만 다름)을 하나씩 반복하고, 그 밖의 필드는 요청과 일치하고 주소는 허용 목록 안이다
     * @when 0x 응답을 요청에 대해 검증한다
     * @then 응답 검증 실패다
     */
    it("[EC-6] 토큰 또는 보내는 금액이 요청과 다르면 응답 검증 실패다", () => {
      const request = quoteRequest();
      const samples: [string, ResponseJson][] = [
        ["보내는 토큰만 다름", quoteResponse(request, { sellToken: DAI })],
        ["받는 토큰만 다름", quoteResponse(request, { buyToken: DAI })],
        [
          "보내는 금액만 다름",
          quoteResponse(request, { sellAmount: (SELL_AMOUNT + 1n).toString() }),
        ],
      ];
      for (const [label, response] of samples) {
        const result = parseZeroExQuoteResponse(response, request);

        expect(result.status, label).toBe("invalid");
      }
    });
  });

  describe("응답의 컨트랙트 주소가 허용 목록 밖일 때", () => {
    /**
     * @spec EC-7
     * @given /quote 응답이고, 허용 목록 밖 주소 표본(보내는 토큰이 ERC-20이고 allowanceTarget만 목록 밖, 보내는 토큰이 ERC-20이고 transaction.to만 목록 밖, 보내는 토큰이 ETH이고 transaction.to가 목록 밖)을 하나씩 반복하고, 토큰·금액은 요청과 같다
     * @when 0x 응답을 요청에 대해 검증한다
     * @then 응답 검증 실패다
     */
    it("[EC-7] allowanceTarget 또는 transaction.to가 허용 목록 밖이면 응답 검증 실패다", () => {
      const erc20 = quoteRequest();
      const eth = ethSellRequest(quoteRequest());
      const samples: [string, ZeroExQuoteRequest, ResponseJson][] = [
        [
          "ERC-20 / allowanceTarget만 목록 밖",
          erc20,
          quoteResponse(erc20, { allowanceTarget: OUTSIDE_ADDRESS }),
        ],
        [
          "ERC-20 / transaction.to만 목록 밖",
          erc20,
          withTransactionTo(quoteResponse(erc20), OUTSIDE_ADDRESS),
        ],
        [
          "ETH / transaction.to 목록 밖",
          eth,
          withTransactionTo(quoteResponse(eth), OUTSIDE_ADDRESS),
        ],
      ];
      for (const [label, request, response] of samples) {
        const result = parseZeroExQuoteResponse(response, request);

        expect(result.status, label).toBe("invalid");
      }
    });

    /**
     * @spec EC-7
     * @given /quote 응답이고 보내는 토큰이 ETH이며 transaction.to는 허용 목록 주소이고, allowanceTarget 표본(허용 목록 밖 주소, 허용 목록 주소, null)을 하나씩 반복한다
     * @when 0x 응답을 요청에 대해 검증한다
     * @then allowanceTarget과 무관하게 응답 검증 실패가 아니다
     */
    it("[EC-7] 보내는 토큰이 ETH이면 allowanceTarget을 검사하지 않고 transaction.to만 검사한다", () => {
      const request = ethSellRequest(quoteRequest());
      const targets: [string, Address | null][] = [
        ["목록 밖", OUTSIDE_ADDRESS],
        ["목록 안", ALLOWANCE_HOLDER],
        ["null", null],
      ];
      for (const [label, allowanceTarget] of targets) {
        const response = quoteResponse(request, { allowanceTarget });

        const result = parseZeroExQuoteResponse(response, request);

        expect(result.status, label).toBe("ok");
      }
    });
  });

  describe("/price 응답은 transaction 없이 검증한다", () => {
    /**
     * @spec EC-26
     * @given transaction이 없는 /price 응답이고 보내는 토큰, 받는 토큰, 보내는 금액이 요청과 같다. 표본(보내는 토큰이 ERC-20이고 allowanceTarget이 허용 목록 안, 보내는 토큰이 ETH)을 하나씩 반복한다
     * @when 0x 응답을 /price 요청에 대해 검증한다
     * @then 응답 검증 실패가 아니다
     */
    it("[EC-26] transaction이 없는 /price 응답은 토큰·금액과 ERC-20 allowanceTarget이 맞으면 받아들인다", () => {
      const erc20 = priceRequest();
      const eth = ethSellRequest(priceRequest());
      const samples: [string, ZeroExQuoteRequest, ResponseJson][] = [
        ["ERC-20 / allowanceTarget 목록 안", erc20, priceResponse(erc20)],
        ["ETH", eth, priceResponse(eth)],
      ];
      for (const [label, request, response] of samples) {
        // 표본 확인: transaction이 없다.
        expect(Object.hasOwn(response, "transaction"), label).toBe(false);

        const result = parseZeroExQuoteResponse(response, request);

        expect(result.status, label).toBe("ok");
      }
    });

    /**
     * @spec EC-26 EC-6 EC-7
     * @given transaction이 없는 /price 응답이고, 표본(보내는 토큰이 ERC-20이고 allowanceTarget이 허용 목록 밖, 보내는 토큰만 요청과 다름, 받는 토큰만 요청과 다름, 보내는 금액만 요청과 다름)을 하나씩 반복한다
     * @when 0x 응답을 /price 요청에 대해 검증한다
     * @then 응답 검증 실패다
     */
    it("[EC-26][EC-6][EC-7] /price 응답도 ERC-20 allowanceTarget이 목록 밖이거나 토큰·금액이 다르면 검증 실패다", () => {
      const request = priceRequest();
      const samples: [string, ResponseJson][] = [
        [
          "ERC-20 allowanceTarget 목록 밖",
          priceResponse(request, { allowanceTarget: OUTSIDE_ADDRESS }),
        ],
        ["보내는 토큰만 다름", priceResponse(request, { sellToken: DAI })],
        ["받는 토큰만 다름", priceResponse(request, { buyToken: DAI })],
        [
          "보내는 금액만 다름",
          priceResponse(request, { sellAmount: (SELL_AMOUNT + 1n).toString() }),
        ],
      ];
      for (const [label, response] of samples) {
        expect(Object.hasOwn(response, "transaction"), label).toBe(false);

        const result = parseZeroExQuoteResponse(response, request);

        expect(result.status, label).toBe("invalid");
      }
    });
  });

  describe("유동성이 없다는 응답", () => {
    /**
     * @spec EC-9
     * @given 필드가 liquidityAvailable: false와 zid뿐인 응답이고, 엔드포인트 표본(/price, /quote)을 하나씩 반복한다
     * @when 0x 응답을 요청에 대해 파싱·검증한다
     * @then 응답 검증 실패가 아니라 유동성 없음으로 구분한다
     */
    it("[EC-9] liquidityAvailable이 false인 응답은 검증 실패가 아니라 유동성 없음이다", () => {
      const response: ResponseJson = {
        liquidityAvailable: false,
        zid: "0x1234567890abcdef12345678",
      };
      for (const request of [priceRequest(), quoteRequest()]) {
        const label = `/${request.endpoint}`;

        const result = parseZeroExQuoteResponse(response, request);

        expect(result.status, label).toBe("no-liquidity");
      }
    });
  });
});
