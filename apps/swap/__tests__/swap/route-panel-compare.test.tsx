import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import type { Address } from "viem";
import { mainnet } from "viem/chains";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateConnectorFn } from "wagmi";

import { type WagmiConfig, createWagmiConfig } from "@/config/wagmi";
import { useWalletRestore } from "@/hooks/use-wallet-restore";
import { useSwapQuote } from "@/providers/swap-quote-provider";

import {
  type BalanceRpcStub,
  type HoldGate,
  type QuoteRule,
  DEFAULT_SQRT_PRICE_X96_AFTER,
  allowanceWhen,
  defaultQuoteRule,
  installBalanceRpcStub,
  match,
  matchQuote,
  matchUsdPrice,
  sameAddress,
  stubRevertQuote,
} from "../support/rpc-balance-stub";
import { createStubEip1193, providerRpcError } from "../support/stub-eip1193";
import {
  TEST_ACCOUNT,
  advanceFakeTimeTo,
  clearCookies,
  createNoopWagmiStorage,
  mockConnector,
  renderAppHook,
  settlePendingWork,
  stubConnector,
  waitUntil,
  waitUntilAdvancingFakeClock,
} from "../support/wagmi-harness";
import {
  type ZeroxFill,
  type ZeroxResponder,
  type ZeroxRouteToken,
  matchZerox,
  zeroxReply,
} from "../support/zerox-stub";

// route-panel Plan Phase 3 통합 테스트: 다른 경로 비교(AC-007·015·016·019·020, EC-02·05·06·07).
// 앱 전체(실제 wagmi·Provider·화면)를 렌더링하고, 판정은 스펙 §4.2의 testid·data 속성
// (route-panel[data-state], route-panel-route[data-role·data-state·data-source·data-hops·data-source-count·data-block],
// route-panel-segment, route-panel-source, route-panel-amount[data-amount-raw], route-panel-unavailable[data-reason])과
// 견적 정보(quote-route[data-source], quote-amount-out[data-amount-out-raw], quote-price-impact[data-severity]),
// primary-button[data-state]로 한다. 문구는 스펙이 정한 안내 문구와 수령량 형식만 data 속성 판정과 함께 본다.
// mock 경계: 실제 wagmi·Provider·화면, wagmi mock 커넥터(복원 표본은 스텁 EIP-1193), 전역 fetch URL 라우팅 스텁
// (V3 견적·단가 aggregate3, allowance, 0x 프록시 응답 스텁, 붙잡기), 가짜 타이머, window focus 이벤트. vi.mock은 쓰지 않는다.
// 프록시 라우트는 거치지 않으며 실제 0x 응답 형태를 증명하지 못한다.
// 데이터 격리: 테스트(표본)마다 config·RPC 스텁(0x 스텁 포함)·QueryClient를 새로 만들고 clearCookies를 부른다.
// 기대 주소는 제품 config를 쓰지 않고 리터럴로 적는다. 기대 수령량은 테스트가 정한 고정 규칙 값이고, 수령량 문구는 리터럴이다.

const CASE_TIMEOUT_MS = 60_000;
const MULTI_SAMPLE_TIMEOUT_MS = 240_000;
const READY_TIMEOUT_MS = 15_000;

// 스펙 값: V3·0x 견적 주기 15초(F3 DoD-27, F13 DoD-5), 카드·견적 행 USD 단가 주기 60초(F9 DoD-26)
const REFETCH_MS = 15_000;
const PRICE_REFETCH_MS = 60_000;

let rpc: BalanceRpcStub;

beforeEach(() => {
  rpc = installBalanceRpcStub();
});

afterEach(() => {
  cleanup();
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

// 주기 타이머(setInterval·clearInterval)와 시계(Date)만 가짜로 둔다(F3 quote-refresh·F13 zerox-quote-read와 같은 방식).
function fakePeriodicTimers() {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
}

// ─── Ethereum 공식 주소(리터럴) ─────────────────────────────────────

const ETH: Address = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const DAI: Address = "0x6B175474E89094C44Da98b954EedeAC495271d0F";
// 스펙 §4.1(F5) Ethereum SwapRouter02
const ROUTER: Address = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";

const MAX_UINT256 = 2n ** 256n - 1n;

// ─── V3 견적 규칙(테스트 쪽) ─────────────────────────────────────────

// V3 고정 수령량(받는 USDC raw, 6자리). 문구는 `2,948.3012 USDC`(소수 4자리까지 버림, 천 단위 쉼표)다.
const V3_OUT = 2_948_301_234n;
const V3_OUT_TEXT = "2,948.3012 USDC";
const V3_FEE = 500;

// 500 티어만 성공하고 수령량이 `amountOut`인 V3 규칙
function fixedV3Rule(amountOut: bigint): QuoteRule {
  return {
    quote: (query) =>
      query.fee === V3_FEE
        ? { status: "ok", amountOut, sqrtPriceX96After: DEFAULT_SQRT_PRICE_X96_AFTER }
        : stubRevertQuote(),
    slot0: defaultQuoteRule.slot0,
  };
}

const FIXED_V3_RULE = fixedV3Rule(V3_OUT);

// 네 티어 모두 revert(V3 `no-route`)
const NO_ROUTE_V3_RULE: QuoteRule = { quote: stubRevertQuote, slot0: defaultQuoteRule.slot0 };

// 0x 수령량 표본(V3_OUT 기준)
const ZEROX_MORE = V3_OUT + 1_000_000n;
const ZEROX_MORE_TEXT = "2,949.3012 USDC";
const ZEROX_LESS = V3_OUT - 1_000n;

// ─── 화면 ─────────────────────────────────────────────────────────

type Side = "in" | "out";
type Role = "selected" | "alternative";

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

function quoteRouteSource(): string | null {
  return screen.queryByTestId("quote-route")?.getAttribute("data-source") ?? null;
}

function quoteAmountOut(): HTMLElement {
  return within(quoteDetails()).getByTestId("quote-amount-out");
}

function severity(): string | null {
  return within(quoteDetails()).getByTestId("quote-price-impact").getAttribute("data-severity");
}

function panel(): HTMLElement | null {
  return screen.queryByTestId("route-panel");
}

function panelState(): string | null {
  return panel()?.getAttribute("data-state") ?? null;
}

function routeAreas(): HTMLElement[] {
  const found = panel();
  return found ? within(found).queryAllByTestId("route-panel-route") : [];
}

function queryArea(role: Role): HTMLElement | null {
  return routeAreas().find((element) => element.getAttribute("data-role") === role) ?? null;
}

function area(role: Role): HTMLElement {
  const found = queryArea(role);
  if (!found) throw new Error(`route-panel-route[data-role="${role}"]가 없다`);
  return found;
}

function areaAttr(role: Role, name: string): string | null {
  return queryArea(role)?.getAttribute(name) ?? null;
}

function segments(element: HTMLElement): HTMLElement[] {
  return within(element).queryAllByTestId("route-panel-segment");
}

function sources(element: HTMLElement): HTMLElement[] {
  return within(element).queryAllByTestId("route-panel-source");
}

function amounts(element: HTMLElement): HTMLElement[] {
  return within(element).queryAllByTestId("route-panel-amount");
}

function unavailables(element: HTMLElement): HTMLElement[] {
  return within(element).queryAllByTestId("route-panel-unavailable");
}

function alternativeAmountRaw(): string | null {
  const found = queryArea("alternative");
  if (!found) return null;
  return amounts(found)[0]?.getAttribute("data-amount-raw") ?? null;
}

function alternativeReason(): string | null {
  const found = queryArea("alternative");
  if (!found) return null;
  return unavailables(found)[0]?.getAttribute("data-reason") ?? null;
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

// 보내는 칸은 처음에 ETH다.
async function enterPair(pair: Pair, amount = "1") {
  if (!sameAddress(pair.tokenIn, ETH)) await chooseToken("in", pair.tokenIn);
  await chooseToken("out", pair.tokenOut);
  await typeAmount(amount);
}

function focusWindow() {
  act(() => {
    window.dispatchEvent(new FocusEvent("focus"));
  });
}

function slippageOption(bps: number): HTMLElement {
  const popover = screen.queryByTestId("slippage-popover");
  if (!popover) throw new Error("slippage-popover가 없다");
  const option = within(popover)
    .getAllByTestId("slippage-option")
    .find((element) => element.getAttribute("data-slippage-bps") === String(bps));
  if (!option) throw new Error(`slippage-option ${bps}가 없다`);
  return option;
}

async function openSlippagePopover() {
  const button = screen.getByTestId("slippage-button");
  if (button.getAttribute("aria-expanded") !== "true") fireEvent.click(button);
  await waitUntil(() => expect(screen.queryByTestId("slippage-popover")).not.toBeNull());
}

// ─── 기록(갱신 전후 비교) ─────────────────────────────────────────

function dataAttributes(element: HTMLElement): Record<string, string> {
  return Object.fromEntries(
    Array.from(element.attributes)
      .filter((attribute) => attribute.name.startsWith("data-"))
      .map((attribute) => [attribute.name, attribute.value]),
  );
}

type AreaRecord = {
  attributes: Record<string, string>;
  segments: { attributes: Record<string, string>; sources: Record<string, string>[] }[];
  amountRaw: string | null;
  reason: string | null;
};

// 경로 영역의 data 속성, 구간·막대의 data 속성, 수령량 raw, 안내 사유를 기록한다.
function recordArea(role: Role): AreaRecord {
  const element = area(role);
  return {
    attributes: dataAttributes(element),
    segments: segments(element).map((segment) => ({
      attributes: dataAttributes(segment),
      sources: sources(segment).map(dataAttributes),
    })),
    amountRaw: amounts(element)[0]?.getAttribute("data-amount-raw") ?? null,
    reason: unavailables(element)[0]?.getAttribute("data-reason") ?? null,
  };
}

// ─── 렌더 ─────────────────────────────────────────────────────────

type Pair = { tokenIn: Address; tokenOut: Address };

const ETH_USDC: Pair = { tokenIn: ETH, tokenOut: USDC };

function useProbe() {
  return { quote: useSwapQuote(), wallet: useWalletRestore() };
}

function appConfig(connector: CreateConnectorFn): WagmiConfig {
  return createWagmiConfig({
    connectors: [connector],
    storage: createNoopWagmiStorage(),
    multiInjectedProviderDiscovery: false,
  });
}

// mock 커넥터로 Ethereum에 연결된 앱을 렌더링하고 페어·금액을 입력한다.
async function renderPair(pair: Pair, amount = "1") {
  const config = appConfig(mockConnector({ defaultConnected: true, reconnect: true }));
  const view = renderAppHook(useProbe, { config, initialChainId: mainnet.id });
  await waitUntil(
    () => expect(["select-token", "enter-amount"]).toContain(primaryState()),
    READY_TIMEOUT_MS,
  );
  await enterPair(pair, amount);
  return view;
}

type View = Awaited<ReturnType<typeof renderPair>>;

// 견적이 `success`이고 패널이 ready이며 두 경로 영역이 그려지기를 기다린다(전제 확인).
async function waitForPanel(view: View, expected: { selected: string; label?: string }) {
  const { label } = expected;
  await waitUntil(() => {
    expect(view.result.current.quote.status, label).toBe("success");
    expect(panelState(), label).toBe("ready");
    expect(quoteRouteSource(), label).toBe(expected.selected);
    expect(areaAttr("selected", "data-source"), label).toBe(expected.selected);
    expect(areaAttr("alternative", "data-state"), label).toBe("ready");
  }, READY_TIMEOUT_MS);
  await settlePendingWork();
}

// 그 입력의 첫 V3 견적 요청·첫 0x 요청 시각(가짜 시계) 중 늦은 쪽. 두 15초 주기가 모두 그 뒤 15초 안에 돈다.
function refreshPeriodStart(): number {
  const v3 = rpc.requests(matchQuote.input())[0];
  const zerox = rpc.zerox.requests()[0];
  if (!v3 || !zerox) throw new Error("V3 견적 요청 또는 0x 요청이 없다");
  return Math.max(v3.at, zerox.at);
}

type Trigger = "15초 주기" | "window focus";
const TRIGGERS: readonly Trigger[] = ["15초 주기", "window focus"];

async function triggerRefresh(trigger: Trigger, start: number) {
  if (trigger === "15초 주기") {
    await advanceFakeTimeTo(start + REFETCH_MS);
  } else {
    focusWindow();
  }
}

// 지갑이 계정 응답을 끝내지 않아 복원 중인 앱(F13 EC-28 표본과 같은 구성). 복원 제한 시간이 실제 시간으로
// 지나지 않도록 가짜 타이머를 켜고 시계는 필요한 만큼만 움직인다. 계정 응답을 오류로 끝내면 미연결로 복원이 끝난다.
async function renderRestoringApp() {
  vi.useFakeTimers();
  const stub = createStubEip1193({
    chainId: mainnet.id,
    accounts: [TEST_ACCOUNT],
    authorized: true,
  });
  let rejectAccounts!: (error: unknown) => void;
  const accounts = new Promise<readonly Address[]>((_resolve, reject) => {
    rejectAccounts = reject;
  });
  // 처리되지 않은 거부로 보지 않게 한다(지갑 쪽 호출자가 처리한다).
  accounts.catch(() => {});
  stub.setHandler("eth_accounts", () => accounts);
  const view = renderAppHook(useProbe, {
    config: appConfig(stubConnector(stub)),
    initialChainId: mainnet.id,
  });
  await settlePendingWork();
  expect(primaryState()).toBe("restoring");
  return {
    view,
    async endDisconnected() {
      await act(async () => {
        rejectAccounts(providerRpcError(-32603, "Internal error"));
      });
    },
  };
}

// 가짜 타이머(setTimeout 포함)에서 가짜 시계를 10ms씩 움직이며 기다린다.
function waitAdvancing(assertion: () => void) {
  return waitUntilAdvancingFakeClock(assertion, 10, READY_TIMEOUT_MS);
}

describe("경로 패널 비교 — 선택하지 않은 경로의 그림과 수령량, 견적이 없는 사유를 함께 보여 준다", () => {
  /**
   * @spec AC-015
   * @ac AC-015
   * @given 0x가 V3보다 많이 받아 선택된 ETH→USDC 견적(V3 수수료 티어 500, V3 amountOut 고정)
   * @when 패널이 ready가 된다
   * @then route-panel-route[data-role=alternative]는 data-source=v3, data-hops=1, data-source-count=1이고 data-block이 없으며, 그 안에 route-panel-segment 하나(data-from이 ETH 주소 소문자, data-to가 USDC 소문자 주소)와 route-panel-source 하나(data-source="Uniswap V3", data-fee=500, data-proportion-bps=10000)가 있고, route-panel-amount[data-amount-raw]가 V3 amountOut이고 문구가 같은 raw를 quote-amount-out 형식으로 바꾼 값과 같다
   */
  it(
    "[AC-015] 0x가 선택되면 V3 경로 그림과 V3 예상 수령량을 비교로 보여 준다",
    async () => {
      rpc.setQuoteRule(FIXED_V3_RULE);
      rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: ZEROX_MORE }));
      const view = await renderPair(ETH_USDC);
      await waitForPanel(view, { selected: "0x" });

      const alternative = area("alternative");
      expect(alternative.getAttribute("data-source")).toBe("v3");
      expect(alternative.getAttribute("data-hops")).toBe("1");
      expect(alternative.getAttribute("data-source-count")).toBe("1");
      expect(alternative.hasAttribute("data-block")).toBe(false);

      const altSegments = segments(alternative);
      expect(altSegments).toHaveLength(1);
      expect(altSegments[0]!.getAttribute("data-from")).toBe(ETH.toLowerCase());
      expect(altSegments[0]!.getAttribute("data-to")).toBe(USDC.toLowerCase());
      const altSources = sources(alternative);
      expect(altSources).toHaveLength(1);
      expect(altSources[0]!.getAttribute("data-source")).toBe("Uniswap V3");
      expect(altSources[0]!.getAttribute("data-fee")).toBe(String(V3_FEE));
      expect(altSources[0]!.getAttribute("data-proportion-bps")).toBe("10000");

      const altAmounts = amounts(alternative);
      expect(altAmounts).toHaveLength(1);
      expect(altAmounts[0]!.getAttribute("data-amount-raw")).toBe(V3_OUT.toString());
      // 수령량 문구: quote-amount-out과 같은 형식(리터럴). 같은 형식임을 선택 경로(0x)의 quote-amount-out 문구로도 확인한다.
      expect(quoteAmountOut().getAttribute("data-amount-out-raw")).toBe(ZEROX_MORE.toString());
      expect(quoteAmountOut().textContent).toContain(ZEROX_MORE_TEXT);
      expect(altAmounts[0]!.textContent).toContain(V3_OUT_TEXT);
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-015 AC-014
   * @ac AC-015 AC-014
   * @given 0x가 V3보다 적게 받아 V3가 선택된 견적이고 0x fills는 DAI→WETH Uniswap_V3 10000, WETH→USDC Curve 10000의 두 구간, blockNumber는 "20000000"
   * @when 패널이 ready가 된다
   * @then alternative 영역은 data-source=0x이고 0x fills대로 구간 (DAI→WETH), (WETH→USDC)와 각 막대가 있으며 data-hops=2, data-source-count=2, data-block=20000000이고, route-panel-amount[data-amount-raw]가 0x buyAmount다
   */
  it(
    "[AC-015][AC-014] V3가 선택되면 0x 경로 그림·블록과 0x 예상 수령량을 비교로 보여 준다",
    async () => {
      const fills: ZeroxFill[] = [
        { from: DAI, to: WETH, source: "Uniswap_V3", proportionBps: "10000" },
        { from: WETH, to: USDC, source: "Curve", proportionBps: "10000" },
      ];
      const tokens: ZeroxRouteToken[] = [
        { address: DAI, symbol: "DAI" },
        { address: WETH, symbol: "WETH" },
        { address: USDC, symbol: "USDC" },
      ];
      rpc.setQuoteRule(FIXED_V3_RULE);
      rpc.zerox.setDefault(
        zeroxReply.liquidity({
          buyAmount: ZEROX_LESS,
          fills,
          tokens,
          blockNumber: "20000000",
        }),
      );
      const view = await renderPair({ tokenIn: DAI, tokenOut: USDC });
      await waitForPanel(view, { selected: "v3" });

      const alternative = area("alternative");
      expect(alternative.getAttribute("data-source")).toBe("0x");
      const altSegments = segments(alternative);
      expect(
        altSegments.map((segment) => [
          segment.getAttribute("data-from"),
          segment.getAttribute("data-to"),
        ]),
      ).toEqual([
        [DAI.toLowerCase(), WETH.toLowerCase()],
        [WETH.toLowerCase(), USDC.toLowerCase()],
      ]);
      expect(
        altSegments.map((segment) =>
          sources(segment).map((bar) => [
            bar.getAttribute("data-source"),
            bar.getAttribute("data-proportion-bps"),
          ]),
        ),
      ).toEqual([[["Uniswap_V3", "10000"]], [["Curve", "10000"]]]);
      expect(alternative.getAttribute("data-hops")).toBe("2");
      expect(alternative.getAttribute("data-source-count")).toBe("2");
      expect(alternative.getAttribute("data-block")).toBe("20000000");
      expect(alternativeAmountRaw()).toBe(ZEROX_LESS.toString());
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-015 EC-06
   * @ac AC-015 EC-06
   * @given 연결 상태에서 V3 대상만 allowance가 충분하고 0x가 10bps 이하로 더 받아 승인 경로 우대로 V3가 선택된다(F13 EC-21 표본)
   * @when 패널이 ready가 된다
   * @then 선택 경로 영역은 v3이고 alternative 영역은 0x이며, route-panel-amount[data-amount-raw]가 quote-amount-out[data-amount-out-raw]보다 크다
   */
  it(
    "[AC-015][EC-06] 승인 경로 우대로 적게 받는 경로가 선택되면 더 받는 경로가 비교 영역에 더 큰 수령량으로 나온다",
    async () => {
      // 보내는 WETH(ERC-20) 1개. 차이 1,000은 승인된 경로 수령량의 10bps 이하다(F13 EC-15 우대 범위).
      const zeroxOut = V3_OUT + 1_000n;
      rpc.setQuoteRule(FIXED_V3_RULE);
      // V3 대상(SwapRouter02)만 allowance가 보내는 금액 이상이고, 0x 대상(AllowanceHolder)은 기본값 0이다.
      rpc.setAllowances(allowanceWhen({ spender: ROUTER }, MAX_UINT256));
      rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: zeroxOut }));
      const view = await renderPair({ tokenIn: WETH, tokenOut: USDC });
      await waitForPanel(view, { selected: "v3" });

      expect(areaAttr("selected", "data-source")).toBe("v3");
      expect(areaAttr("alternative", "data-source")).toBe("0x");
      const selectedRaw = quoteAmountOut().getAttribute("data-amount-out-raw");
      const alternativeRaw = alternativeAmountRaw();
      expect(selectedRaw).toBe(V3_OUT.toString());
      expect(alternativeRaw).toBe(zeroxOut.toString());
      expect(BigInt(alternativeRaw!)).toBeGreaterThan(BigInt(selectedRaw!));
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-016 EC-07
   * @ac AC-016 EC-07
   * @given V3 선택 표본: 0x 유동성 없음, 상류 오류(502), 키 없음(503). 0x 선택 표본: V3 직접 풀 없음(no-route), V3 견적 오류(error). 각각 다른 경로가 성공하는 정상 대비가 있다
   * @when 패널이 ready가 된다
   * @then alternative 영역에 route-panel-unavailable이 하나 있고 data-reason은 no-liquidity, unavailable, no-key, no-route, error이며 문구는 앞의 셋이 "0x 견적 없음", 뒤의 둘이 "V3 직접 풀 없음"·"V3 견적 실패"다
   * @then 그 영역에 route-panel-segment·route-panel-amount가 없고 data-hops·data-source-count·data-block이 없다
   * @then primary-button[data-state]와 quote-price-impact[data-severity]는 각 정상 대비와 같다
   */
  it(
    "[AC-016][EC-07] 다른 경로 견적이 없으면 사유별 안내 한 줄만 보이고 주 버튼과 가격 영향은 그대로다",
    async () => {
      type Observed = { primary: string | null; severity: string | null };
      type Setup = { v3: "fixed" | "no-route" | "error"; zerox: ZeroxResponder };

      // 같은 입력(ETH 1 → USDC)에서 V3·0x 결과만 바꿔 패널이 ready가 된 뒤를 관찰한다.
      async function observe(label: string, setup: Setup, selected: "v3" | "0x") {
        if (setup.v3 === "fixed") rpc.setQuoteRule(FIXED_V3_RULE);
        if (setup.v3 === "no-route") rpc.setQuoteRule(NO_ROUTE_V3_RULE);
        if (setup.v3 === "error") {
          rpc.setQuoteRule(FIXED_V3_RULE);
          rpc.failQuoteWhen(matchQuote.input());
        }
        rpc.zerox.setDefault(setup.zerox);
        const view = await renderPair(ETH_USDC);
        await waitForPanel(view, { selected, label });
        return { primary: primaryState(), severity: severity() } satisfies Observed;
      }

      const groups = [
        {
          selected: "v3",
          normal: { v3: "fixed", zerox: zeroxReply.liquidity({ buyAmount: ZEROX_LESS }) },
          samples: [
            {
              label: "0x 유동성 없음",
              setup: { v3: "fixed", zerox: zeroxReply.noLiquidity() },
              reason: "no-liquidity",
              text: "0x 견적 없음",
            },
            {
              label: "0x 상류 오류(502)",
              setup: { v3: "fixed", zerox: zeroxReply.upstreamError() },
              reason: "unavailable",
              text: "0x 견적 없음",
            },
            {
              label: "0x 키 없음(503)",
              setup: { v3: "fixed", zerox: zeroxReply.noKey() },
              reason: "no-key",
              text: "0x 견적 없음",
            },
          ],
        },
        {
          selected: "0x",
          normal: { v3: "fixed", zerox: zeroxReply.liquidity({ buyAmount: ZEROX_MORE }) },
          samples: [
            {
              label: "V3 직접 풀 없음",
              setup: { v3: "no-route", zerox: zeroxReply.liquidity({ buyAmount: ZEROX_MORE }) },
              reason: "no-route",
              text: "V3 직접 풀 없음",
            },
            {
              label: "V3 견적 오류",
              setup: { v3: "error", zerox: zeroxReply.liquidity({ buyAmount: ZEROX_MORE }) },
              reason: "error",
              text: "V3 견적 실패",
            },
          ],
        },
      ] as const satisfies readonly {
        selected: "v3" | "0x";
        normal: Setup;
        samples: readonly { label: string; setup: Setup; reason: string; text: string }[];
      }[];

      let first = true;
      for (const group of groups) {
        if (!first) resetSample();
        first = false;
        const normalLabel = `정상 대비(${group.selected} 선택)`;
        const normal = await observe(normalLabel, group.normal, group.selected);
        // 전제: 정상 대비는 다른 경로 영역에 그림과 수령량이 있다.
        expect(alternativeAmountRaw(), normalLabel).not.toBeNull();

        for (const sample of group.samples) {
          resetSample();
          const { label } = sample;
          const observed = await observe(label, sample.setup, group.selected);
          await waitUntil(
            () => expect(alternativeReason(), label).toBe(sample.reason),
            READY_TIMEOUT_MS,
          );
          await settlePendingWork();

          const alternative = area("alternative");
          const lines = unavailables(alternative);
          expect(lines, label).toHaveLength(1);
          expect(lines[0]!.getAttribute("data-reason"), label).toBe(sample.reason);
          expect(lines[0]!.textContent, label).toBe(sample.text);
          expect(segments(alternative), label).toHaveLength(0);
          expect(amounts(alternative), label).toHaveLength(0);
          expect(alternative.hasAttribute("data-hops"), label).toBe(false);
          expect(alternative.hasAttribute("data-source-count"), label).toBe(false);
          expect(alternative.hasAttribute("data-block"), label).toBe(false);
          expect(
            { primary: primaryState(), severity: severity() } satisfies Observed,
            label,
          ).toEqual(normal);
          expect(observed, label).toEqual(normal);
        }
      }
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );

  /**
   * @spec AC-019 EC-02
   * @ac AC-019 EC-02
   * @given V3가 선택된 ready 패널의 세 표본: (1) alternative에 0x 그림이 있고 새 슬리피지의 0x 응답은 유동성 있음, buyAmount가 이전 값과 다르며 V3 amountOut보다 작다 (2) alternative에 route-panel-unavailable[data-reason=no-liquidity]가 있고 새 0x 응답은 (1)과 같은 조건이다 (3) alternative에 0x 그림이 있고 새 0x 응답의 buyAmount가 V3 amountOut보다 크다
   * @when 슬리피지 프리셋을 바꾸고 새 0x 요청을 붙잡았다가 놓는다
   * @then 세 표본 모두 붙잡은 동안 alternative 영역은 data-state=loading이고 data-hops·data-source-count·data-block이 없으며 그 안에 route-panel-segment·route-panel-amount·route-panel-unavailable이 없고, 선택 경로 영역은 data-state=ready다
   * @then 놓은 뒤 (1)·(2)는 선택 경로 영역이 data-source=v3, alternative 영역이 data-state=ready이고 새 응답의 buyAmount가 data-amount-raw다
   * @then 놓은 뒤 (3)은 선택 경로 영역이 data-source=0x로 quote-route[data-source]와 같고, alternative 영역은 data-source=v3·data-state=ready이며 route-panel-amount[data-amount-raw]가 V3 amountOut이다
   */
  it(
    "[AC-019][EC-02] V3 선택 중 슬리피지 변경으로 0x를 다시 받는 동안 비교 영역만 스켈레톤이고 새 응답으로 다시 고른다",
    async () => {
      const NEW_SLIPPAGE_BPS = 100;
      const newSlippage = matchZerox.query({ slippagePpm: "10000" });
      const samples = [
        {
          label: "(1) 0x 그림 → 더 적은 새 0x",
          before: zeroxReply.liquidity({ buyAmount: ZEROX_LESS }),
          beforeCheck: () => expect(alternativeAmountRaw()).toBe(ZEROX_LESS.toString()),
          newBuy: V3_OUT - 2_000n,
          reselected: "v3",
        },
        {
          label: "(2) 안내 줄 → 더 적은 새 0x",
          before: zeroxReply.noLiquidity(),
          beforeCheck: () => expect(alternativeReason()).toBe("no-liquidity"),
          newBuy: V3_OUT - 2_000n,
          reselected: "v3",
        },
        {
          label: "(3) 0x 그림 → 더 많은 새 0x",
          before: zeroxReply.liquidity({ buyAmount: ZEROX_LESS }),
          beforeCheck: () => expect(alternativeAmountRaw()).toBe(ZEROX_LESS.toString()),
          newBuy: V3_OUT + 1_000n,
          reselected: "0x",
        },
      ] as const;

      for (const [index, sample] of samples.entries()) {
        const { label } = sample;
        if (index > 0) resetSample();
        rpc.setQuoteRule(FIXED_V3_RULE);
        rpc.zerox.setDefault(sample.before);
        rpc.zerox.respondWhen(newSlippage, zeroxReply.liquidity({ buyAmount: sample.newBuy }));
        const view = await renderPair(ETH_USDC);
        await waitForPanel(view, { selected: "v3", label });
        sample.beforeCheck();
        // 전제: 새 0x 응답의 buyAmount가 이전 값과 다르다.
        expect(sample.newBuy, label).not.toBe(ZEROX_LESS);

        await openSlippagePopover();
        const gate = rpc.zerox.hold(newSlippage);
        fireEvent.click(slippageOption(NEW_SLIPPAGE_BPS));
        await waitUntil(() => expect(gate.heldCount, label).toBeGreaterThanOrEqual(1));
        await settlePendingWork();

        // 붙잡은 동안
        expect(panelState(), label).toBe("ready");
        expect(areaAttr("selected", "data-state"), label).toBe("ready");
        expect(areaAttr("selected", "data-source"), label).toBe("v3");
        const loading = area("alternative");
        expect(loading.getAttribute("data-state"), label).toBe("loading");
        expect(loading.hasAttribute("data-hops"), label).toBe(false);
        expect(loading.hasAttribute("data-source-count"), label).toBe(false);
        expect(loading.hasAttribute("data-block"), label).toBe(false);
        expect(segments(loading), label).toHaveLength(0);
        expect(amounts(loading), label).toHaveLength(0);
        expect(unavailables(loading), label).toHaveLength(0);

        gate.release();
        await waitUntil(() => {
          expect(areaAttr("alternative", "data-state"), label).toBe("ready");
          expect(areaAttr("selected", "data-source"), label).toBe(sample.reselected);
        }, READY_TIMEOUT_MS);
        await settlePendingWork();

        // 놓은 뒤
        expect(view.result.current.quote.status, label).toBe("success");
        expect(areaAttr("selected", "data-source"), label).toBe(sample.reselected);
        expect(quoteRouteSource(), label).toBe(sample.reselected);
        expect(areaAttr("alternative", "data-state"), label).toBe("ready");
        if (sample.reselected === "v3") {
          expect(alternativeAmountRaw(), label).toBe(sample.newBuy.toString());
        } else {
          expect(areaAttr("alternative", "data-source"), label).toBe("v3");
          expect(alternativeAmountRaw(), label).toBe(V3_OUT.toString());
        }
      }
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );

  /**
   * @spec AC-020
   * @ac AC-020
   * @given 0x가 V3보다 많이 받아 선택된 ready 패널에서 두 route-panel-route의 data 속성, 각 route-panel-segment·route-panel-source의 data 속성, route-panel-amount[data-amount-raw]를 기록했다
   * @when 주기 갱신 시점까지 시간을 보내 다시 읽는 V3·0x 요청을 붙잡고(다음 표본에서는 창 포커스 복귀로 다시 읽는 요청을 붙잡음), 이어서 0x buyAmount와 V3 amountOut을 모두 새 값(0x가 여전히 더 많음)으로 바꿔 놓는다
   * @then 붙잡은 동안 route-panel[data-state]는 ready이고 기록한 속성과 수령량이 모두 같다
   * @then 놓은 뒤 quote-route[data-source]는 0x이고 quote-amount-out의 raw가 새 buyAmount이며, alternative 영역의 route-panel-amount[data-amount-raw]가 새 V3 amountOut이다
   */
  it(
    "[AC-020] 같은 입력을 주기·포커스로 다시 받는 동안 이전 그림을 유지하고 새 결과로 교체한다",
    async () => {
      const newV3Out = V3_OUT + 500_000n;
      const newZeroxOut = ZEROX_MORE + 500_000n;
      // 전제: 새 값에서도 0x가 더 받는다.
      expect(newZeroxOut).toBeGreaterThan(newV3Out);

      for (const [index, trigger] of TRIGGERS.entries()) {
        if (index > 0) resetSample();
        fakePeriodicTimers();
        rpc.setQuoteRule(FIXED_V3_RULE);
        rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: ZEROX_MORE }));
        const view = await renderPair(ETH_USDC);
        await waitForPanel(view, { selected: "0x", label: trigger });
        const before = { selected: recordArea("selected"), alternative: recordArea("alternative") };
        expect(before.alternative.amountRaw, trigger).toBe(V3_OUT.toString());
        const start = refreshPeriodStart();

        rpc.setQuoteRule(fixedV3Rule(newV3Out));
        rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: newZeroxOut }));
        const v3Gate = rpc.holdQuote();
        const zeroxGate = rpc.zerox.hold();
        await triggerRefresh(trigger, start);
        await waitUntil(() => {
          expect(v3Gate.heldCount, trigger).toBeGreaterThanOrEqual(1);
          expect(zeroxGate.heldCount, trigger).toBeGreaterThanOrEqual(1);
        }, READY_TIMEOUT_MS);
        await settlePendingWork();

        // 붙잡은 동안
        expect(panelState(), trigger).toBe("ready");
        expect(
          { selected: recordArea("selected"), alternative: recordArea("alternative") },
          trigger,
        ).toEqual(before);

        v3Gate.release();
        zeroxGate.release();
        await waitUntil(() => {
          expect(quoteAmountOut().getAttribute("data-amount-out-raw"), trigger).toBe(
            newZeroxOut.toString(),
          );
          expect(alternativeAmountRaw(), trigger).toBe(newV3Out.toString());
        }, READY_TIMEOUT_MS);
        await settlePendingWork();

        // 놓은 뒤
        expect(panelState(), trigger).toBe("ready");
        expect(quoteRouteSource(), trigger).toBe("0x");
        expect(quoteAmountOut().getAttribute("data-amount-out-raw"), trigger).toBe(
          newZeroxOut.toString(),
        );
        expect(alternativeAmountRaw(), trigger).toBe(newV3Out.toString());
      }
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );

  /**
   * @spec AC-020
   * @ac AC-020
   * @given (1) 0x가 V3보다 적게 받아 V3가 선택되고 alternative에 0x 그림이 있는 ready 패널, (2) 0x가 유동성 없음이라 V3가 선택되고 alternative에 route-panel-unavailable[data-reason=no-liquidity]가 있는 ready 패널. 각 표본에서 alternative 영역의 data 속성, route-panel-segment·route-panel-source의 data 속성, route-panel-amount[data-amount-raw]를 기록했다
   * @when 주기 갱신 시점까지 시간을 보내 다시 읽는 V3·0x 요청을 붙잡는다(다음 표본에서는 창 포커스 복귀로 다시 읽는 요청을 붙잡음)
   * @then 붙잡은 동안 두 표본 모두 alternative 영역은 data-state=ready이고, (1)은 기록한 segment·source 속성과 data-amount-raw가 같으며, (2)는 route-panel-unavailable[data-reason=no-liquidity]가 그대로 있다
   */
  it(
    "[AC-020] V3 선택 중 같은 입력을 다시 받는 동안 비교 영역의 0x 그림과 안내 줄을 유지한다",
    async () => {
      const samples = [
        {
          label: "(1) 0x 그림",
          zerox: zeroxReply.liquidity({ buyAmount: ZEROX_LESS }),
          kind: "drawing",
        },
        { label: "(2) 유동성 없음 안내 줄", zerox: zeroxReply.noLiquidity(), kind: "notice" },
      ] as const;

      let first = true;
      for (const sample of samples) {
        for (const trigger of TRIGGERS) {
          const label = `${sample.label} · ${trigger}`;
          if (!first) resetSample();
          first = false;
          fakePeriodicTimers();
          rpc.setQuoteRule(FIXED_V3_RULE);
          rpc.zerox.setDefault(sample.zerox);
          const view = await renderPair(ETH_USDC);
          await waitForPanel(view, { selected: "v3", label });
          if (sample.kind === "notice") {
            await waitUntil(
              () => expect(alternativeReason(), label).toBe("no-liquidity"),
              READY_TIMEOUT_MS,
            );
          } else {
            expect(alternativeAmountRaw(), label).toBe(ZEROX_LESS.toString());
          }
          const before = recordArea("alternative");
          const start = refreshPeriodStart();

          const v3Gate = rpc.holdQuote();
          const zeroxGate = rpc.zerox.hold();
          await triggerRefresh(trigger, start);
          await waitUntil(() => {
            expect(v3Gate.heldCount, label).toBeGreaterThanOrEqual(1);
            expect(zeroxGate.heldCount, label).toBeGreaterThanOrEqual(1);
          }, READY_TIMEOUT_MS);
          await settlePendingWork();

          // 붙잡은 동안
          expect(panelState(), label).toBe("ready");
          expect(areaAttr("alternative", "data-state"), label).toBe("ready");
          const during = recordArea("alternative");
          if (sample.kind === "drawing") {
            expect(during.segments, label).toEqual(before.segments);
            expect(during.amountRaw, label).toBe(before.amountRaw);
          } else {
            expect(during.reason, label).toBe("no-liquidity");
          }

          v3Gate.release();
          zeroxGate.release();
        }
      }
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );

  /**
   * @spec AC-020
   * @ac AC-020
   * @given (1) V3가 선택된 ready 패널, (2) 0x가 V3보다 많이 받아 선택되고 alternative에 V3 그림이 있는 ready 패널. 각 표본에서 V3 영역의 data 속성, route-panel-segment·route-panel-source의 data 속성, (2)의 route-panel-amount[data-amount-raw]를 기록했다
   * @when 주기 갱신의 V3 견적 읽기가 실패한다
   * @then (1)은 패널이 ready이고 선택 경로 영역의 data-source·data-fee, segment·source 속성과 quote-amount-out이 실패 전과 같다
   * @then (2)는 alternative 영역이 data-source=v3·data-state=ready이고 route-panel-unavailable이 없으며, segment·source 속성과 data-amount-raw가 실패 전과 같다
   */
  it(
    "[AC-020] V3 갱신 읽기가 실패하면 선택이든 비교든 V3 영역의 이전 표시를 유지한다",
    async () => {
      const samples = [
        {
          label: "(1) V3 선택",
          zerox: zeroxReply.liquidity({ buyAmount: ZEROX_LESS }),
          selected: "v3",
          v3Role: "selected",
        },
        {
          label: "(2) 0x 선택, V3 비교",
          zerox: zeroxReply.liquidity({ buyAmount: ZEROX_MORE }),
          selected: "0x",
          v3Role: "alternative",
        },
      ] as const;

      for (const [index, sample] of samples.entries()) {
        const { label } = sample;
        if (index > 0) resetSample();
        fakePeriodicTimers();
        rpc.setQuoteRule(FIXED_V3_RULE);
        rpc.zerox.setDefault(sample.zerox);
        const view = await renderPair(ETH_USDC);
        await waitForPanel(view, { selected: sample.selected, label });
        const before = recordArea(sample.v3Role);
        const amountOutBefore = quoteAmountOut().getAttribute("data-amount-out-raw");
        expect(before.attributes["data-source"], label).toBe("v3");
        const start = refreshPeriodStart();
        const seq = rpc.requests().length;
        const zeroxSeq = rpc.zerox.requests().length;

        rpc.failQuoteWhen(matchQuote.input());
        await advanceFakeTimeTo(start + REFETCH_MS);
        await waitUntil(() => {
          expect(
            rpc
              .requests(match.since(seq, matchQuote.input()))
              .some((request) => request.status === "failed"),
            label,
          ).toBe(true);
          const zeroxRefresh = rpc.zerox.requests(matchZerox.since(zeroxSeq));
          expect(zeroxRefresh.length, label).toBeGreaterThan(0);
          expect(
            zeroxRefresh.every((request) => request.status !== "pending"),
            label,
          ).toBe(true);
        }, READY_TIMEOUT_MS);
        await settlePendingWork();

        expect(view.result.current.quote.status, label).toBe("success");
        expect(panelState(), label).toBe("ready");
        const after = recordArea(sample.v3Role);
        expect(after.attributes["data-source"], label).toBe("v3");
        expect(after.attributes["data-state"], label).toBe("ready");
        expect(after.segments, label).toEqual(before.segments);
        if (sample.v3Role === "selected") {
          expect(sources(area("selected"))[0]?.getAttribute("data-fee"), label).toBe(
            String(V3_FEE),
          );
          expect(quoteAmountOut().getAttribute("data-amount-out-raw"), label).toBe(amountOutBefore);
        } else {
          expect(unavailables(area("alternative")), label).toHaveLength(0);
          expect(after.amountRaw, label).toBe(before.amountRaw);
          expect(after.amountRaw, label).toBe(V3_OUT.toString());
        }
      }
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );

  /**
   * @spec AC-020 AC-016
   * @ac AC-020 AC-016
   * @given 0x가 선택된 ready 패널
   * @when 주기 갱신의 0x 응답이 상류 오류(502)다
   * @then 선택 경로 영역이 v3로 바뀌고 alternative 영역에 route-panel-unavailable[data-reason=unavailable]이 있으며, quote-route[data-source]도 v3다
   */
  it(
    "[AC-020][AC-016] 0x 갱신이 사용 불가로 끝나면 새 결과로 보고 다시 고른 경로로 그린다",
    async () => {
      fakePeriodicTimers();
      rpc.setQuoteRule(FIXED_V3_RULE);
      rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: ZEROX_MORE }));
      const view = await renderPair(ETH_USDC);
      await waitForPanel(view, { selected: "0x" });
      const start = refreshPeriodStart();
      const zeroxSeq = rpc.zerox.requests().length;

      rpc.zerox.setDefault(zeroxReply.upstreamError());
      await advanceFakeTimeTo(start + REFETCH_MS);
      await waitUntil(() => {
        expect(
          rpc.zerox
            .requests(matchZerox.since(zeroxSeq))
            .some((request) => request.responseStatus === 502),
        ).toBe(true);
      }, READY_TIMEOUT_MS);
      await waitUntil(() => {
        expect(areaAttr("selected", "data-source")).toBe("v3");
        expect(alternativeReason()).toBe("unavailable");
      }, READY_TIMEOUT_MS);
      await settlePendingWork();

      expect(view.result.current.quote.status).toBe("success");
      expect(areaAttr("selected", "data-source")).toBe("v3");
      expect(areaAttr("alternative", "data-source")).toBe("0x");
      expect(alternativeReason()).toBe("unavailable");
      expect(quoteRouteSource()).toBe("v3");
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-020
   * @ac AC-020
   * @given 0x가 선택된 ready 패널
   * @when USD 단가 갱신 시점까지 시간을 보내 단가 요청만 붙잡는다
   * @then 붙잡은 동안 route-panel[data-state]는 ready이고 두 영역의 data 속성이 붙잡기 전과 같다
   */
  it(
    "[AC-020] 0x 선택 중 USD 단가를 다시 읽는 동안에도 패널은 ready를 유지한다",
    async () => {
      fakePeriodicTimers();
      rpc.setQuoteRule(FIXED_V3_RULE);
      rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: ZEROX_MORE }));
      const view = await renderPair(ETH_USDC);
      await waitForPanel(view, { selected: "0x" });
      const before = {
        selected: dataAttributes(area("selected")),
        alternative: dataAttributes(area("alternative")),
      };
      const firstPrice = rpc.requests(matchUsdPrice.any)[0];
      if (!firstPrice) throw new Error("USD 단가 요청이 없다");

      const gate: HoldGate = rpc.holdUsdPrice();
      await advanceFakeTimeTo(firstPrice.at + PRICE_REFETCH_MS);
      await waitUntil(() => expect(gate.heldCount).toBeGreaterThanOrEqual(1), READY_TIMEOUT_MS);
      await settlePendingWork();

      // 붙잡은 동안
      expect(panelState()).toBe("ready");
      expect({
        selected: dataAttributes(area("selected")),
        alternative: dataAttributes(area("alternative")),
      }).toEqual(before);

      gate.release();
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-007 AC-015 EC-05
   * @ac AC-007 AC-015 EC-05
   * @given 저장된 연결로 지갑을 복원하는 중이며 V3 견적만으로 견적이 success다(F13 EC-28). 복원 뒤 0x 응답은 (1) V3보다 적은 buyAmount, (2) 유동성 없음 표본이다
   * @when 복원 중 패널을 확인한 뒤 복원이 끝나 0x 응답이 온다
   * @then 복원 중에는 선택 경로 영역(data-source=v3)만 있고 route-panel-route[data-role=alternative]가 없다
   * @then 복원 뒤 두 표본 모두 선택 경로 영역은 data-source=v3로 quote-route[data-source]와 같고, alternative 영역은 data-source=0x이며, (1)은 route-panel-amount[data-amount-raw]가 0x buyAmount이고 (2)는 route-panel-unavailable[data-reason=no-liquidity]다
   */
  it(
    "[AC-007][AC-015][EC-05] 지갑 복원 중에는 비교 영역을 그리지 않고 복원 뒤 그린다",
    async () => {
      const samples = [
        { label: "(1) 0x가 더 적음", zerox: zeroxReply.liquidity({ buyAmount: ZEROX_LESS }) },
        { label: "(2) 0x 유동성 없음", zerox: zeroxReply.noLiquidity() },
      ] as const;

      for (const [index, sample] of samples.entries()) {
        const { label } = sample;
        if (index > 0) resetSample();
        rpc.setQuoteRule(FIXED_V3_RULE);
        rpc.zerox.setDefault(sample.zerox);
        const restore = await renderRestoringApp();
        const { view } = restore;

        await enterPair(ETH_USDC);
        await waitAdvancing(() => {
          expect(view.result.current.quote.status, label).toBe("success");
          expect(panelState(), label).toBe("ready");
          expect(areaAttr("selected", "data-source"), label).toBe("v3");
        });
        // 복원 중
        expect(primaryState(), label).toBe("restoring");
        expect(view.result.current.wallet.status, label).toBe("restoring");
        expect(rpc.zerox.requests(), label).toHaveLength(0);
        expect(routeAreas(), label).toHaveLength(1);
        expect(areaAttr("selected", "data-source"), label).toBe("v3");
        expect(queryArea("alternative"), label).toBeNull();

        await restore.endDisconnected();
        await waitAdvancing(() => {
          expect(rpc.zerox.requests().length, label).toBeGreaterThan(0);
          expect(view.result.current.quote.status, label).toBe("success");
          expect(areaAttr("alternative", "data-source"), label).toBe("0x");
          expect(areaAttr("alternative", "data-state"), label).toBe("ready");
        });

        // 복원 뒤
        expect(areaAttr("selected", "data-source"), label).toBe("v3");
        expect(quoteRouteSource(), label).toBe("v3");
        expect(areaAttr("alternative", "data-source"), label).toBe("0x");
        if (index === 0) {
          expect(alternativeAmountRaw(), label).toBe(ZEROX_LESS.toString());
        } else {
          expect(alternativeReason(), label).toBe("no-liquidity");
        }
      }
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );

  /**
   * @spec AC-006 AC-021
   * @ac AC-006 AC-021
   * @given 저장된 연결로 지갑을 복원하는 중(F13 EC-28 표본, ETH→USDC)이고 V3 직접 풀이 없어 견적이 no-route인 route-panel[data-state=no-route], 슬리피지 0.5%
   * @when 복원이 끝나기 전에 슬리피지 프리셋을 1.0%로 바꾼다
   * @then 응답을 기다리지 않고 route-panel-slippage[data-bps]가 100이며, route-panel[data-state]는 no-route를 유지하고, 그 시점에 지갑은 아직 복원 중(primary-button[data-state]가 복원 중 상태)이며, 0x 요청 기록은 0건이다
   */
  it(
    "[AC-006][AC-021] 지갑 복원 중 경로 없음 패널은 슬리피지 변경을 바로 반영한다",
    async () => {
      rpc.setQuoteRule(NO_ROUTE_V3_RULE);
      const restore = await renderRestoringApp();
      const { view } = restore;

      await enterPair(ETH_USDC);
      // 전제: 복원 중 V3 no-route로 경로 없음 패널이고 슬리피지는 기본 0.5%다.
      await waitAdvancing(() => {
        expect(view.result.current.quote.status).toBe("no-route");
        expect(panelState()).toBe("no-route");
        expect(within(panel()!).queryAllByTestId("route-panel-slippage")).toHaveLength(1);
        expect(within(panel()!).getByTestId("route-panel-slippage").getAttribute("data-bps")).toBe(
          "50",
        );
      });
      expect(primaryState()).toBe("restoring");
      expect(rpc.zerox.requests()).toHaveLength(0);

      await openSlippagePopover();
      fireEvent.click(slippageOption(100));

      // 응답을 기다리지 않고(클릭 직후) 판정한다.
      expect(within(panel()!).getByTestId("route-panel-slippage").getAttribute("data-bps")).toBe(
        "100",
      );
      expect(panelState()).toBe("no-route");
      expect(primaryState()).toBe("restoring");
      expect(view.result.current.wallet.status).toBe("restoring");
      expect(rpc.zerox.requests()).toHaveLength(0);
    },
    CASE_TIMEOUT_MS,
  );
});
