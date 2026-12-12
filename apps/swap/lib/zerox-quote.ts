import type { Address, Hex } from "viem";

import type { SupportedChainId } from "@/config/chains";
import type { Token } from "@/config/tokens";

import {
  ZEROX_ALLOWANCE_HOLDERS_BY_CHAIN,
  ZEROX_NATIVE_TOKEN_ADDRESS,
  type ZeroExEndpoint,
  getZeroExProxyPath,
} from "@/config/zerox";
import type { SlippageBps } from "@/lib/slippage";
import type {
  ZeroExFill,
  ZeroExRouteToken,
  ZeroExSwapQuote,
  ZeroExTransaction,
} from "@/lib/swap-quote";
import { isNativeToken } from "@/lib/token-amount";

// ─── 요청 ─────────────────────────────────────────────────────────

// 1 bps = 100 ppm.
const PPM_PER_BPS = 100;

/**
 * F4 슬리피지(bps)를 0x `slippagePpm`으로 바꾼다(0.1% → 1000, 0.5% → 5000, 1.0% → 10000, DoD-8).
 */
export function slippageBpsToPpm(slippageBps: SlippageBps): number {
  return slippageBps * PPM_PER_BPS;
}

/**
 * 0x 요청의 토큰 주소. ETH는 0x ETH 표기(§4.1), 그 밖의 토큰은 주소 그대로다.
 */
export function getZeroExTokenAddress(token: Pick<Token, "address">): Address {
  return isNativeToken(token) ? ZEROX_NATIVE_TOKEN_ADDRESS : token.address;
}

export type ZeroExQuoteRequest = {
  chainId: SupportedChainId;
  // `taker`가 있으면 `quote`, 없으면 `price`다(DoD-1·4).
  endpoint: ZeroExEndpoint;
  // 0x 표기 주소(ETH는 `ZEROX_NATIVE_TOKEN_ADDRESS`).
  sellToken: Address;
  buyToken: Address;
  sellAmount: bigint;
  slippagePpm: number;
  // 연결 계정. 미연결이면 `null`이다.
  taker: Address | null;
};

export type ZeroExQuoteRequestParams = {
  chainId: SupportedChainId;
  tokenIn: Pick<Token, "address">;
  tokenOut: Pick<Token, "address">;
  amountInRaw: bigint;
  slippageBps: SlippageBps;
  // 연결 계정. 미연결이면 `null`.
  taker: Address | null;
};

/**
 * 0x 요청. 연결 계정이 있으면 `quote`(`taker` = 연결 계정, DoD-1), 없으면 `price`다(DoD-4).
 */
export function buildZeroExQuoteRequest({
  chainId,
  tokenIn,
  tokenOut,
  amountInRaw,
  slippageBps,
  taker,
}: ZeroExQuoteRequestParams): ZeroExQuoteRequest {
  return {
    chainId,
    endpoint: taker === null ? "price" : "quote",
    sellToken: getZeroExTokenAddress(tokenIn),
    buyToken: getZeroExTokenAddress(tokenOut),
    sellAmount: amountInRaw,
    slippagePpm: slippageBpsToPpm(slippageBps),
    taker,
  };
}

// 받는 금액 지정 0x 요청(exact-output 스펙 AC-009). `sellAmount` 대신 `buyAmount`(지정 받는 금액)를 보낸다.
export type ZeroExBuyQuoteRequest = {
  tradeType: "exact-out";
  chainId: SupportedChainId;
  // `taker`가 있으면 `quote`, 없으면 `price`다(F13 DoD-1·4).
  endpoint: ZeroExEndpoint;
  // 0x 표기 주소(ETH는 `ZEROX_NATIVE_TOKEN_ADDRESS`).
  sellToken: Address;
  buyToken: Address;
  buyAmount: bigint;
  slippagePpm: number;
  // 연결 계정. 미연결이면 `null`이다.
  taker: Address | null;
};

// 두 방향의 0x 요청. `tradeType`이 `"exact-out"`이면 받는 금액 지정, 없으면 보내는 금액 지정이다.
export type ZeroExAnyQuoteRequest = ZeroExQuoteRequest | ZeroExBuyQuoteRequest;

/**
 * 받는 금액 지정 0x 요청이면 참이다.
 */
export function isZeroExBuyQuoteRequest(
  request: ZeroExAnyQuoteRequest,
): request is ZeroExBuyQuoteRequest {
  return "tradeType" in request && request.tradeType === "exact-out";
}

export type ZeroExBuyQuoteRequestParams = {
  chainId: SupportedChainId;
  tokenIn: Pick<Token, "address">;
  tokenOut: Pick<Token, "address">;
  // 지정 받는 금액.
  amountOutRaw: bigint;
  slippageBps: SlippageBps;
  // 연결 계정. 미연결이면 `null`.
  taker: Address | null;
};

/**
 * 받는 금액 지정 0x 요청. 연결 계정이 있으면 `quote`(`taker` = 연결 계정), 없으면 `price`다(exact-output 스펙 AC-009).
 * `slippagePpm`은 보내는 금액 지정과 같은 변환이다(F13 DoD-8).
 */
export function buildZeroExBuyQuoteRequest({
  chainId,
  tokenIn,
  tokenOut,
  amountOutRaw,
  slippageBps,
  taker,
}: ZeroExBuyQuoteRequestParams): ZeroExBuyQuoteRequest {
  return {
    tradeType: "exact-out",
    chainId,
    endpoint: taker === null ? "price" : "quote",
    sellToken: getZeroExTokenAddress(tokenIn),
    buyToken: getZeroExTokenAddress(tokenOut),
    buyAmount: amountOutRaw,
    slippagePpm: slippageBpsToPpm(slippageBps),
    taker,
  };
}

/**
 * 0x 프록시 요청 쿼리(§4.1 허용 쿼리). `taker`는 `quote`일 때만 싣는다. 체인은 경로로 정해진다.
 * 받는 금액 지정 요청은 `sellAmount` 자리에 `buyAmount`를 싣고 `sellAmount`는 싣지 않는다(exact-output 스펙 AC-009).
 * 보내는 금액 지정 요청의 쿼리 이름과 순서는 그대로다.
 */
export function buildZeroExQuerySearchParams(request: ZeroExAnyQuoteRequest): URLSearchParams {
  const params = new URLSearchParams({
    sellToken: request.sellToken,
    buyToken: request.buyToken,
  });
  if (isZeroExBuyQuoteRequest(request)) {
    params.set("buyAmount", request.buyAmount.toString());
  } else {
    params.set("sellAmount", request.sellAmount.toString());
  }
  params.set("slippagePpm", request.slippagePpm.toString());
  if (request.endpoint === "quote" && request.taker !== null) {
    params.set("taker", request.taker);
  }
  return params;
}

/**
 * 0x 프록시 요청 URL(경로 + 쿼리).
 */
export function getZeroExQuoteUrl(request: ZeroExAnyQuoteRequest): string {
  return `${getZeroExProxyPath(request.chainId, request.endpoint)}?${buildZeroExQuerySearchParams(request).toString()}`;
}

// ─── 응답 파싱·검증 ────────────────────────────────────────────────

// 가격 영향은 단가를 알아야 정해지므로 파싱 결과에는 없다(`lib/swap-route.ts`).
export type ZeroExParsedQuote = Omit<ZeroExSwapQuote, "priceImpactBps">;

export type ZeroExParseResult =
  | { status: "ok"; quote: ZeroExParsedQuote }
  // `liquidityAvailable: false`(EC-8·9). 검증 실패가 아니다.
  | { status: "no-liquidity" }
  // 응답 형태 오류, 요청과 다른 토큰·금액(EC-6), 허용 목록 밖 주소(EC-7).
  | { status: "invalid" };

const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;
const HEX_PATTERN = /^0x[0-9a-fA-F]*$/;
const UINT_PATTERN = /^\d+$/;

const INVALID: ZeroExParseResult = { status: "invalid" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asAddress(value: unknown): Address | null {
  return typeof value === "string" && ADDRESS_PATTERN.test(value) ? (value as Address) : null;
}

function asUint(value: unknown): bigint | null {
  return typeof value === "string" && UINT_PATTERN.test(value) ? BigInt(value) : null;
}

function isSameAddress(a: Address, b: Address): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function isZeroExNativeToken(address: Address): boolean {
  return isSameAddress(address, ZEROX_NATIVE_TOKEN_ADDRESS);
}

/**
 * 선택 체인의 AllowanceHolder 허용 목록 주소이면 참이다(주소 대소문자 무관, §4.2).
 */
export function isAllowedZeroExTarget(chainId: SupportedChainId, address: Address): boolean {
  return ZEROX_ALLOWANCE_HOLDERS_BY_CHAIN[chainId].some((allowed) =>
    isSameAddress(allowed, address),
  );
}

function parseFills(value: unknown): ZeroExFill[] | null {
  if (!Array.isArray(value)) return null;
  const fills: ZeroExFill[] = [];
  for (const item of value) {
    if (!isRecord(item)) return null;
    const from = asAddress(item.from);
    const to = asAddress(item.to);
    if (from === null || to === null) return null;
    if (typeof item.source !== "string" || typeof item.proportionBps !== "string") return null;
    fills.push({ from, to, source: item.source, proportionBps: item.proportionBps });
  }
  return fills;
}

function parseRouteTokens(value: unknown): ZeroExRouteToken[] | null {
  if (!Array.isArray(value)) return null;
  const tokens: ZeroExRouteToken[] = [];
  for (const item of value) {
    if (!isRecord(item)) return null;
    const address = asAddress(item.address);
    if (address === null || typeof item.symbol !== "string") return null;
    tokens.push({ address, symbol: item.symbol });
  }
  return tokens;
}

function parseTransaction(value: unknown): ZeroExTransaction | null {
  if (!isRecord(value)) return null;
  const to = asAddress(value.to);
  const amount = asUint(value.value);
  if (to === null || amount === null) return null;
  if (typeof value.data !== "string" || !HEX_PATTERN.test(value.data)) return null;
  return { to, data: value.data as Hex, value: amount };
}

// 응답 금액 검증 결과. 받는 금액 지정이면 `amountIn`(예상 보낼 양)·`amountInMaximum`(최대 지불량)이 있다.
type ZeroExParsedAmounts = {
  amountOut: bigint;
  minBuyAmount: bigint;
  amountIn?: bigint;
  amountInMaximum?: bigint;
};

// 보내는 금액 지정: 응답 `sellAmount` = 요청 `sellAmount`(EC-6), `buyAmount`·`minBuyAmount`는 정수 문자열.
function parseExactInAmounts(
  json: Record<string, unknown>,
  request: ZeroExQuoteRequest,
): ZeroExParsedAmounts | null {
  const sellAmount = asUint(json.sellAmount);
  if (sellAmount === null || sellAmount !== request.sellAmount) return null;

  const buyAmount = asUint(json.buyAmount);
  const minBuyAmount = asUint(json.minBuyAmount);
  if (buyAmount === null || minBuyAmount === null) return null;
  return { amountOut: buyAmount, minBuyAmount };
}

// 받는 금액 지정(exact-output 스펙 §4.2, EC-05): 응답 `buyAmount` = 요청 `buyAmount`이고,
// `sellAmount`·`maxSellAmount`는 0보다 큰 정수 문자열이며 `maxSellAmount` ≥ `sellAmount`다.
// 받는 양이 고정이라 `minBuyAmount`는 읽지 않고 `buyAmount`로 채운다.
function parseExactOutAmounts(
  json: Record<string, unknown>,
  request: ZeroExBuyQuoteRequest,
): ZeroExParsedAmounts | null {
  const buyAmount = asUint(json.buyAmount);
  if (buyAmount === null || buyAmount !== request.buyAmount) return null;

  const sellAmount = asUint(json.sellAmount);
  const maxSellAmount = asUint(json.maxSellAmount);
  if (sellAmount === null || maxSellAmount === null) return null;
  if (sellAmount <= 0n || maxSellAmount <= 0n) return null;
  if (maxSellAmount < sellAmount) return null;
  return {
    amountOut: buyAmount,
    minBuyAmount: buyAmount,
    amountIn: sellAmount,
    amountInMaximum: maxSellAmount,
  };
}

/**
 * 0x 응답 JSON을 요청에 대해 파싱·검증한다.
 * - `liquidityAvailable: false`이면 유동성 없음이다(EC-9).
 * - 보내는 토큰·받는 토큰이 요청과 다르면 검증 실패다. 체인은 비교하지 않는다(EC-6).
 * - 보내는 금액 지정이면 보내는 금액이 요청과 달라도 검증 실패다(EC-6).
 * - 받는 금액 지정이면 받는 금액이 요청과 다르거나, `sellAmount`·`maxSellAmount`가 0보다 큰 정수 문자열이 아니거나,
 *   `maxSellAmount` < `sellAmount`이면 검증 실패다(exact-output 스펙 §4.2, EC-05).
 *   결과 quote의 `amountIn`은 `sellAmount`, `amountInMaximum`은 `maxSellAmount`, `minBuyAmount`는 `buyAmount`다.
 * - 보내는 토큰이 ERC-20이면 `allowanceTarget`이 허용 목록 안이어야 한다. ETH이면 검사하지 않고 `null`로 둔다(EC-7).
 * - `quote` 응답은 `transaction`이 있어야 하고 `transaction.to`가 허용 목록 안이어야 한다(EC-7).
 *   `price` 응답은 `transaction`을 보지 않는다(EC-26).
 */
export function parseZeroExQuoteResponse(
  json: unknown,
  request: ZeroExAnyQuoteRequest,
): ZeroExParseResult {
  if (!isRecord(json)) return INVALID;
  if (json.liquidityAvailable === false) return { status: "no-liquidity" };
  if (json.liquidityAvailable !== true) return INVALID;

  // EC-6: 토큰 일치.
  const sellToken = asAddress(json.sellToken);
  const buyToken = asAddress(json.buyToken);
  if (sellToken === null || buyToken === null) return INVALID;
  if (!isSameAddress(sellToken, request.sellToken)) return INVALID;
  if (!isSameAddress(buyToken, request.buyToken)) return INVALID;

  // EC-6·exact-output EC-05: 지정 금액 일치와 금액 형식.
  const amounts = isZeroExBuyQuoteRequest(request)
    ? parseExactOutAmounts(json, request)
    : parseExactInAmounts(json, request);
  if (amounts === null) return INVALID;

  // EC-7: ERC-20 입력의 allowanceTarget.
  let allowanceTarget: Address | null = null;
  if (!isZeroExNativeToken(request.sellToken)) {
    allowanceTarget = asAddress(json.allowanceTarget);
    if (allowanceTarget === null || !isAllowedZeroExTarget(request.chainId, allowanceTarget)) {
      return INVALID;
    }
  }

  if (!isRecord(json.route)) return INVALID;
  const fills = parseFills(json.route.fills);
  const tokens = parseRouteTokens(json.route.tokens);
  if (fills === null || tokens === null) return INVALID;

  const quote: ZeroExParsedQuote = {
    source: "0x",
    amountOut: amounts.amountOut,
    minBuyAmount: amounts.minBuyAmount,
    fills,
    tokens,
    allowanceTarget,
  };
  if (amounts.amountIn !== undefined) quote.amountIn = amounts.amountIn;
  if (amounts.amountInMaximum !== undefined) quote.amountInMaximum = amounts.amountInMaximum;

  // route-panel EC-04: 블록 번호는 표시용이다. 형식이 맞지 않으면 생략하고 검증 결과는 바꾸지 않는다.
  const blockNumber = asUint(json.blockNumber);
  if (blockNumber !== null) quote.blockNumber = blockNumber.toString();

  // EC-7·EC-26: transaction.to는 quote 응답에만 검사한다.
  if (request.endpoint === "quote") {
    const transaction = parseTransaction(json.transaction);
    if (transaction === null || !isAllowedZeroExTarget(request.chainId, transaction.to)) {
      return INVALID;
    }
    quote.transaction = transaction;
  }

  return { status: "ok", quote };
}

/**
 * 0x 경로의 경유 토큰. `route.tokens`에서 보내는 토큰·받는 토큰을 뺀 나머지다(DoD-13, 대소문자 무관).
 */
export function getZeroExViaTokens(
  tokens: readonly ZeroExRouteToken[],
  request: Pick<ZeroExQuoteRequest, "sellToken" | "buyToken">,
): ZeroExRouteToken[] {
  return tokens.filter(
    (token) =>
      !isSameAddress(token.address, request.sellToken) &&
      !isSameAddress(token.address, request.buyToken),
  );
}
