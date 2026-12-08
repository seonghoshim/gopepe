import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import type { Address } from "viem";
import { mainnet } from "viem/chains";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateConnectorFn } from "wagmi";

import { type WagmiConfig, createWagmiConfig } from "@/config/wagmi";
import { useTokenUsdPrice } from "@/hooks/use-token-usd-price";
import { useSwapQuote } from "@/providers/swap-quote-provider";

import {
  type BalanceRpcStub,
  type QuoteRule,
  type StubPrice,
  DEFAULT_SQRT_PRICE_X96_AFTER,
  allowanceWhen,
  defaultQuoteRule,
  expectedStubUsdPrice,
  installBalanceRpcStub,
  matchQuote,
  matchUsdPrice,
  sameAddress,
  stubRevertQuote,
  stubUsdMicros,
  usdPriceRuleWith,
} from "../support/rpc-balance-stub";
import {
  clearCookies,
  createNoopWagmiStorage,
  mockConnector,
  renderAppHook,
  settlePendingWork,
  waitUntil,
} from "../support/wagmi-harness";
import {
  type ZeroxFill,
  type ZeroxRouteToken,
  STUB_ALLOWANCE_HOLDER,
  matchZerox,
  zeroxReply,
} from "../support/zerox-stub";

// T-13(zerox-quote) 통합 테스트: 경로 표시·가격 영향.
// 앱 전체(실제 wagmi·Provider·화면)를 wagmi mock 커넥터로 Ethereum에 연결해 렌더링하고,
// 판정은 스펙 §4.4의 testid·data 속성(quote-route[data-source·data-fee·data-via·data-advantage-raw·data-zerox],
// quote-price-impact[data-severity], primary-button[data-state]), route-panel 스펙 §4.2의 testid·data 속성
// (route-panel, route-panel-route[data-role], route-panel-segment[data-from·data-to],
// route-panel-source[data-source·data-proportion-bps], route-panel-unavailable[data-reason])과
// useSwapQuote()의 status로 한다. 문구는 판정하지 않는다.
// 경로 상세 펼치기 판정은 route-panel AC-017에 따라 위 route-panel 판정으로 바꿨다.
// mock 경계(계획 §1, T-12와 같음): 실제 wagmi·Provider·화면, wagmi mock 커넥터, 전역 fetch URL 라우팅 스텁
// (견적·단가 aggregate3, allowance, 0x 프록시 응답 스텁), F9 단가 규칙·실패·붙잡기. 프록시 라우트는 거치지 않는다. vi.mock은 쓰지 않는다.
// 이 경계는 실제 0x 응답 형태를 증명하지 못한다.
// 데이터 격리: 테스트(표본)마다 config·RPC 스텁(0x 스텁 포함)·QueryClient를 새로 만들고 clearCookies를 부른다.
// 기대 주소는 제품 config를 쓰지 않고 리터럴로 적는다. V3 수령량은 테스트가 정한 고정 규칙 값, 가격 영향 표본의 받는 양은
// 스텁 단가 규칙으로 테스트가 따로 계산한 단가에서 만든다.

const CASE_TIMEOUT_MS = 60_000;
const MULTI_SAMPLE_TIMEOUT_MS = 240_000;
const READY_TIMEOUT_MS = 10_000;

let rpc: BalanceRpcStub;

beforeEach(() => {
  rpc = installBalanceRpcStub();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearCookies();
});

// 같은 case 안에서 표본마다 앱과 스텁을 새로 만든다.
function resetSample() {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearCookies();
  rpc = installBalanceRpcStub();
}

// ─── Ethereum 공식 주소(리터럴) ─────────────────────────────────────

const ETH: Address = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const DAI: Address = "0x6B175474E89094C44Da98b954EedeAC495271d0F";
const USDT: Address = "0xdAC17F958D2ee523a2206206994597C13D831ec7";
const LINK: Address = "0x514910771AF9Ca656af840dff83E8264EcF986CA";
// 스펙 §4.1(F5) Ethereum SwapRouter02
const ROUTER: Address = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";

const MAX_UINT256 = 2n ** 256n - 1n;
const ONE_ETH = 10n ** 18n;
const BPS = 10_000n;

// ─── V3 견적 규칙(테스트 쪽) ─────────────────────────────────────────

// V3 고정 수령량(받는 토큰 raw). 500 티어만 성공한다.
const V3_OUT = 3_000_000_000n;
const V3_FEE = 500;

const FIXED_V3_RULE: QuoteRule = {
  quote: (query) =>
    query.fee === V3_FEE
      ? { status: "ok", amountOut: V3_OUT, sqrtPriceX96After: DEFAULT_SQRT_PRICE_X96_AFTER }
      : stubRevertQuote(),
  slot0: defaultQuoteRule.slot0,
};

// 네 티어 모두 revert(V3 `no-route`). 0x만 성공하면 0x가 선택된다(DoD-3).
const NO_ROUTE_V3_RULE: QuoteRule = { quote: stubRevertQuote, slot0: defaultQuoteRule.slot0 };

// ─── 화면 ─────────────────────────────────────────────────────────

type Side = "in" | "out";

function field(side: Side): HTMLElement {
  const found = screen
    .getAllByTestId("token-field")
    .find((element) => element.getAttribute("data-side") === side);
  if (!found) throw new Error(`token-field[data-side="${side}"]가 없다`);
  return found;
}

function amountInput(): HTMLInputElement {
  return within(field("in")).getByTestId("amount-input") as HTMLInputElement;
}

function primaryState(): string | null {
  return screen.getByTestId("primary-button").getAttribute("data-state");
}

function quoteDetails(): HTMLElement {
  const details = screen.queryByTestId("quote-details");
  if (!details) throw new Error("quote-details가 없다");
  return details;
}

function route(): HTMLElement {
  return within(quoteDetails()).getByTestId("quote-route");
}

function severity(): string | null {
  return within(quoteDetails()).getByTestId("quote-price-impact").getAttribute("data-severity");
}

function tokenModal(): HTMLElement | null {
  return screen.queryByTestId("token-modal");
}

function optionRow(address: Address): HTMLElement {
  const modal = tokenModal();
  const row = modal
    ? within(modal)
        .queryAllByTestId("token-option")
        .find((element) =>
          sameAddress(element.getAttribute("data-token-address") ?? undefined, address),
        )
    : undefined;
  if (!row) throw new Error(`token-option ${address}가 없다`);
  return row;
}

async function chooseToken(side: Side, address: Address) {
  fireEvent.click(within(field(side)).getByTestId("token-button"));
  await waitUntil(() => expect(tokenModal()?.getAttribute("data-side")).toBe(side));
  fireEvent.click(optionRow(address));
  await waitUntil(() => expect(tokenModal()).toBeNull());
}

async function typeAmount(value: string) {
  fireEvent.change(amountInput(), { target: { value } });
  await waitUntil(() => expect(amountInput().value).toBe(value));
}

// ─── 렌더 ─────────────────────────────────────────────────────────

type Pair = { tokenIn: Address; tokenOut: Address };

// 견적 상태와 두 칸 토큰의 단가 상태(표본 전제 확인용)를 읽는다.
function probeHook(pair: Pair) {
  return () => ({
    quote: useSwapQuote(),
    priceIn: useTokenUsdPrice(mainnet.id, pair.tokenIn),
    priceOut: useTokenUsdPrice(mainnet.id, pair.tokenOut),
  });
}

function appConfig(connector: CreateConnectorFn): WagmiConfig {
  return createWagmiConfig({
    connectors: [connector],
    storage: createNoopWagmiStorage(),
    multiInjectedProviderDiscovery: false,
  });
}

// mock 커넥터로 Ethereum에 연결된 앱을 렌더링하고 페어·금액을 입력한다(보내는 칸 기본값은 ETH).
async function renderPair(pair: Pair, amount: string) {
  const config = appConfig(mockConnector({ defaultConnected: true, reconnect: true }));
  const view = renderAppHook(probeHook(pair), { config, initialChainId: mainnet.id });
  await waitUntil(
    () => expect(["select-token", "enter-amount"]).toContain(primaryState()),
    READY_TIMEOUT_MS,
  );
  if (!sameAddress(pair.tokenIn, ETH)) await chooseToken("in", pair.tokenIn);
  await chooseToken("out", pair.tokenOut);
  await typeAmount(amount);
  return view;
}

type View = Awaited<ReturnType<typeof renderPair>>;

// 견적이 `success`이고 경로 행에 선택 경로가 표시되기를 기다린다.
async function waitForRoute(view: View, label?: string) {
  await waitUntil(() => {
    expect(view.result.current.quote.status, label).toBe("success");
    expect(route().getAttribute("data-source"), label).not.toBeNull();
  }, READY_TIMEOUT_MS);
  await settlePendingWork();
}

const ETH_USDC: Pair = { tokenIn: ETH, tokenOut: USDC };

// ─── 기대값(테스트 쪽 계산) ──────────────────────────────────────

// 현재 스텁 단가 규칙으로 테스트가 따로 계산한 Ethereum 토큰 단가
function expectedPrice(token: Address, decimals: number): StubPrice {
  const expected = expectedStubUsdPrice(rpc.usdPriceRule(), {
    chainId: mainnet.id,
    token,
    decimals,
  });
  if (expected.status !== "success") throw new Error(`${token} 단가가 success가 아니다`);
  return expected.price;
}

// 토큰의 USDC 직접·WETH 경유 단가 견적을 모두 revert로 응답하는 단가 규칙(단가 없음)
function noPriceRule(token: Address): QuoteRule {
  return usdPriceRuleWith([
    { chainId: mainnet.id, tokenIn: token, tokenOut: USDC, quote: stubRevertQuote },
    { chainId: mainnet.id, tokenIn: token, tokenOut: WETH, quote: stubRevertQuote },
  ]);
}

function ceilDiv(a: bigint, b: bigint): bigint {
  return (a + b - 1n) / b;
}

describe("경로 표시 — 어느 경로가 얼마나 더 받는지 간단히, 0x 분할 경로는 자세히 본다", () => {
  describe("경로 행이 수수료 티어 행을 대체한다", () => {
    /**
     * @spec DoD-10
     * @given 견적이 성공한 상태다
     * @when 견적 정보를 본다
     * @then quote-route 행이 있다
     * @then quote-fee-tier 행이 없다
     */
    it(
      "[DoD-10] 견적 정보에 quote-route가 있고 quote-fee-tier가 없다",
      async () => {
        // 기본 환경: V3 고정 규칙, 0x는 기본 응답(503 키 없음)
        rpc.setQuoteRule(FIXED_V3_RULE);
        const view = await renderPair(ETH_USDC, "1");
        await waitForRoute(view);

        expect(within(quoteDetails()).queryAllByTestId("quote-route")).toHaveLength(1);
        expect(screen.queryByTestId("quote-fee-tier")).toBeNull();
      },
      CASE_TIMEOUT_MS,
    );
  });

  describe("경로 요약", () => {
    /**
     * @spec DoD-11 DoD-12
     * @given 선택 경로가 V3인 견적이다
     * @when 견적 정보를 본다
     * @then quote-route[data-source]는 v3다
     * @then quote-route[data-fee]는 선택된 V3 견적의 수수료 티어다
     */
    it(
      "[DoD-11][DoD-12] 선택 경로가 V3이면 data-fee에 수수료 티어를 표시한다",
      async () => {
        // V3 고정 규칙(500 티어만 성공), 0x는 V3보다 적게 받는다 → V3 선택
        rpc.setQuoteRule(FIXED_V3_RULE);
        rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: V3_OUT - 1_000n }));
        const view = await renderPair(ETH_USDC, "1");
        await waitForRoute(view);

        expect(route().getAttribute("data-source")).toBe("v3");
        expect(route().getAttribute("data-fee")).toBe(String(V3_FEE));
      },
      CASE_TIMEOUT_MS,
    );

    /**
     * @spec DoD-11 DoD-13
     * @given 선택 경로가 0x인 견적의 route.tokens 표본: 경유 토큰이 있는 경로, 경유 토큰이 없는 경로
     * @when 견적 정보를 본다
     * @then quote-route[data-source]는 0x다
     * @then quote-route[data-via]는 route.tokens의 경유 토큰 주소를 소문자로 쉼표 구분한 값이다
     * @then 경유 토큰이 없는 표본에서는 data-via가 빈 문자열이다
     */
    it(
      "[DoD-11][DoD-13] 선택 경로가 0x이면 data-via에 경유 토큰을 표시한다",
      async () => {
        const daiToken: ZeroxRouteToken = { address: DAI, symbol: "DAI" };
        const usdtToken: ZeroxRouteToken = { address: USDT, symbol: "USDT" };
        const samples: { label: string; via: ZeroxRouteToken[]; expected: string }[] = [
          {
            label: "경유 있음",
            via: [daiToken, usdtToken],
            expected: `${DAI.toLowerCase()},${USDT.toLowerCase()}`,
          },
          { label: "경유 없음", via: [], expected: "" },
        ];
        for (const [index, sample] of samples.entries()) {
          if (index > 0) resetSample();
          // V3 고정 규칙, 0x가 더 받는다 → 0x 선택. route.tokens는 보내는 토큰, 경유 토큰, 받는 토큰 순서다.
          rpc.setQuoteRule(FIXED_V3_RULE);
          rpc.zerox.setDefault(
            zeroxReply.liquidity({ buyAmount: V3_OUT + 1_000n, via: sample.via }),
          );
          const view = await renderPair(ETH_USDC, "1");
          await waitForRoute(view, sample.label);

          expect(route().getAttribute("data-source"), sample.label).toBe("0x");
          expect(route().getAttribute("data-via"), sample.label).toBe(sample.expected);
        }
      },
      MULTI_SAMPLE_TIMEOUT_MS,
    );

    /**
     * @spec DoD-14
     * @given V3와 0x 견적이 모두 성공한 표본: V3 선택(V3가 더 받음), 0x 선택(0x가 더 받음)
     * @when 견적 정보를 본다
     * @then 각 표본에서 quote-route[data-advantage-raw]는 선택 경로 수령량 − 다른 경로 수령량의 raw 정수 문자열(양수)이다
     */
    it(
      "[DoD-14] 두 견적이 모두 성공하면 선택 경로가 더 받는 양을 data-advantage-raw로 표시한다",
      async () => {
        const DIFFERENCE = 1_234n;
        const samples = [
          // V3가 더 받는다 → V3 선택, 선택 − 다른 = V3_OUT − (V3_OUT − DIFFERENCE)
          { label: "V3 선택", zeroxOut: V3_OUT - DIFFERENCE, source: "v3" },
          // 0x가 더 받는다 → 0x 선택, 선택 − 다른 = (V3_OUT + DIFFERENCE) − V3_OUT
          { label: "0x 선택", zeroxOut: V3_OUT + DIFFERENCE, source: "0x" },
        ] as const;
        for (const [index, sample] of samples.entries()) {
          if (index > 0) resetSample();
          // 보내는 토큰이 ETH라 승인 경로 우대가 없다(EC-15 범위 밖).
          rpc.setQuoteRule(FIXED_V3_RULE);
          rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: sample.zeroxOut }));
          const view = await renderPair(ETH_USDC, "1");
          await waitForRoute(view, sample.label);

          // 전제: 표본의 경로가 선택됐다.
          expect(route().getAttribute("data-source"), sample.label).toBe(sample.source);
          const selectedOut = sample.source === "v3" ? V3_OUT : sample.zeroxOut;
          const otherOut = sample.source === "v3" ? sample.zeroxOut : V3_OUT;
          expect(selectedOut - otherOut, sample.label).toBeGreaterThan(0n);
          expect(route().getAttribute("data-advantage-raw"), sample.label).toBe(
            (selectedOut - otherOut).toString(),
          );
        }
      },
      MULTI_SAMPLE_TIMEOUT_MS,
    );

    /**
     * @spec DoD-14
     * @given 한쪽 경로 견적만 성공해 다른 경로 견적이 없다
     * @when 견적 정보를 본다
     * @then quote-route에 data-advantage-raw 속성이 없다
     */
    it(
      "[DoD-14] 다른 경로 견적이 없으면 data-advantage-raw 속성이 없다",
      async () => {
        const samples = [
          // V3만 성공(0x 기본 응답 503)
          { label: "V3만 성공", v3: FIXED_V3_RULE, zerox: null, source: "v3" },
          // 0x만 성공(V3 no-route)
          {
            label: "0x만 성공",
            v3: NO_ROUTE_V3_RULE,
            zerox: zeroxReply.liquidity({ buyAmount: V3_OUT }),
            source: "0x",
          },
        ] as const;
        for (const [index, sample] of samples.entries()) {
          if (index > 0) resetSample();
          rpc.setQuoteRule(sample.v3);
          if (sample.zerox) rpc.zerox.setDefault(sample.zerox);
          const view = await renderPair(ETH_USDC, "1");
          await waitForRoute(view, sample.label);

          expect(route().getAttribute("data-source"), sample.label).toBe(sample.source);
          expect(route().hasAttribute("data-advantage-raw"), sample.label).toBe(false);
        }
      },
      MULTI_SAMPLE_TIMEOUT_MS,
    );

    /**
     * @spec EC-21
     * @given 연결 상태에서 승인 경로 우대로 수령량이 적은 경로가 선택된 표본: 우대로 V3가 선택(0x가 더 받음), 우대로 0x가 선택(V3가 더 받음)
     * @when 견적 정보를 본다
     * @then 각 표본에서 quote-route[data-advantage-raw]는 선택 경로 수령량 − 다른 경로 수령량으로 음수다
     * @then 화면은 승인된 경로로 적게 받음을 표시한다(판정: data-advantage-raw 부호)
     */
    it(
      "[EC-21] 승인 경로 우대로 적게 받는 경로를 고르면 data-advantage-raw가 음수다",
      async () => {
        // 보내는 WETH(ERC-20) 1개. 차이 1,000은 승인된 경로 수령량의 10bps(약 3,000,000) 이하다(EC-15 우대 범위).
        const DIFFERENCE = 1_000n;
        const samples = [
          {
            label: "우대로 V3 선택",
            approvedSpender: ROUTER,
            zeroxOut: V3_OUT + DIFFERENCE,
            source: "v3",
          },
          {
            label: "우대로 0x 선택",
            approvedSpender: STUB_ALLOWANCE_HOLDER,
            zeroxOut: V3_OUT - DIFFERENCE,
            source: "0x",
          },
        ] as const;
        for (const [index, sample] of samples.entries()) {
          if (index > 0) resetSample();
          rpc.setQuoteRule(FIXED_V3_RULE);
          // 승인된 경로 대상만 allowance가 보내는 금액 이상, 다른 대상은 0
          rpc.setAllowances(allowanceWhen({ spender: sample.approvedSpender }, MAX_UINT256));
          rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: sample.zeroxOut }));
          const view = await renderPair({ tokenIn: WETH, tokenOut: USDC }, "1");
          await waitForRoute(view, sample.label);

          // 전제: 수령량이 적은 승인된 경로가 선택됐다.
          expect(route().getAttribute("data-source"), sample.label).toBe(sample.source);
          const selectedOut = sample.source === "v3" ? V3_OUT : sample.zeroxOut;
          const otherOut = sample.source === "v3" ? sample.zeroxOut : V3_OUT;
          const advantage = route().getAttribute("data-advantage-raw");
          expect(advantage, sample.label).toBe((selectedOut - otherOut).toString());
          // 화면은 승인된 경로로 적게 받음을 표시한다: data-advantage-raw의 부호가 음수다.
          expect(BigInt(advantage!), sample.label).toBeLessThan(0n);
        }
      },
      MULTI_SAMPLE_TIMEOUT_MS,
    );
  });

  describe("경로 패널 구간 표시", () => {
    /**
     * @spec DoD-15
     * @spec route-panel AC-017 AC-008 AC-009
     * @given 선택 경로가 0x이고 route.fills가 ETH→DAI Uniswap_V3 6000, ETH→USDC Curve 4000, DAI→USDC Balancer_V2 6000인 견적
     * @when 견적이 success가 되고 패널이 ready가 된다(경로 행 클릭 없음)
     * @then quote-route[data-source]가 0x이고 aria-expanded가 없다
     * @then 선택 경로 영역의 route-panel-segment가 (ETH→DAI), (ETH→USDC), (DAI→USDC) 순으로 소문자 data-from·data-to를 갖는다
     * @then 각 구간의 route-panel-source data-source·data-proportion-bps가 대응 fill과 같다
     */
    it(
      "[DoD-15] 0x 분할 경로를 패널에서 구간·DEX별 소스와 비율로 표시한다",
      async () => {
        // 보내는 ETH(0x 표기) → DAI·USDC 분할, DAI → USDC. 주소는 대소문자를 섞은 원래 표기로 응답한다.
        // 세 fill은 서로 다른 (from, to) 구간이라 구간마다 fill 하나가 막대 하나로 대응한다.
        const fills: ZeroxFill[] = [
          { from: ETH, to: DAI, source: "Uniswap_V3", proportionBps: "6000" },
          { from: ETH, to: USDC, source: "Curve", proportionBps: "4000" },
          { from: DAI, to: USDC, source: "Balancer_V2", proportionBps: "6000" },
        ];
        rpc.setQuoteRule(FIXED_V3_RULE);
        rpc.zerox.setDefault(
          zeroxReply.liquidity({
            buyAmount: V3_OUT + 1_000n,
            via: [{ address: DAI, symbol: "DAI" }],
            fills,
          }),
        );
        const view = await renderPair(ETH_USDC, "1");
        await waitForRoute(view);
        await waitUntil(
          () => expect(screen.getByTestId("route-panel").getAttribute("data-state")).toBe("ready"),
          READY_TIMEOUT_MS,
        );
        await settlePendingWork();

        expect(route().getAttribute("data-source")).toBe("0x");
        expect(route().hasAttribute("aria-expanded")).toBe(false);

        const selected = within(screen.getByTestId("route-panel"))
          .getAllByTestId("route-panel-route")
          .filter((area) => area.getAttribute("data-role") === "selected");
        expect(selected).toHaveLength(1);
        const segments = within(selected[0]!).getAllByTestId("route-panel-segment");
        expect(segments).toHaveLength(fills.length);
        segments.forEach((segment, index) => {
          const fill = fills[index]!;
          expect(segment.getAttribute("data-from"), `구간 ${index}`).toBe(fill.from.toLowerCase());
          expect(segment.getAttribute("data-to"), `구간 ${index}`).toBe(fill.to.toLowerCase());
          const bars = within(segment).getAllByTestId("route-panel-source");
          expect(bars, `구간 ${index}`).toHaveLength(1);
          expect(bars[0]!.getAttribute("data-source"), `구간 ${index}`).toBe(fill.source);
          expect(bars[0]!.getAttribute("data-proportion-bps"), `구간 ${index}`).toBe(
            fill.proportionBps,
          );
        });
      },
      CASE_TIMEOUT_MS,
    );
  });

  describe("0x를 쓸 수 없어 V3 경로가 선택된 경우", () => {
    /**
     * @spec EC-13
     * @spec route-panel AC-016 AC-017
     * @given V3 견적은 성공하고 0x 사용 불가 표본: 키 없음(503 → no-key), 상류 오류(502 → unavailable). 정상 대비는 같은 입력에서 0x가 ok이지만 수령량이 V3보다 적어 V3가 선택되는 경우다
     * @when 견적이 success가 되고 패널이 ready가 된다(경로 행 클릭 없음)
     * @then quote-route[data-zerox]는 표본별 no-key, unavailable이다
     * @then 다른 경로 영역의 route-panel-unavailable[data-reason]이 data-zerox와 같은 값이다
     * @then quote-price-impact[data-severity]와 primary-button[data-state]는 정상 대비와 같다
     */
    it(
      "[EC-13] 0x 사용 불가로 V3가 선택되면 data-zerox가 ok가 아니고 경고색·주 버튼 변화가 없다",
      async () => {
        type Observed = { severity: string | null; primary: string | null };

        // 같은 입력(ETH 1 → USDC, V3 고정 규칙)에서 표본별로 0x 응답만 바꿔 관찰한다.
        async function observe(label: string, zerox: ReturnType<typeof zeroxReply.noKey>) {
          rpc.setQuoteRule(FIXED_V3_RULE);
          rpc.zerox.setDefault(zerox);
          const view = await renderPair(ETH_USDC, "1");
          await waitForRoute(view, label);
          await waitUntil(
            () =>
              expect(rpc.zerox.requests(matchZerox.endpoint("quote")).length).toBeGreaterThan(0),
            READY_TIMEOUT_MS,
          );
          await waitUntil(
            () =>
              expect(screen.getByTestId("route-panel").getAttribute("data-state"), label).toBe(
                "ready",
              ),
            READY_TIMEOUT_MS,
          );
          await settlePendingWork();
          // 전제: V3가 선택됐다.
          expect(route().getAttribute("data-source"), label).toBe("v3");

          const unavailable = within(screen.getByTestId("route-panel"))
            .getAllByTestId("route-panel-route")
            .filter((area) => area.getAttribute("data-role") === "alternative")
            .flatMap((area) => within(area).queryAllByTestId("route-panel-unavailable"));
          return {
            unavailable,
            zerox: route().getAttribute("data-zerox"),
            observed: { severity: severity(), primary: primaryState() } satisfies Observed,
          };
        }

        // 정상 대비: 0x가 ok이지만 V3보다 적게 받아 V3가 선택된다.
        const normal = await observe(
          "정상 대비",
          zeroxReply.liquidity({ buyAmount: V3_OUT - 1_000n }),
        );
        expect(normal.zerox, "정상 대비").toBe("ok");

        const samples = [
          { label: "키 없음(503)", zerox: zeroxReply.noKey(), expected: "no-key" },
          { label: "상류 오류(502)", zerox: zeroxReply.upstreamError(), expected: "unavailable" },
        ];
        for (const sample of samples) {
          resetSample();
          const result = await observe(sample.label, sample.zerox);

          expect(result.zerox, sample.label).toBe(sample.expected);
          expect(result.unavailable, sample.label).toHaveLength(1);
          expect(result.unavailable[0]!.getAttribute("data-reason"), sample.label).toBe(
            sample.expected,
          );
          expect(result.observed, sample.label).toEqual(normal.observed);
        }
      },
      MULTI_SAMPLE_TIMEOUT_MS,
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
    it(
      "[DoD-17] 0x 경로 가격 영향에 기존 등급 경계와 15% 초과 차단을 적용한다",
      async () => {
        const samples = [
          { bps: 300n, severity: "normal" },
          { bps: 301n, severity: "warning" },
          { bps: 1500n, severity: "warning" },
          { bps: 1501n, severity: "error" },
        ] as const;
        for (const [index, sample] of samples.entries()) {
          const label = `${sample.bps}bps`;
          if (index > 0) resetSample();
          // V3 no-route → 0x 선택. 보내는 ETH 1개(단가는 WETH), 받는 USDC(단가 정확히 1).
          rpc.setQuoteRule(NO_ROUTE_V3_RULE);
          const usdIn = stubUsdMicros(ONE_ETH, expectedPrice(WETH, 18));
          // 받는 USD(= USDC raw)를 (usdIn − usdOut) / usdIn × 10000의 버림이 표본 bps가 되게 정한다.
          const buyAmount = usdIn - ceilDiv(usdIn * sample.bps, BPS);
          // 전제(테스트 쪽 계산): 표시 가격 영향(bps 버림)이 표본 값이다.
          expect(((usdIn - buyAmount) * BPS) / usdIn, label).toBe(sample.bps);
          rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount }));

          const view = await renderPair(ETH_USDC, "1");
          await waitForRoute(view, label);
          await waitUntil(() => expect(severity(), label).toBe(sample.severity), READY_TIMEOUT_MS);
          await settlePendingWork();
          // 전제: 0x가 선택됐다.
          expect(route().getAttribute("data-source"), label).toBe("0x");

          expect(severity(), label).toBe(sample.severity);
          if (sample.bps === 1501n) expect(primaryState(), label).toBe("price-impact-too-high");
          if (sample.bps === 1500n) expect(primaryState(), label).not.toBe("price-impact-too-high");
        }
      },
      MULTI_SAMPLE_TIMEOUT_MS,
    );
  });

  describe("USD 단가를 알 수 없는 경우", () => {
    /**
     * @spec EC-16 EC-27
     * @given 선택 경로가 0x이고 단가 표본: 보내는 토큰 단가 없음, 받는 토큰 단가 없음, 보내는 토큰 단가 조회 실패, 받는 토큰 단가 조회 실패, 보내는 금액의 USD 환산값이 0(소액 버림)
     * @when 견적 정보와 주 버튼을 본다
     * @then quote-price-impact[data-severity]는 unknown이다
     * @then primary-button[data-state]는 price-impact-too-high가 아니다
     */
    it(
      "[EC-16][EC-27] 0x 경로에서 단가가 없거나 조회에 실패하거나 보내는 USD 환산값이 0이면 가격 영향은 unknown이고 막지 않는다",
      async () => {
        type Sample = {
          label: string;
          pair: Pair;
          amount: string;
          // 표본 단가 상태를 만든다.
          setup: () => void;
          // 전제: 단가 상태(보내는 칸, 받는 칸)
          prices: [string, string];
        };
        const ETH_LINK: Pair = { tokenIn: ETH, tokenOut: LINK };
        const samples: Sample[] = [
          {
            label: "보내는 토큰 단가 없음",
            pair: ETH_USDC,
            amount: "1",
            setup: () => rpc.setUsdPriceRule(noPriceRule(WETH)),
            prices: ["no-price", "success"],
          },
          {
            label: "받는 토큰 단가 없음",
            pair: ETH_LINK,
            amount: "1",
            setup: () => rpc.setUsdPriceRule(noPriceRule(LINK)),
            prices: ["success", "no-price"],
          },
          {
            label: "보내는 토큰 단가 조회 실패",
            pair: ETH_USDC,
            amount: "1",
            setup: () => rpc.failUsdPriceWhen(matchUsdPrice.target(WETH)),
            prices: ["error", "success"],
          },
          {
            label: "받는 토큰 단가 조회 실패",
            pair: ETH_LINK,
            amount: "1",
            setup: () => rpc.failUsdPriceWhen(matchUsdPrice.target(LINK)),
            prices: ["success", "error"],
          },
          {
            label: "보내는 USD 환산값 0",
            pair: ETH_USDC,
            // 1 wei
            amount: "0.000000000000000001",
            setup: () => {
              // 전제(테스트 쪽 계산): 1 wei의 USD micros가 버림으로 0이다.
              expect(stubUsdMicros(1n, expectedPrice(WETH, 18))).toBe(0n);
            },
            prices: ["success", "success"],
          },
        ];
        for (const [index, sample] of samples.entries()) {
          const { label } = sample;
          if (index > 0) resetSample();
          // V3 no-route → 0x 선택
          rpc.setQuoteRule(NO_ROUTE_V3_RULE);
          rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: 1_000_000n }));
          sample.setup();

          const view = await renderPair(sample.pair, sample.amount);
          await waitForRoute(view, label);
          await waitUntil(() => {
            expect(view.result.current.priceIn.status, label).toBe(sample.prices[0]);
            expect(view.result.current.priceOut.status, label).toBe(sample.prices[1]);
          }, READY_TIMEOUT_MS);
          await waitUntil(() => expect(severity(), label).toBe("unknown"), READY_TIMEOUT_MS);
          await settlePendingWork();
          // 전제: 0x가 선택됐다.
          expect(route().getAttribute("data-source"), label).toBe("0x");

          expect(severity(), label).toBe("unknown");
          expect(primaryState(), label).not.toBe("price-impact-too-high");
        }
      },
      MULTI_SAMPLE_TIMEOUT_MS,
    );

    /**
     * @spec EC-22
     * @given 선택 경로가 0x가 될 견적이고 USD 단가 요청을 붙잡아 조회 중이다
     * @when 견적 상태를 본다
     * @then 견적 상태는 loading이다
     */
    it(
      "[EC-22] 0x 경로에서 USD 단가 조회 중이면 견적 상태는 loading이다",
      async () => {
        // V3 no-route, 0x 성공 → 0x가 선택될 견적. 단가 요청은 첫 렌더 전부터 붙잡는다.
        rpc.setQuoteRule(NO_ROUTE_V3_RULE);
        rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: 1_000_000n }));
        const gate = rpc.holdUsdPrice(matchUsdPrice.any);

        const view = await renderPair(ETH_USDC, "1");
        // 전제: V3·0x 견적 응답이 모두 끝났고 단가 응답이 붙잡혀 있다.
        await waitUntil(() => {
          expect(
            rpc.zerox
              .requests(
                matchZerox.and(
                  matchZerox.endpoint("quote"),
                  matchZerox.query({ sellAmount: ONE_ETH.toString() }),
                ),
              )
              .some((request) => request.status === "ok"),
          ).toBe(true);
          expect(
            rpc
              .requests(matchQuote.input({ amountIn: ONE_ETH }))
              .some((request) => request.status === "ok"),
          ).toBe(true);
          expect(gate.heldCount).toBeGreaterThanOrEqual(1);
        }, READY_TIMEOUT_MS);
        await settlePendingWork();

        expect(view.result.current.priceIn.status).toBe("loading");
        expect(view.result.current.quote.status).toBe("loading");

        // 대조: 단가 응답을 풀면 0x 경로 견적이 success가 된다.
        gate.release();
        await waitForRoute(view);
        expect(route().getAttribute("data-source")).toBe("0x");
      },
      CASE_TIMEOUT_MS,
    );
  });
});
