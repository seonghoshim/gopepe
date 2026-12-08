import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import type { Address } from "viem";
import { base, mainnet } from "viem/chains";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateConnectorFn } from "wagmi";

import { type WagmiConfig, createWagmiConfig } from "@/config/wagmi";
import { useSwapQuote } from "@/providers/swap-quote-provider";

import {
  type BalanceRpcStub,
  type QuoteRule,
  DEFAULT_SQRT_PRICE_X96_AFTER,
  defaultQuoteRule,
  installBalanceRpcStub,
  matchQuote,
  sameAddress,
  stubRevertQuote,
} from "../support/rpc-balance-stub";
import {
  chooseChainFromDropdown,
  clearCookies,
  createNoopWagmiStorage,
  mockConnector,
  renderAppHook,
  settlePendingWork,
  waitUntil,
} from "../support/wagmi-harness";
import {
  type ZeroxFill,
  type ZeroxLiquidityOptions,
  type ZeroxRouteToken,
  matchZerox,
  zeroxReply,
} from "../support/zerox-stub";

// route-panel Plan Phase 3 통합 테스트: 패널 상태와 선택 경로 그림(스펙 §4.2 DOM).
// 앱 전체(실제 wagmi·Provider·화면)를 wagmi mock 커넥터로 Ethereum에 연결해 렌더링하고,
// 판정은 route-panel·route-panel-pair·route-panel-slippage·route-panel-route·route-panel-segment·route-panel-source의
// data 속성, quote-route의 유지 속성과 useSwapQuote()의 status로 한다. 문구는 data 속성 판정과 함께 리터럴로만 확인한다.
// mock 경계(승인 Test Design): 실제 wagmi·Provider·화면, wagmi mock 커넥터, 전역 fetch URL 라우팅 스텁
// (V3 견적·단가 aggregate3, allowance, 0x 프록시 응답 스텁, 붙잡기). 프록시 라우트는 거치지 않는다. vi.mock은 쓰지 않는다.
// 이 경계는 실제 0x 응답 형태를 증명하지 못한다.
// 데이터 격리: 테스트(표본)마다 config·RPC 스텁(0x 스텁 포함)·QueryClient를 새로 만들고 clearCookies를 부른다.
// 기대 주소·문구는 제품 config나 포맷터를 쓰지 않고 리터럴로 적는다.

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
const ETH_LOWER = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const USDC_LOWER = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const DAI: Address = "0x6B175474E89094C44Da98b954EedeAC495271d0F";
const DAI_LOWER = "0x6b175474e89094c44da98b954eedeac495271d0f";
const USDT: Address = "0xdAC17F958D2ee523a2206206994597C13D831ec7";
const USDT_LOWER = "0xdac17f958d2ee523a2206206994597c13d831ec7";

const ONE_ETH = 10n ** 18n;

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

// 네 티어 모두 revert(V3 `no-route`).
const NO_ROUTE_V3_RULE: QuoteRule = { quote: stubRevertQuote, slot0: defaultQuoteRule.slot0 };

// 0x가 V3보다 더 받아 선택되는 수령량
const ZEROX_WINS_OUT = V3_OUT + 1_000n;
// 0x가 V3보다 적게 받아 V3가 선택되는 수령량
const ZEROX_LOSES_OUT = V3_OUT - 1_000n;

const ETH_TOKEN: ZeroxRouteToken = { address: ETH, symbol: "ETH" };
const DAI_TOKEN: ZeroxRouteToken = { address: DAI, symbol: "DAI" };
const USDC_TOKEN: ZeroxRouteToken = { address: USDC, symbol: "USDC" };
const USDT_TOKEN: ZeroxRouteToken = { address: USDT, symbol: "USDT" };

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

function panelOrNull(): HTMLElement | null {
  return screen.queryByTestId("route-panel");
}

function panel(): HTMLElement {
  const found = panelOrNull();
  if (!found) throw new Error("route-panel이 없다");
  return found;
}

function panelState(): string | null {
  return panelOrNull()?.getAttribute("data-state") ?? null;
}

function routeAreas(): HTMLElement[] {
  return within(panel()).queryAllByTestId("route-panel-route");
}

function selectedArea(): HTMLElement {
  const found = routeAreas().filter((area) => area.getAttribute("data-role") === "selected");
  if (found.length !== 1) throw new Error(`선택 경로 영역이 ${found.length}개다`);
  return found[0]!;
}

function segments(area: HTMLElement): HTMLElement[] {
  return within(area).queryAllByTestId("route-panel-segment");
}

function sources(segment: HTMLElement): HTMLElement[] {
  return within(segment).queryAllByTestId("route-panel-source");
}

// 구간 제목 문구: 구간 문구에서 막대(route-panel-source) 문구를 뺀 나머지
function segmentTitle(segment: HTMLElement): string {
  let text = segment.textContent ?? "";
  for (const bar of sources(segment)) text = text.replace(bar.textContent ?? "", "");
  return text;
}

// 막대의 비율 문구: 막대 문구에서 DEX 이름 문구를 뺀 나머지
function barPercentText(bar: HTMLElement, name: string): string {
  const text = bar.textContent ?? "";
  if (!text.includes(name)) throw new Error(`막대 문구에 ${name}이 없다: ${text}`);
  return text.replace(name, "").trim();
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

function slippageButton(): HTMLElement {
  return screen.getByTestId("slippage-button");
}

function slippagePopover(): HTMLElement | null {
  return screen.queryByTestId("slippage-popover");
}

async function openSlippagePopover() {
  if (slippageButton().getAttribute("aria-expanded") !== "true") {
    fireEvent.click(slippageButton());
  }
  await waitUntil(() => expect(slippagePopover()).not.toBeNull());
}

function slippageOption(bps: number): HTMLElement {
  const popover = slippagePopover();
  if (!popover) throw new Error("slippage-popover가 없다");
  const option = within(popover)
    .getAllByTestId("slippage-option")
    .find((element) => element.getAttribute("data-slippage-bps") === String(bps));
  if (!option) throw new Error(`slippage-option ${bps}가 없다`);
  return option;
}

// ─── 렌더 ─────────────────────────────────────────────────────────

type Pair = { tokenIn: Address; tokenOut: Address };

function useProbe() {
  return { quote: useSwapQuote() };
}

function appConfig(connector: CreateConnectorFn): WagmiConfig {
  return createWagmiConfig({
    connectors: [connector],
    storage: createNoopWagmiStorage(),
    multiInjectedProviderDiscovery: false,
  });
}

// mock 커넥터로 Ethereum에 연결된 앱을 렌더링하고 토큰 선택 전 대기 상태까지 기다린다(보내는 칸 기본값은 ETH).
async function renderConnectedApp() {
  const config = appConfig(mockConnector({ defaultConnected: true, reconnect: true }));
  const view = renderAppHook(useProbe, { config, initialChainId: mainnet.id });
  await waitUntil(
    () => expect(["select-token", "enter-amount"]).toContain(primaryState()),
    READY_TIMEOUT_MS,
  );
  return view;
}

// 페어·금액을 입력한다.
async function renderPair(pair: Pair, amount: string) {
  const view = await renderConnectedApp();
  if (!sameAddress(pair.tokenIn, ETH)) await chooseToken("in", pair.tokenIn);
  await chooseToken("out", pair.tokenOut);
  await typeAmount(amount);
  return view;
}

type View = Awaited<ReturnType<typeof renderConnectedApp>>;

// 견적이 `success`이고 경로 행과 패널이 ready가 되기를 기다린다.
async function waitForPanelReady(view: View, label?: string) {
  await waitUntil(() => {
    expect(view.result.current.quote.status, label).toBe("success");
    expect(route().getAttribute("data-source"), label).not.toBeNull();
    expect(panelState(), label).toBe("ready");
  }, READY_TIMEOUT_MS);
  await settlePendingWork();
}

const ETH_USDC: Pair = { tokenIn: ETH, tokenOut: USDC };

// 0x가 선택되는 ETH 1 → USDC 견적(V3 고정 규칙, 0x가 더 받는다)
async function renderZeroxSelected(options: Omit<ZeroxLiquidityOptions, "buyAmount">) {
  rpc.setQuoteRule(FIXED_V3_RULE);
  rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: ZEROX_WINS_OUT, ...options }));
  return renderPair(ETH_USDC, "1");
}

// V3 직접 풀이 없고 0x가 유동성 없음이라 견적이 no-route인 DAI 1 → USDC. 경로 없음 패널이 보이기를 기다린다.
async function renderDaiUsdcNoRoute() {
  rpc.setQuoteRule(NO_ROUTE_V3_RULE);
  rpc.zerox.setDefault(zeroxReply.noLiquidity());
  const view = await renderPair({ tokenIn: DAI, tokenOut: USDC }, "1");
  await waitUntil(() => {
    expect(view.result.current.quote.status).toBe("no-route");
    expect(panelState()).toBe("no-route");
  }, READY_TIMEOUT_MS);
  await settlePendingWork();
  return view;
}

describe("경로 패널 — 카드 옆에서 선택 경로의 구간·DEX 비율·홉·소스 수·블록을 보여 준다", () => {
  /**
   * @spec route-panel AC-001
   * @ac AC-001
   * @given Ethereum에서 ETH→USDC 1을 입력했고 V3 견적 요청을 붙잡아 두었다
   * @when 견적 요청을 놓아 견적이 success가 된다
   * @then 붙잡은 동안 route-panel[data-state=loading]이고 그 안에 route-panel-pair·route-panel-slippage·route-panel-route가 없으며, 놓은 뒤 route-panel[data-state=ready]다
   */
  it(
    "[AC-001] 견적을 기다리는 동안 패널은 스켈레톤이고 견적이 오면 ready가 된다",
    async () => {
      rpc.setQuoteRule(FIXED_V3_RULE);
      const gate = rpc.holdQuote(matchQuote.input({ amountIn: ONE_ETH }));
      const view = await renderPair(ETH_USDC, "1");

      // 전제: V3 견적 요청이 붙잡혀 있다.
      await waitUntil(() => expect(gate.heldCount).toBeGreaterThanOrEqual(1), READY_TIMEOUT_MS);
      await waitUntil(() => expect(panelState()).toBe("loading"), READY_TIMEOUT_MS);
      await settlePendingWork();

      expect(view.result.current.quote.status).toBe("loading");
      expect(panelState()).toBe("loading");
      expect(within(panel()).queryByTestId("route-panel-pair")).toBeNull();
      expect(within(panel()).queryByTestId("route-panel-slippage")).toBeNull();
      expect(within(panel()).queryAllByTestId("route-panel-route")).toHaveLength(0);

      gate.release();
      await waitForPanelReady(view);
      expect(panelState()).toBe("ready");
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec route-panel AC-001 EC-01
   * @ac AC-001 EC-01
   * @given 금액 없음(idle), V3 오류와 0x 사용 불가(error), ETH→WETH(wrap), 받는 토큰 미선택, 보내는 토큰 미선택 표본(견적이 success·loading·no-route가 아니거나 토큰이 정해지지 않은 표본)
   * @when 각 표본의 견적 처리가 끝난다
   * @then 어느 표본에서도 route-panel이 없다
   */
  it(
    "[AC-001][EC-01] 견적이 success·loading·no-route가 아니거나 토큰이 정해지지 않으면 패널을 그리지 않는다",
    async () => {
      type Sample = {
        label: string;
        run: () => Promise<View>;
        // 전제: 표본의 견적 상태
        status: string;
        // 전제: 표본의 토큰 선택 상태(보내는 칸, 받는 칸 data-token-address가 비었는지)
        emptyTokens?: [boolean, boolean];
      };
      const samples: Sample[] = [
        {
          label: "금액 없음(idle)",
          run: async () => {
            rpc.setQuoteRule(FIXED_V3_RULE);
            const view = await renderConnectedApp();
            await chooseToken("out", USDC);
            return view;
          },
          status: "idle",
        },
        {
          label: "V3 오류와 0x 사용 불가(error)",
          run: async () => {
            rpc.setQuoteRule(FIXED_V3_RULE);
            rpc.failQuoteWhen(matchQuote.input());
            rpc.zerox.setDefault(zeroxReply.upstreamError());
            return renderPair(ETH_USDC, "1");
          },
          status: "error",
        },
        {
          label: "ETH→WETH(wrap)",
          run: async () => {
            rpc.setQuoteRule(FIXED_V3_RULE);
            return renderPair({ tokenIn: ETH, tokenOut: WETH }, "1");
          },
          status: "wrap",
        },
        {
          label: "받는 토큰 미선택",
          run: async () => {
            rpc.setQuoteRule(FIXED_V3_RULE);
            const view = await renderConnectedApp();
            await typeAmount("1");
            return view;
          },
          status: "idle",
          emptyTokens: [false, true],
        },
        {
          label: "보내는 토큰 미선택",
          run: async () => {
            rpc.setQuoteRule(FIXED_V3_RULE);
            const view = await renderConnectedApp();
            // 받는 칸이 비어 있을 때 뒤집으면 보내는 칸이 빈다.
            fireEvent.click(screen.getByTestId("flip-button"));
            return view;
          },
          status: "idle",
          emptyTokens: [true, false],
        },
      ];

      for (const [index, sample] of samples.entries()) {
        const { label } = sample;
        if (index > 0) resetSample();
        const view = await sample.run();
        await waitUntil(
          () => expect(view.result.current.quote.status, label).toBe(sample.status),
          READY_TIMEOUT_MS,
        );
        if (sample.emptyTokens) {
          const [emptyIn, emptyOut] = sample.emptyTokens;
          await waitUntil(() => {
            const inAddress = within(field("in"))
              .getByTestId("token-button")
              .getAttribute("data-token-address");
            const outAddress = within(field("out"))
              .getByTestId("token-button")
              .getAttribute("data-token-address");
            expect(inAddress === "" || inAddress === null, label).toBe(emptyIn);
            expect(outAddress === "" || outAddress === null, label).toBe(emptyOut);
          }, READY_TIMEOUT_MS);
        }
        await settlePendingWork();

        expect(view.result.current.quote.status, label).toBe(sample.status);
        expect(panelOrNull(), label).toBeNull();
      }
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );

  /**
   * @spec route-panel AC-021 AC-001 AC-005 AC-006
   * @ac AC-021 AC-001 AC-005 AC-006
   * @given DAI→USDC에서 V3 직접 풀이 없고 0x가 유동성 없음이라 견적이 no-route인 표본(슬리피지 기본 0.5%)
   * @when 견적 처리가 끝난다
   * @then route-panel[data-state=no-route]이고, route-panel-pair의 data-from·data-to가 DAI·USDC 소문자 주소이고, route-panel-slippage가 하나뿐이며 data-bps=50이다
   * @then 패널 안에 route-panel-route·route-panel-segment·route-panel-source·route-panel-amount·route-panel-unavailable과 role=alert 요소가 없고, route-panel 안에 "경로 없음" 문구가 있다
   * @then primary-button[data-state]는 no-route다
   */
  it(
    "[AC-021][AC-001] 경로가 하나도 없으면 패널 머리와 경로 없음 안내 한 줄만 보인다",
    async () => {
      const view = await renderDaiUsdcNoRoute();

      // 전제: 견적이 no-route다.
      expect(view.result.current.quote.status).toBe("no-route");
      expect(panelState()).toBe("no-route");

      const pair = within(panel()).getByTestId("route-panel-pair");
      expect(pair.getAttribute("data-from")).toBe(DAI_LOWER);
      expect(pair.getAttribute("data-to")).toBe(USDC_LOWER);
      const slippage = within(panel()).getAllByTestId("route-panel-slippage");
      expect(slippage).toHaveLength(1);
      expect(slippage[0]!.getAttribute("data-bps")).toBe("50");

      for (const testId of [
        "route-panel-route",
        "route-panel-segment",
        "route-panel-source",
        "route-panel-amount",
        "route-panel-unavailable",
      ]) {
        expect(within(panel()).queryAllByTestId(testId), testId).toHaveLength(0);
      }
      expect(within(panel()).queryAllByRole("alert")).toHaveLength(0);
      expect(panel().textContent).toContain("경로 없음");
      expect(primaryState()).toBe("no-route");
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec route-panel EC-01 AC-021 AC-001
   * @ac AC-021 AC-001
   * @given 경로 없음 패널(route-panel[data-state=no-route])이 보이는 DAI→USDC 표본
   * @when 금액을 바꾸고 새 V3 견적 요청을 붙잡았다가 놓는다
   * @then 붙잡은 동안 route-panel[data-state=loading]이고 route-panel-pair·route-panel-slippage가 없으며, 놓은 뒤 route-panel[data-state=no-route]다
   */
  it(
    "[EC-01][AC-021] 경로 없음 패널에서 금액을 바꾸면 스켈레톤을 거쳐 다시 경로 없음 패널이 된다",
    async () => {
      const view = await renderDaiUsdcNoRoute();

      // DAI 2(decimals 18)의 새 V3 견적 요청을 붙잡는다.
      const gate = rpc.holdQuote(matchQuote.input({ amountIn: 2n * 10n ** 18n }));
      await typeAmount("2");
      await waitUntil(() => expect(gate.heldCount).toBeGreaterThanOrEqual(1), READY_TIMEOUT_MS);
      await settlePendingWork();

      expect(view.result.current.quote.status).toBe("loading");
      expect(panelState()).toBe("loading");
      expect(within(panel()).queryByTestId("route-panel-pair")).toBeNull();
      expect(within(panel()).queryByTestId("route-panel-slippage")).toBeNull();

      gate.release();
      await waitUntil(() => {
        expect(view.result.current.quote.status).toBe("no-route");
        expect(panelState()).toBe("no-route");
      }, READY_TIMEOUT_MS);
      await settlePendingWork();
      expect(panelState()).toBe("no-route");
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec route-panel AC-006 AC-021
   * @ac AC-006 AC-021
   * @given 경로 없음 패널이 보이고 슬리피지가 0.5%인 DAI→USDC 표본(0x 유동성 없음)
   * @when 슬리피지 프리셋을 1.0%로 바꾸고 slippagePpm=10000인 새 0x 요청을 붙잡았다가 유동성 없음으로 놓는다
   * @then 붙잡은 동안 route-panel[data-state=loading]이고, 놓은 뒤 route-panel[data-state=no-route]에서 route-panel-slippage[data-bps]가 100이고 문구가 "슬리피지 1.0%"다
   */
  it(
    "[AC-006][AC-021] 경로 없음 패널에서 슬리피지를 바꾸면 스켈레톤 뒤 새 슬리피지로 표시한다",
    async () => {
      const view = await renderDaiUsdcNoRoute();
      // 전제: 슬리피지가 0.5%다.
      expect(within(panel()).getByTestId("route-panel-slippage").getAttribute("data-bps")).toBe(
        "50",
      );

      // 1.0% = slippagePpm 10000인 새 0x 요청을 붙잡는다. 놓으면 기본 응답(유동성 없음)으로 응답한다.
      const gate = rpc.zerox.hold(matchZerox.query({ slippagePpm: "10000" }));
      await openSlippagePopover();
      fireEvent.click(slippageOption(100));
      await waitUntil(() => expect(gate.heldCount).toBeGreaterThanOrEqual(1), READY_TIMEOUT_MS);
      await settlePendingWork();

      expect(panelState()).toBe("loading");

      gate.release();
      await waitUntil(() => {
        expect(view.result.current.quote.status).toBe("no-route");
        expect(panelState()).toBe("no-route");
      }, READY_TIMEOUT_MS);
      await settlePendingWork();
      expect(panelState()).toBe("no-route");
      const slippage = within(panel()).getByTestId("route-panel-slippage");
      expect(slippage.getAttribute("data-bps")).toBe("100");
      expect(slippage.textContent).toContain("슬리피지 1.0%");
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec route-panel AC-001 EC-01
   * @ac AC-001 EC-01
   * @given 패널이 ready이고 선택 경로 영역에 구간이 그려져 있다
   * @when 금액을 바꾸고(새 견적 요청을 붙잡음), 다음 표본에서는 체인을 Base로 바꾼다
   * @then 금액 변경 뒤에는 route-panel[data-state=loading]이고 이전 route-panel-segment가 없으며, 체인 변경 뒤에는 route-panel이 없다
   */
  it(
    "[AC-001][EC-01] 입력이 바뀌면 패널 전체가 스켈레톤이 되고 체인을 바꾸면 패널이 사라진다",
    async () => {
      // 패널이 ready이고 선택 경로 영역에 구간이 있는 상태를 만든다(V3 선택, 0x 기본 503).
      async function readyPanel(label: string) {
        rpc.setQuoteRule(FIXED_V3_RULE);
        const view = await renderPair(ETH_USDC, "1");
        await waitForPanelReady(view, label);
        expect(segments(selectedArea()).length, label).toBeGreaterThan(0);
        return view;
      }

      // 금액 변경 표본
      {
        const label = "금액 변경";
        const view = await readyPanel(label);
        const gate = rpc.holdQuote(matchQuote.input({ amountIn: 2n * ONE_ETH }));
        await typeAmount("2");
        await waitUntil(
          () => expect(gate.heldCount, label).toBeGreaterThanOrEqual(1),
          READY_TIMEOUT_MS,
        );
        await settlePendingWork();

        expect(view.result.current.quote.status, label).toBe("loading");
        expect(panelState(), label).toBe("loading");
        expect(within(panel()).queryAllByTestId("route-panel-segment"), label).toHaveLength(0);
        gate.release();
      }

      // 체인 변경 표본
      {
        const label = "체인 변경";
        resetSample();
        const view = await readyPanel(label);
        await chooseChainFromDropdown(base);
        await waitUntil(() => expect(panelOrNull(), label).toBeNull(), READY_TIMEOUT_MS);
        await settlePendingWork();

        expect(view.result.current.quote.status, label).toBe("idle");
        expect(panelOrNull(), label).toBeNull();
      }
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );

  /**
   * @spec route-panel AC-003
   * @ac AC-003
   * @given 0x가 선택된 견적과 V3가 선택된 견적 표본
   * @when 견적이 success가 된다
   * @then quote-route는 button이 아니고 aria-expanded 속성이 없으며 화면에 quote-route-details·quote-route-fill이 없다
   */
  it(
    "[AC-003] 견적 정보의 경로 줄은 누를 수 없는 요약이고 펼침 상세가 없다",
    async () => {
      const samples = [
        { label: "0x 선택", zeroxOut: ZEROX_WINS_OUT, source: "0x" },
        { label: "V3 선택", zeroxOut: ZEROX_LOSES_OUT, source: "v3" },
      ] as const;
      for (const [index, sample] of samples.entries()) {
        const { label } = sample;
        if (index > 0) resetSample();
        rpc.setQuoteRule(FIXED_V3_RULE);
        rpc.zerox.setDefault(
          zeroxReply.liquidity({
            buyAmount: sample.zeroxOut,
            via: [DAI_TOKEN],
            fills: [
              { from: ETH, to: DAI, source: "Uniswap_V3", proportionBps: "10000" },
              { from: DAI, to: USDC, source: "Curve", proportionBps: "10000" },
            ],
          }),
        );
        const view = await renderPair(ETH_USDC, "1");
        await waitForPanelReady(view, label);
        // 전제: 표본의 경로가 선택됐다.
        expect(route().getAttribute("data-source"), label).toBe(sample.source);

        const row = route();
        expect(row.tagName, label).not.toBe("BUTTON");
        expect(row.getAttribute("role"), label).not.toBe("button");
        expect(row.closest("button"), label).toBeNull();
        expect(row.hasAttribute("aria-expanded"), label).toBe(false);
        expect(screen.queryByTestId("quote-route-details"), label).toBeNull();
        expect(screen.queryAllByTestId("quote-route-fill"), label).toHaveLength(0);
      }
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );

  /**
   * @spec route-panel AC-005 AC-006
   * @ac AC-005 AC-006
   * @given V3가 선택된 DAI→USDC 견적이 ready이고 슬리피지는 기본 0.5%다
   * @when 슬리피지 프리셋을 1.0%로 바꾼다
   * @then route-panel-pair의 data-from·data-to는 DAI·USDC 소문자 주소이고 문구에 두 심볼이 있으며, route-panel-slippage는 패널 안에 하나뿐이고 바꾸기 전 data-bps=50과 "슬리피지 0.5%", 바꾼 즉시 data-bps=100과 "슬리피지 1.0%"이고 패널은 ready를 유지한다
   */
  it(
    "[AC-005][AC-006] 패널 머리에 고른 두 토큰과 현재 슬리피지를 보이고 V3 선택 중엔 즉시 갱신한다",
    async () => {
      // V3 고정 규칙, 0x 기본 응답(503 키 없음) → V3 선택
      rpc.setQuoteRule(FIXED_V3_RULE);
      const view = await renderPair({ tokenIn: DAI, tokenOut: USDC }, "1");
      await waitForPanelReady(view);
      // 전제: V3가 선택됐다.
      expect(route().getAttribute("data-source")).toBe("v3");

      const pair = within(panel()).getByTestId("route-panel-pair");
      expect(pair.getAttribute("data-from")).toBe(DAI_LOWER);
      expect(pair.getAttribute("data-to")).toBe(USDC_LOWER);
      expect(pair.textContent).toContain("DAI");
      expect(pair.textContent).toContain("USDC");

      const before = within(panel()).getAllByTestId("route-panel-slippage");
      expect(before).toHaveLength(1);
      expect(before[0]!.getAttribute("data-bps")).toBe("50");
      expect(before[0]!.textContent).toContain("슬리피지 0.5%");

      await openSlippagePopover();
      fireEvent.click(slippageOption(100));

      // 바꾼 즉시(새 응답을 기다리지 않고) 판정한다.
      expect(panelState()).toBe("ready");
      const after = within(panel()).getAllByTestId("route-panel-slippage");
      expect(after).toHaveLength(1);
      expect(after[0]!.getAttribute("data-bps")).toBe("100");
      expect(after[0]!.textContent).toContain("슬리피지 1.0%");

      // 0x 재요청이 끝난 뒤에도 패널은 ready이고 새 슬리피지다.
      await settlePendingWork();
      expect(panelState()).toBe("ready");
      expect(within(panel()).getByTestId("route-panel-slippage").getAttribute("data-bps")).toBe(
        "100",
      );
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec route-panel AC-006 EC-01
   * @ac AC-006 EC-01
   * @given 0x가 선택된 견적이 ready이고 슬리피지는 0.5%다
   * @when 슬리피지 프리셋을 1.0%로 바꾸고 새 0x 응답을 붙잡았다가 놓는다
   * @then 붙잡은 동안 route-panel[data-state=loading]이고, 놓은 뒤 ready에서 route-panel-slippage[data-bps]가 100이다
   */
  it(
    "[AC-006][EC-01] 0x 선택 중 슬리피지를 바꾸면 스켈레톤 뒤 새 슬리피지로 표시한다",
    async () => {
      const view = await renderZeroxSelected({});
      await waitForPanelReady(view);
      // 전제: 0x가 선택됐고 슬리피지가 0.5%다.
      expect(route().getAttribute("data-source")).toBe("0x");
      expect(within(panel()).getByTestId("route-panel-slippage").getAttribute("data-bps")).toBe(
        "50",
      );

      // 1.0% = slippagePpm 10000인 새 0x 응답을 붙잡는다.
      const gate = rpc.zerox.hold(matchZerox.query({ slippagePpm: "10000" }));
      await openSlippagePopover();
      fireEvent.click(slippageOption(100));
      await waitUntil(() => expect(gate.heldCount).toBeGreaterThanOrEqual(1), READY_TIMEOUT_MS);
      await settlePendingWork();

      expect(panelState()).toBe("loading");

      gate.release();
      await waitForPanelReady(view);
      expect(panelState()).toBe("ready");
      expect(within(panel()).getByTestId("route-panel-slippage").getAttribute("data-bps")).toBe(
        "100",
      );
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec route-panel AC-007 AC-008 AC-009 AC-012 AC-013 AC-014
   * @ac AC-007 AC-008 AC-009 AC-012 AC-013 AC-014
   * @given 0x가 선택되고 fills가 ETH→DAI Uniswap_V3 6000, ETH→USDC Curve 4000, DAI→USDC Balancer_V2 3500, DAI→USDC Balancer_V2 2500이며 blockNumber가 "20000000"인 견적
   * @when 패널이 ready가 된다
   * @then 첫 route-panel-route는 data-role=selected·data-source=0x로 quote-route[data-source]와 같고 다른 경로 영역보다 앞이다
   * @then 구간은 (ETH→DAI), (ETH→USDC), (DAI→USDC) 순이고 제목에 두 심볼이 있으며, 마지막 구간의 막대는 Balancer_V2 하나에 data-proportion-bps=6000, 문구 "60%"다
   * @then data-hops=2와 "2홉", data-source-count=3과 "소스 3개", data-block=20000000과 "블록 20,000,000"이다
   */
  it(
    "[AC-007][AC-008][AC-009][AC-012][AC-013][AC-014] 0x 선택 경로를 구간·DEX별 막대·홉·소스 수·블록으로 그린다",
    async () => {
      const fills: ZeroxFill[] = [
        { from: ETH, to: DAI, source: "Uniswap_V3", proportionBps: "6000" },
        { from: ETH, to: USDC, source: "Curve", proportionBps: "4000" },
        { from: DAI, to: USDC, source: "Balancer_V2", proportionBps: "3500" },
        { from: DAI, to: USDC, source: "Balancer_V2", proportionBps: "2500" },
      ];
      const view = await renderZeroxSelected({
        fills,
        tokens: [ETH_TOKEN, DAI_TOKEN, USDC_TOKEN],
        blockNumber: "20000000",
      });
      await waitForPanelReady(view);

      // 선택 경로 영역이 첫 경로 영역이고 다른 경로 영역보다 앞이다.
      const areas = routeAreas();
      const first = areas[0]!;
      expect(first.getAttribute("data-role")).toBe("selected");
      expect(first.getAttribute("data-source")).toBe("0x");
      expect(route().getAttribute("data-source")).toBe("0x");
      const alternative = areas.find((area) => area.getAttribute("data-role") === "alternative");
      expect(alternative).toBeDefined();
      expect(
        first.compareDocumentPosition(alternative!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).not.toBe(0);

      // 구간 순서와 제목
      const expected = [
        { from: ETH_LOWER, to: DAI_LOWER, symbols: ["ETH", "DAI"] },
        { from: ETH_LOWER, to: USDC_LOWER, symbols: ["ETH", "USDC"] },
        { from: DAI_LOWER, to: USDC_LOWER, symbols: ["DAI", "USDC"] },
      ];
      const rows = segments(first);
      expect(rows).toHaveLength(expected.length);
      rows.forEach((row, index) => {
        const want = expected[index]!;
        expect(row.getAttribute("data-from"), `구간 ${index}`).toBe(want.from);
        expect(row.getAttribute("data-to"), `구간 ${index}`).toBe(want.to);
        for (const symbol of want.symbols) {
          expect(segmentTitle(row), `구간 ${index}`).toContain(symbol);
        }
      });

      // 마지막 구간: 같은 소스 Balancer_V2 3500 + 2500을 막대 하나 6000으로 합친다.
      const lastBars = sources(rows[2]!);
      expect(lastBars).toHaveLength(1);
      expect(lastBars[0]!.getAttribute("data-source")).toBe("Balancer_V2");
      expect(lastBars[0]!.getAttribute("data-proportion-bps")).toBe("6000");
      expect(barPercentText(lastBars[0]!, "Balancer_V2")).toBe("60%");

      // 지표
      expect(first.getAttribute("data-hops")).toBe("2");
      expect(first.textContent).toContain("2홉");
      expect(first.getAttribute("data-source-count")).toBe("3");
      expect(first.textContent).toContain("소스 3개");
      expect(first.getAttribute("data-block")).toBe("20000000");
      expect(first.textContent).toContain("블록 20,000,000");
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec route-panel AC-011 EC-08
   * @ac AC-011 EC-08
   * @given 0x가 선택되고 fills의 경유 토큰 주소가 route.tokens에 없는 견적
   * @when 패널이 ready가 된다
   * @then 그 구간의 제목은 축약 주소(0x1234…abcd)이고 route-panel-segment의 data-from·data-to는 소문자 전체 주소다
   */
  it(
    "[AC-011][EC-08] route.tokens에 없는 주소는 축약 주소로 표시한다",
    async () => {
      // route.tokens에 없는 경유 토큰(대소문자를 섞은 표기로 응답한다)
      const UNKNOWN = "0x123456789012345678901234567890123456ABCD";
      const UNKNOWN_LOWER = "0x123456789012345678901234567890123456abcd";
      const UNKNOWN_SHORT = "0x1234…abcd";
      const view = await renderZeroxSelected({
        fills: [
          { from: ETH, to: UNKNOWN, source: "Uniswap_V3", proportionBps: "10000" },
          { from: UNKNOWN, to: USDC, source: "Curve", proportionBps: "10000" },
        ],
        tokens: [ETH_TOKEN, USDC_TOKEN],
      });
      await waitForPanelReady(view);
      // 전제: 0x가 선택됐다.
      expect(route().getAttribute("data-source")).toBe("0x");

      const rows = segments(selectedArea());
      expect(rows).toHaveLength(2);
      expect(rows[0]!.getAttribute("data-from")).toBe(ETH_LOWER);
      expect(rows[0]!.getAttribute("data-to")).toBe(UNKNOWN_LOWER);
      expect(segmentTitle(rows[0]!)).toContain("ETH");
      expect(segmentTitle(rows[0]!)).toContain(UNKNOWN_SHORT);
      expect(rows[1]!.getAttribute("data-from")).toBe(UNKNOWN_LOWER);
      expect(rows[1]!.getAttribute("data-to")).toBe(USDC_LOWER);
      expect(segmentTitle(rows[1]!)).toContain(UNKNOWN_SHORT);
      expect(segmentTitle(rows[1]!)).toContain("USDC");
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec route-panel AC-010 AC-014
   * @ac AC-010 AC-014
   * @given 0x가 유동성 없음이라 수수료 티어 500의 V3가 선택된 ETH→USDC 견적
   * @when 패널이 ready가 된다
   * @then 선택 경로 영역은 data-source=v3, 구간 하나(ETH→USDC), 막대 하나(data-source="Uniswap V3", data-fee가 quote-route[data-fee]와 같은 500, data-proportion-bps=10000, 문구 "Uniswap V3 (0.05%)"·"100%"), data-hops=1, data-source-count=1이고 data-block이 없다
   * @then 선택 경로 영역의 route-panel-segment는 data-from이 ETH 주소 소문자(0xeeee…eeee), data-to가 USDC 소문자 주소이고, route-panel-pair[data-from]도 ETH 주소 소문자이며 그 문구에 "ETH"가 있다
   * @then 패널이 ready가 된 뒤 RPC 요청 기록에 eth_blockNumber·eth_getBlockByNumber가 없다
   */
  it(
    "[AC-010][AC-014] V3 선택 경로는 1구간·Uniswap V3 막대로 그리고 블록을 위해 RPC를 더 부르지 않는다",
    async () => {
      rpc.setQuoteRule(FIXED_V3_RULE);
      rpc.zerox.setDefault(zeroxReply.noLiquidity());
      const view = await renderPair(ETH_USDC, "1");
      await waitForPanelReady(view);
      // 전제: 0x 응답이 끝났고 V3가 선택됐다.
      await waitUntil(
        () =>
          expect(
            rpc.zerox.requests(matchZerox.endpoint("quote")).some((r) => r.status === "ok"),
          ).toBe(true),
        READY_TIMEOUT_MS,
      );
      await settlePendingWork();
      expect(route().getAttribute("data-source")).toBe("v3");
      expect(route().getAttribute("data-fee")).toBe("500");

      const area = selectedArea();
      expect(area.getAttribute("data-source")).toBe("v3");
      const rows = segments(area);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.getAttribute("data-from")).toBe(ETH_LOWER);
      expect(rows[0]!.getAttribute("data-to")).toBe(USDC_LOWER);
      const bars = sources(rows[0]!);
      expect(bars).toHaveLength(1);
      expect(bars[0]!.getAttribute("data-source")).toBe("Uniswap V3");
      expect(bars[0]!.getAttribute("data-fee")).toBe(route().getAttribute("data-fee"));
      expect(bars[0]!.getAttribute("data-fee")).toBe("500");
      expect(bars[0]!.getAttribute("data-proportion-bps")).toBe("10000");
      expect(barPercentText(bars[0]!, "Uniswap V3 (0.05%)")).toBe("100%");
      expect(area.getAttribute("data-hops")).toBe("1");
      expect(area.getAttribute("data-source-count")).toBe("1");
      expect(area.hasAttribute("data-block")).toBe(false);

      const pair = within(panel()).getByTestId("route-panel-pair");
      expect(pair.getAttribute("data-from")).toBe(ETH_LOWER);
      expect(pair.textContent).toContain("ETH");

      // 블록 표시를 위해 RPC를 더 부르지 않는다.
      await settlePendingWork();
      expect(
        rpc.requests(
          (request) =>
            request.method === "eth_blockNumber" || request.method === "eth_getBlockByNumber",
        ),
      ).toHaveLength(0);
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec route-panel AC-012 EC-03
   * @ac AC-012 EC-03
   * @given 0x가 선택되고 fills가 출발 토큰에서 도착 토큰까지 이어지지 않는 견적과, 같은 수령량에 이어지는 fills인 정상 대비
   * @when 패널이 ready가 된다
   * @then 선택 경로 영역에 data-hops가 없고, route-panel-segment 수와 data-source-count는 fills대로 표시되며, quote-route[data-source]와 useSwapQuote().status는 정상 대비와 같다
   */
  it(
    "[AC-012][EC-03] 경로를 이루지 못하는 fills면 홉 수만 생략하고 선택은 그대로다",
    async () => {
      async function observe(label: string, fills: ZeroxFill[]) {
        const view = await renderZeroxSelected({
          fills,
          tokens: [ETH_TOKEN, DAI_TOKEN, USDT_TOKEN, USDC_TOKEN],
        });
        await waitForPanelReady(view, label);
        const area = selectedArea();
        return {
          source: route().getAttribute("data-source"),
          status: view.result.current.quote.status,
          hops: area.getAttribute("data-hops"),
          segments: segments(area).map((row) => [
            row.getAttribute("data-from"),
            row.getAttribute("data-to"),
          ]),
          sourceCount: area.getAttribute("data-source-count"),
        };
      }

      // 정상 대비: ETH → DAI → USDC로 이어진다.
      const normal = await observe("정상 대비", [
        { from: ETH, to: DAI, source: "Uniswap_V3", proportionBps: "10000" },
        { from: DAI, to: USDC, source: "Curve", proportionBps: "10000" },
      ]);
      expect(normal.hops, "정상 대비").toBe("2");

      // 이어지지 않음: ETH → DAI, USDT → USDC
      resetSample();
      const broken = await observe("이어지지 않음", [
        { from: ETH, to: DAI, source: "Uniswap_V3", proportionBps: "10000" },
        { from: USDT, to: USDC, source: "Curve", proportionBps: "10000" },
      ]);

      expect(broken.hops).toBeNull();
      expect(broken.segments).toEqual([
        [ETH_LOWER, DAI_LOWER],
        [USDT_LOWER, USDC_LOWER],
      ]);
      expect(broken.sourceCount).toBe("2");
      expect(broken.source).toBe(normal.source);
      expect(broken.status).toBe(normal.status);
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );

  /**
   * @spec route-panel AC-014 EC-04
   * @ac AC-014 EC-04
   * @given 0x가 선택되는 같은 입력에서 blockNumber가 없는 응답, "0x10"인 응답, 정상 대비 "20000000"
   * @when 패널이 ready가 된다
   * @then 앞의 두 표본은 0x 영역에 data-block이 없고, quote-route[data-source]와 useSwapQuote().status는 정상 대비와 같다
   */
  it(
    "[AC-014][EC-04] blockNumber가 없거나 형식 오류면 블록만 생략하고 경로 선택은 그대로다",
    async () => {
      async function observe(label: string, blockNumber: string | null) {
        const view = await renderZeroxSelected({ blockNumber });
        await waitForPanelReady(view, label);
        const zeroxArea = routeAreas().find((area) => area.getAttribute("data-source") === "0x");
        if (!zeroxArea) throw new Error(`${label}: 0x 경로 영역이 없다`);
        return {
          source: route().getAttribute("data-source"),
          status: view.result.current.quote.status,
          hasBlock: zeroxArea.hasAttribute("data-block"),
          block: zeroxArea.getAttribute("data-block"),
        };
      }

      const normal = await observe("정상 대비", "20000000");
      expect(normal.block, "정상 대비").toBe("20000000");

      const samples = [
        { label: "blockNumber 없음", blockNumber: null },
        { label: "blockNumber 0x10", blockNumber: "0x10" },
      ];
      for (const sample of samples) {
        resetSample();
        const result = await observe(sample.label, sample.blockNumber);

        expect(result.hasBlock, sample.label).toBe(false);
        expect(result.source, sample.label).toBe(normal.source);
        expect(result.status, sample.label).toBe(normal.status);
      }
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );

  /**
   * @spec route-panel AC-009 AC-013 EC-09
   * @ac AC-009 AC-013 EC-09
   * @given 0x가 선택되고 fills 중 DAI→USDC Curve의 proportionBps가 "12.5"이며 같은 구간에 다른 Curve fill이 없는 견적과, 그 값만 "1250"인 정상 대비
   * @when 패널이 ready가 된다
   * @then 그 막대는 data-proportion-bps=0과 "0%"이고, route-panel-segment 수·data-source-count·data-hops와 quote-route[data-source]·useSwapQuote().status는 정상 대비와 같다
   */
  it(
    "[AC-009][AC-013][EC-09] 형식 오류 proportionBps는 그 막대만 0%로 그리고 나머지 표시와 선택은 그대로다",
    async () => {
      async function observe(label: string, curveBps: string) {
        const view = await renderZeroxSelected({
          fills: [
            { from: ETH, to: DAI, source: "Uniswap_V3", proportionBps: "10000" },
            { from: DAI, to: USDC, source: "Curve", proportionBps: curveBps },
            { from: DAI, to: USDC, source: "Balancer_V2", proportionBps: "8750" },
          ],
          tokens: [ETH_TOKEN, DAI_TOKEN, USDC_TOKEN],
        });
        await waitForPanelReady(view, label);
        const area = selectedArea();
        const rows = segments(area);
        const daiUsdc = rows.find(
          (row) =>
            row.getAttribute("data-from") === DAI_LOWER &&
            row.getAttribute("data-to") === USDC_LOWER,
        );
        const curve = daiUsdc
          ? sources(daiUsdc).filter((bar) => bar.getAttribute("data-source") === "Curve")
          : [];
        if (curve.length !== 1)
          throw new Error(`${label}: DAI→USDC Curve 막대가 ${curve.length}개다`);
        return {
          curveBps: curve[0]!.getAttribute("data-proportion-bps"),
          curvePercent: barPercentText(curve[0]!, "Curve"),
          segmentCount: rows.length,
          sourceCount: area.getAttribute("data-source-count"),
          hops: area.getAttribute("data-hops"),
          source: route().getAttribute("data-source"),
          status: view.result.current.quote.status,
        };
      }

      const normal = await observe("정상 대비", "1250");
      expect(normal.curveBps, "정상 대비").toBe("1250");

      resetSample();
      const malformed = await observe("형식 오류 12.5", "12.5");

      expect(malformed.curveBps).toBe("0");
      expect(malformed.curvePercent).toBe("0%");
      expect(malformed.segmentCount).toBe(normal.segmentCount);
      expect(malformed.sourceCount).toBe(normal.sourceCount);
      expect(malformed.hops).toBe(normal.hops);
      expect(malformed.source).toBe(normal.source);
      expect(malformed.status).toBe(normal.status);
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );
});
