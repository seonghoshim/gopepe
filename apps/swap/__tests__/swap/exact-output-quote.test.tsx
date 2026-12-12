import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { type Address, formatUnits } from "viem";
import { mainnet } from "viem/chains";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateConnectorFn } from "wagmi";

import { type WagmiConfig, createWagmiConfig } from "@/config/wagmi";
import { useWalletRestore } from "@/hooks/use-wallet-restore";
import { useSwapForm } from "@/providers/swap-form-provider";
import { useSwapQuote, useSwapRoute, useSwapTradeQuote } from "@/providers/swap-quote-provider";

import {
  type BalanceRpcStub,
  type ExactOutputQuoteQuery,
  type ExactOutputQuoteRule,
  type RequestMatcher,
  type Slot0Query,
  type Slot0Response,
  type StubFeeTier,
  type StubPrice,
  STUB_Q96,
  allowanceWhen,
  balancesWith,
  defaultExactOutputQuoteRule,
  defaultQuoteRule,
  expectedStubUsdPrice,
  installBalanceRpcStub,
  match,
  matchExactOutputQuote,
  matchQuote,
  sameAddress,
  stubRevertQuote,
  stubUsdMicros,
} from "../support/rpc-balance-stub";
import { type StubEip1193, createStubEip1193 } from "../support/stub-eip1193";
import {
  TEST_ACCOUNT,
  advanceFakeClockInSteps,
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
  type ZeroxRequest,
  type ZeroxResponder,
  matchZerox,
  zeroxReply,
} from "../support/zerox-stub";

// exact-output Phase 5 통합 테스트: 받는 금액 지정 견적, 경로, 표시.
// 앱 전체(실제 wagmi·Provider·화면)를 wagmi mock 커넥터로 Ethereum에 렌더링한다.
// mock 경계: 전역 fetch URL 라우팅 스텁(rpc-balance-stub의 JSON-RPC·aggregate3, zerox-stub의 0x 프록시 응답). vi.mock은 쓰지 않는다.
// 판정은 testid와 data 속성(token-field[data-specified], amount-input[data-amount-in-raw], quote-amount-in-maximum,
// quote-route, route-panel[data-trade-type], primary-button[data-state])과 견적 상태로 한다. 문구는 판정하지 않는다.
// 기대 주소는 제품 config를 쓰지 않고 리터럴로 적는다.

const CASE_TIMEOUT_MS = 60_000;
const MULTI_SAMPLE_TIMEOUT_MS = 240_000;
const READY_TIMEOUT_MS = 10_000;

let rpc: BalanceRpcStub;

beforeEach(() => {
  rpc = installBalanceRpcStub();
  commitLog = [];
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
  commitLog = [];
}

// ─── Ethereum 공식 주소(리터럴) ─────────────────────────────────────

const ETH: Address = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const DAI: Address = "0x6B175474E89094C44Da98b954EedeAC495271d0F";
// 스펙 §4.1(F5) Ethereum SwapRouter02
const ROUTER: Address = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";
// 계정 변경 표본의 두 번째 계정
const SECOND_ACCOUNT: Address = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";

const MAX_UINT256 = 2n ** 256n - 1n;
const ONE_ETH = 10n ** 18n;
const BPS = 10_000n;

// 받는 칸 지정 금액 표본: 2,500 USDC
const AMOUNT_OUT_TEXT = "2500";
const AMOUNT_OUT_RAW = 2_500_000_000n;

// 스펙 값: 입력 반영 대기 300ms, 주기 15초(F3 DoD-26·27)
const DEBOUNCE_MS = 300;
const REFETCH_MS = 15_000;

// ─── V3 받는 금액 지정 견적 규칙(테스트 쪽) ─────────────────────────

// WETH/USDC 풀의 slot0 가격. token0 = USDC, token1 = WETH이고 sqrtPriceX96² / 2^192 = 4 × 10^8(WETH raw / USDC raw)이라
// slot0 가격으로 1 WETH = 2,500 USDC다(WETH → USDC 현물 수령량 = amountIn / 4 × 10^8).
const SPOT_SQRT_PRICE_X96 = STUB_Q96 * 20_000n;
const WEI_PER_USDC_RAW = 400_000_000n;

function spotSlot0(): Slot0Response {
  return { status: "ok", sqrtPriceX96: SPOT_SQRT_PRICE_X96 };
}

type TierAmount = bigint | ((query: ExactOutputQuoteQuery) => bigint);

// 티어별 보낼 양을 정한 규칙. 빠진 티어는 revert, slot0은 표본 현물가(모든 티어)다.
function v3Rule(
  tiers: Partial<Record<StubFeeTier, TierAmount>>,
  slot0: (query: Slot0Query) => Slot0Response = spotSlot0,
): ExactOutputQuoteRule {
  return {
    quote: (query) => {
      const amount = tiers[query.fee];
      if (amount === undefined) return { status: "revert" };
      return {
        status: "ok",
        amountIn: typeof amount === "function" ? amount(query) : amount,
        sqrtPriceX96After: STUB_Q96 * 2n,
      };
    },
    slot0,
  };
}

// 기본 표본의 예상 보낼 양: 현물가보다 30bps 많이 보낸다(500 티어). 가격 영향은 normal 등급이다.
function baseAmountIn(amountOut: bigint): bigint {
  return (amountOut * WEI_PER_USDC_RAW * 10_030n) / BPS;
}

// 500 티어가 가장 적게, 3000 티어가 그보다 많이 보낸다. 100·10000 티어는 revert다.
const BASE_RULE = v3Rule({
  500: (query) => baseAmountIn(query.amount),
  3000: (query) => (query.amount * WEI_PER_USDC_RAW * 10_060n) / BPS,
});

// 0x가 V3 기본 표본보다 더 보내는 양(V3 선택)
const ZEROX_EXTRA = 1_000_000_000_000_000n;

// 받는 금액 지정 0x 요청에 V3 기본 표본보다 더 보내는 응답(V3 선택)
function zeroxMoreThanBase(): ZeroxResponder {
  return zeroxReply.liquidity((request) => ({
    sellAmount: baseAmountIn(BigInt(request.query.buyAmount ?? "0")) + ZEROX_EXTRA,
  }));
}

function ceilDiv(a: bigint, b: bigint): bigint {
  return (a + b - 1n) / b;
}

// 최대 지불량(테스트 쪽 계산): ceil(amountIn × (10000 + bps) / 10000)
function expectedMaximum(amountIn: bigint, bps: bigint): bigint {
  return ceilDiv(amountIn * (BPS + bps), BPS);
}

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

// ─── 화면 ─────────────────────────────────────────────────────────

type Side = "in" | "out";

function field(side: Side): HTMLElement {
  const found = screen
    .getAllByTestId("token-field")
    .find((element) => element.getAttribute("data-side") === side);
  if (!found) throw new Error(`token-field[data-side="${side}"]가 없다`);
  return found;
}

function amountInput(side: Side): HTMLInputElement {
  return within(field(side)).getByTestId("amount-input") as HTMLInputElement;
}

function amountInRaw(): string | null {
  return amountInput("in").getAttribute("data-amount-in-raw");
}

function skeletonCount(element: HTMLElement): number {
  return within(element).queryAllByTestId("quote-skeleton").length;
}

function usdMicros(side: Side): string | null {
  return within(field(side)).getByTestId("usd-value").getAttribute("data-usd-micros");
}

function primaryState(): string | null {
  return screen.getByTestId("primary-button").getAttribute("data-state");
}

function routeAttr(name: string): string | null {
  return screen.queryByTestId("quote-route")?.getAttribute(name) ?? null;
}

function hasRouteAttr(name: string): boolean {
  const route = screen.queryByTestId("quote-route");
  if (!route) throw new Error("quote-route가 없다");
  return route.hasAttribute(name);
}

function severity(): string | null {
  return screen.queryByTestId("quote-price-impact")?.getAttribute("data-severity") ?? null;
}

function routePanel(): HTMLElement {
  return screen.getByTestId("route-panel");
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

async function typeAmount(side: Side, value: string) {
  fireEvent.change(amountInput(side), { target: { value } });
  await waitUntil(() => expect(amountInput(side).value).toBe(value));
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

function maximumRows(): HTMLElement[] {
  return screen.queryAllByTestId("quote-amount-in-maximum");
}

function maximumRaw(): string | null {
  return maximumRows()[0]?.getAttribute("data-amount-in-maximum-raw") ?? null;
}

// ─── 렌더 ─────────────────────────────────────────────────────────

type Commit = {
  // 견적 입력(지정 방향, 두 칸 금액 문자열, 보내는 토큰, 연결 계정)
  inputKey: string;
  status: string;
  // useSwapTradeQuote().amountInRaw
  amountInRaw: string | null;
};

// 커밋마다 견적 상태와 보내는 칸 예상 보낼 양을 기록한다(즉시 판정·이전 응답 반영 판정용).
let commitLog: Commit[] = [];

function useProbe() {
  const probe = {
    quote: useSwapQuote(),
    trade: useSwapTradeQuote(),
    route: useSwapRoute(),
    form: useSwapForm(),
    wallet: useWalletRestore(),
  };
  useLayoutEffect(() => {
    commitLog.push({
      inputKey: [
        probe.form.tradeType,
        probe.form.amountIn,
        probe.form.amountOut,
        probe.form.tokenIn?.address.toLowerCase() ?? "none",
        probe.wallet.address?.toLowerCase() ?? "none",
      ].join(":"),
      status: probe.quote.status,
      amountInRaw: probe.trade.amountInRaw?.toString() ?? null,
    });
  });
  return probe;
}

type Probe = ReturnType<typeof useProbe>;
type App = { probe: () => Probe; config: WagmiConfig; stub?: StubEip1193 };

function appConfig(connectors: CreateConnectorFn[] = []): WagmiConfig {
  return createWagmiConfig({
    connectors,
    storage: createNoopWagmiStorage(),
    multiInjectedProviderDiscovery: false,
  });
}

function mount(config: WagmiConfig, stub?: StubEip1193): App {
  const view = renderAppHook(useProbe, { config, initialChainId: mainnet.id });
  return { probe: () => view.result.current, config, stub };
}

// Ethereum에 연결된 앱. `mock`은 wagmi mock 커넥터, `stub`은 스텁 EIP-1193(계정 변경 표본)이다.
async function renderConnectedApp(wallet: "mock" | "stub" = "mock"): Promise<App> {
  const stub =
    wallet === "stub"
      ? createStubEip1193({ chainId: mainnet.id, accounts: [TEST_ACCOUNT], authorized: true })
      : undefined;
  const app = mount(
    appConfig([
      stub ? stubConnector(stub) : mockConnector({ defaultConnected: true, reconnect: true }),
    ]),
    stub,
  );
  await waitUntil(() => {
    expect(app.probe().wallet.status).toBe("connected");
    expect(sameAddress(app.probe().wallet.address, TEST_ACCOUNT)).toBe(true);
  }, READY_TIMEOUT_MS);
  return app;
}

// 저장된 연결이 없고 복원이 끝나 미연결인 앱
async function renderDisconnectedApp(): Promise<App> {
  const app = mount(appConfig());
  await waitUntil(() => expect(primaryState()).toBe("disconnected"), READY_TIMEOUT_MS);
  return app;
}

// 지갑이 계정 응답을 끝내지 않아 복원 중인 앱(zerox-quote-read와 같은 방식). 가짜 타이머를 켜고 시계는 필요한 만큼만 움직인다.
async function renderRestoringApp() {
  vi.useFakeTimers();
  const stub = createStubEip1193({
    chainId: mainnet.id,
    accounts: [TEST_ACCOUNT],
    authorized: true,
  });
  let resolveAccounts!: (accounts: readonly Address[]) => void;
  const accounts = new Promise<readonly Address[]>((resolve) => {
    resolveAccounts = resolve;
  });
  accounts.catch(() => {});
  stub.setHandler("eth_accounts", () => accounts);
  const app = mount(appConfig([stubConnector(stub)]), stub);
  await settlePendingWork();
  expect(primaryState()).toBe("restoring");
  return {
    app,
    async endConnected() {
      await act(async () => {
        resolveAccounts([TEST_ACCOUNT]);
      });
    },
  };
}

// 보내는 칸은 처음에 ETH다. 받는 칸 USDC를 고르고 받는 칸에 금액을 입력한다(exact-out).
async function enterExactOut(amount = AMOUNT_OUT_TEXT) {
  await chooseToken("out", USDC);
  await typeAmount("out", amount);
}

// 받는 금액 지정(쿼리에 buyAmount) 0x 요청
const exactOutZerox = (request: ZeroxRequest) => request.query.buyAmount !== undefined;
// 보내는 금액 지정(쿼리에 sellAmount) 0x 요청
const exactInZerox = (request: ZeroxRequest) => request.query.sellAmount !== undefined;

// 견적이 success이고 경로 행에 선택 경로가 표시되기를 기다린다.
async function waitForRoute(app: App, source?: "v3" | "0x", label?: string) {
  await waitUntil(() => {
    expect(app.probe().quote.status, label).toBe("success");
    if (source) expect(routeAttr("data-source"), label).toBe(source);
    else expect(routeAttr("data-source"), label).not.toBeNull();
  }, READY_TIMEOUT_MS);
  await settlePendingWork();
}

describe("받는 금액 지정 견적 표시 — V3와 0x 중 덜 보내는 경로의 보낼 양과 최대 지불량을 보여 준다", () => {
  /**
   * @spec AC-003
   * @ac AC-003
   * @given V3 quoteExactOutputSingle 스텁(티어별 amountIn), 0x 실패, 받는 칸 지정
   * @when 견적이 끝난다
   * @then 보내는 칸 amount-input의 data-amount-in-raw가 가장 작은 amountIn이고 값이 그 raw를 보내는 토큰 단위로 바꾼 값이다
   */
  it(
    "[AC-003] exact-out 견적 success면 보내는 칸에 선택 경로 예상 보낼 양과 data-amount-in-raw가 있다",
    async () => {
      // 티어별 amountIn이 다르고 3000 티어가 가장 적게 보낸다. 0x는 상류 오류(502)로 실패한다.
      const SMALLEST = 1_002_500_000_000_000_000n;
      rpc.setExactOutputQuoteRule(
        v3Rule({
          100: 1_004_000_000_000_000_000n,
          500: 1_003_000_000_000_000_000n,
          3000: SMALLEST,
          10000: 1_005_000_000_000_000_000n,
        }),
      );
      rpc.zerox.setDefault(zeroxReply.upstreamError());
      const app = await renderConnectedApp();
      await enterExactOut();
      await waitForRoute(app, "v3");

      expect(field("out").getAttribute("data-specified")).toBe("true");
      expect(field("in").getAttribute("data-specified")).toBe("false");
      expect(amountInRaw()).toBe(SMALLEST.toString());
      // 1,002,500,000,000,000,000 wei를 ETH(18 decimals) 표시 형식으로 바꾼 값
      expect(amountInput("in").value).toBe("1.0025");
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-003
   * @ac AC-003
   * @given V3 응답을 붙잡아 둔 상태, 이어서 no-route·error 표본, 그리고 exact-out 견적 success 상태(idle 표본용)
   * @when 받는 칸에 입력해 각 상태가 되게 하고, idle 표본은 받는 칸에 '0'을 입력하거나 값을 지운다
   * @then loading 동안 보내는 칸에 스켈레톤이 있고, no-route·error와 idle('0' 입력, 지움) 각각에서 보내는 칸 값이 ''이며 data-amount-in-raw가 없다
   */
  it(
    "[AC-003] 견적 loading이면 보내는 칸이 스켈레톤이고 idle·no-route·error면 빈 값이다",
    async () => {
      rpc.setExactOutputQuoteRule(BASE_RULE);
      const app = await renderConnectedApp();

      // loading: V3 응답을 붙잡아 둔 채 받는 칸에 입력한다.
      const gate = rpc.holdExactOutputQuote();
      await enterExactOut();
      await waitUntil(() => expect(gate.heldCount).toBeGreaterThanOrEqual(1), READY_TIMEOUT_MS);
      await settlePendingWork();
      expect(app.probe().quote.status, "loading").toBe("loading");
      expect(skeletonCount(field("in")), "loading").toBeGreaterThan(0);
      expect(amountInRaw(), "loading").toBeNull();
      gate.release();
      await waitForRoute(app, "v3");
      expect(amountInRaw()).toBe(baseAmountIn(AMOUNT_OUT_RAW).toString());

      function expectEmpty(label: string) {
        expect(amountInput("in").value, label).toBe("");
        expect(amountInput("in").hasAttribute("data-amount-in-raw"), label).toBe(false);
      }

      // idle: 받는 칸에 '0'을 입력하고, 이어서 값을 지운다.
      for (const [label, value] of [
        ["idle '0'", "0"],
        ["idle 지움", ""],
      ] as const) {
        await typeAmount("out", value);
        await waitUntil(() => expect(app.probe().quote.status, label).toBe("idle"));
        await settlePendingWork();
        expect(app.probe().quote.status, label).toBe("idle");
        expectEmpty(label);
      }

      // no-route: V3 모든 티어 revert, 0x 유동성 없음
      rpc.setExactOutputQuoteRule(defaultExactOutputQuoteRule);
      rpc.zerox.setDefault(zeroxReply.noLiquidity());
      await typeAmount("out", "2600");
      await waitUntil(
        () => expect(app.probe().quote.status, "no-route").toBe("no-route"),
        READY_TIMEOUT_MS,
      );
      await settlePendingWork();
      expectEmpty("no-route");

      // error: V3 요청 실패, 0x 키 없음(503)
      rpc.failExactOutputQuoteWhen(matchExactOutputQuote.input());
      rpc.zerox.setDefault(zeroxReply.noKey());
      await typeAmount("out", "2700");
      await waitUntil(
        () => expect(app.probe().quote.status, "error").toBe("error"),
        READY_TIMEOUT_MS,
      );
      await settlePendingWork();
      expectEmpty("error");
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );

  /**
   * @spec AC-008 AC-003 EC-01
   * @ac AC-008 AC-003
   * @given V3 4개 티어 revert, 0x liquidityAvailable false
   * @when 받는 칸에 입력한다
   * @then V3 eth_call 요청 data를 decode하면 quoteExactOutputSingle 4건이고 fee가 100·500·3000·10000 각 1건, tokenIn·tokenOut이 보내는·받는 토큰, amount가 지정 받는 금액 raw이며, 견적 상태가 no-route이고 보내는 칸 값이 ''다
   */
  it(
    "[AC-008][AC-003] V3 모든 티어와 0x가 채우지 못하면 no-route이고 보내는 칸이 비어 있다",
    async () => {
      rpc.setExactOutputQuoteRule(defaultExactOutputQuoteRule);
      rpc.zerox.setDefault(zeroxReply.noLiquidity());
      const app = await renderConnectedApp();
      await chooseToken("in", WETH);
      await enterExactOut();
      await waitUntil(() => {
        expect(app.probe().quote.status).toBe("no-route");
        expect(rpc.zerox.requests(exactOutZerox).some((r) => r.status === "ok")).toBe(true);
      }, READY_TIMEOUT_MS);
      await settlePendingWork();

      // 스텁이 디코드한 V3 eth_call(aggregate3) 하위 호출
      const requests = rpc.requests(matchExactOutputQuote.input());
      expect(requests.length).toBeGreaterThan(0);
      for (const request of requests) {
        const quotes = request.exactOutputQuote!.quotes;
        expect(quotes).toHaveLength(4);
        expect(quotes.map((call) => call.fee).sort((a, b) => a - b)).toEqual([
          100, 500, 3000, 10000,
        ]);
        for (const call of quotes) {
          expect(sameAddress(call.tokenIn, WETH)).toBe(true);
          expect(sameAddress(call.tokenOut, USDC)).toBe(true);
          expect(call.amount).toBe(AMOUNT_OUT_RAW);
        }
      }
      expect(app.probe().quote.status).toBe("no-route");
      expect(amountInput("in").value).toBe("");
      expect(amountInRaw()).toBeNull();
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-009
   * @ac AC-009
   * @given 0x fetch 스텁
   * @when 미연결과 연결 상태에서 각각 받는 칸에 입력한다
   * @then 요청 경로가 각각 /price·/quote이고 쿼리에 buyAmount가 지정 금액 raw, sellAmount 없음, 연결 요청에만 taker가 있다
   */
  it(
    "[AC-009] 0x 요청은 buyAmount로 나가고 연결이면 /quote, 미연결이면 /price다",
    async () => {
      const samples = [
        { label: "미연결", connected: false, endpoint: "price" },
        { label: "연결", connected: true, endpoint: "quote" },
      ] as const;
      for (const [index, sample] of samples.entries()) {
        const { label } = sample;
        if (index > 0) resetSample();
        // 0x는 기본 응답(503)이어도 요청은 기록된다. 판정 대상은 요청 경로와 쿼리다.
        if (sample.connected) await renderConnectedApp();
        else await renderDisconnectedApp();

        await enterExactOut();
        await waitUntil(
          () => expect(rpc.zerox.requests(exactOutZerox).length, label).toBeGreaterThan(0),
          READY_TIMEOUT_MS,
        );
        await settlePendingWork();

        const requests = rpc.zerox.requests();
        expect(requests.length, label).toBeGreaterThan(0);
        for (const request of requests) {
          expect(request.endpoint, label).toBe(sample.endpoint);
          expect(request.path, label).toBe(`/api/0x/${mainnet.id}/${sample.endpoint}`);
          expect(request.query.buyAmount, label).toBe(AMOUNT_OUT_RAW.toString());
          expect(request.query.sellAmount, label).toBeUndefined();
          if (sample.connected) {
            expect(sameAddress(request.query.taker, TEST_ACCOUNT), label).toBe(true);
          } else {
            expect(request.query.taker, label).toBeUndefined();
          }
        }
      }
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );

  /**
   * @spec AC-010
   * @ac AC-010
   * @given V3 amountIn 100, 0x sellAmount 99
   * @when 견적이 끝난다
   * @then quote-route의 선택 경로가 0x이고 보내는 칸 data-amount-in-raw가 99다
   */
  it(
    "[AC-010] 0x가 덜 보내면 0x가 선택 경로다",
    async () => {
      // 보내는 ETH라 승인 경로 우대가 없다.
      rpc.setExactOutputQuoteRule(v3Rule({ 500: 100n }));
      rpc.zerox.respondWhen(exactOutZerox, zeroxReply.liquidity({ sellAmount: 99n }));
      const app = await renderConnectedApp();
      await enterExactOut();
      await waitForRoute(app, "0x");

      expect(routeAttr("data-source")).toBe("0x");
      expect(amountInRaw()).toBe("99");
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-011
   * @ac AC-011
   * @given 연결 상태, V3 대상만 allowance가 최대 지불량 이상, 0x가 5bps 덜 보냄
   * @when 견적이 끝난다
   * @then 선택 경로가 V3다
   */
  it(
    "[AC-011] allowance가 충분한 경로가 10bps 이하로 더 보내면 그 경로를 고른다",
    async () => {
      // 보내는 WETH. V3 1 WETH, 0x는 그보다 5bps 덜 보낸다. V3 라우터만 allowance가 충분하다(0x 대상은 0).
      const V3_IN = ONE_ETH;
      const ZEROX_IN = V3_IN - (V3_IN * 5n) / BPS;
      rpc.setExactOutputQuoteRule(v3Rule({ 500: V3_IN }));
      rpc.setAllowances(allowanceWhen({ spender: ROUTER }, MAX_UINT256));
      rpc.zerox.respondWhen(exactOutZerox, zeroxReply.liquidity({ sellAmount: ZEROX_IN }));
      const app = await renderConnectedApp();
      await chooseToken("in", WETH);
      await enterExactOut();
      await waitUntil(() => {
        expect(app.probe().quote.status).toBe("success");
        expect(routeAttr("data-zerox")).toBe("ok");
        expect(routeAttr("data-source")).toBe("v3");
      }, READY_TIMEOUT_MS);
      await settlePendingWork();

      // 전제: V3 최대 지불량(50bps) 이하의 allowance는 V3 대상에만 있다.
      expect(expectedMaximum(V3_IN, 50n)).toBeLessThanOrEqual(MAX_UINT256);
      expect(routeAttr("data-source")).toBe("v3");
      expect(amountInRaw()).toBe(V3_IN.toString());
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-012
   * @ac AC-012
   * @given exact-out 견적 success, 가짜 타이머
   * @when 15초를 보내고, 탭을 숨긴 채 15초를 보내고, 포커스를 되돌리고, 지갑 복원 중 입력한다
   * @then 각 시점의 V3·0x 요청 횟수가 같은 시나리오의 exact-in 결과와 같다
   */
  it(
    "[AC-012] 주기 갱신·숨김 탭·포커스 복귀·복원 대기 규칙이 exact-in과 같다",
    async () => {
      type Counts = { v3: number; zerox: number };
      type TradeType = "exact-in" | "exact-out";

      const v3Matcher = (tradeType: TradeType): RequestMatcher =>
        tradeType === "exact-out" ? matchExactOutputQuote.input() : matchQuote.input();
      const zeroxMatcher = (tradeType: TradeType) =>
        tradeType === "exact-out" ? exactOutZerox : exactInZerox;
      const counts = (tradeType: TradeType): Counts => ({
        v3: rpc.requests(v3Matcher(tradeType)).length,
        zerox: rpc.zerox.requests(zeroxMatcher(tradeType)).length,
      });
      // 견적 요청이 모두 응답을 받을 때까지 기다린다.
      async function settleRequests(tradeType: TradeType) {
        await settlePendingWork();
        await waitUntil(() => {
          expect(rpc.requests(v3Matcher(tradeType)).every((r) => r.status !== "pending")).toBe(
            true,
          );
          expect(
            rpc.zerox.requests(zeroxMatcher(tradeType)).every((r) => r.status !== "pending"),
          ).toBe(true);
        }, READY_TIMEOUT_MS);
        await settlePendingWork();
      }
      // 두 방향 모두 V3가 선택되는 0x 응답
      function arrangeStubs() {
        rpc.setExactOutputQuoteRule(BASE_RULE);
        rpc.zerox.setDefault(
          zeroxReply.liquidity((request) =>
            request.query.buyAmount !== undefined
              ? { sellAmount: baseAmountIn(BigInt(request.query.buyAmount)) + ZEROX_EXTRA }
              : { buyAmount: 1n },
          ),
        );
      }
      async function enter(tradeType: TradeType) {
        await chooseToken("out", USDC);
        if (tradeType === "exact-out") await typeAmount("out", AMOUNT_OUT_TEXT);
        else await typeAmount("in", "1");
      }

      async function scenario(tradeType: TradeType) {
        // ── 주기 갱신·숨김 탭·포커스 복귀(주기 타이머와 시계만 가짜) ──
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
        arrangeStubs();
        const app = await renderConnectedApp();
        await enter(tradeType);
        await waitUntil(() => {
          expect(app.probe().quote.status, tradeType).toBe("success");
          expect(routeAttr("data-zerox"), tradeType).toBe("ok");
        }, READY_TIMEOUT_MS);
        await settleRequests(tradeType);
        const initial = counts(tradeType);
        const firstV3 = rpc.requests(v3Matcher(tradeType))[0];
        const firstZerox = rpc.zerox.requests(zeroxMatcher(tradeType))[0];
        if (!firstV3 || !firstZerox) throw new Error(`${tradeType} 첫 견적 요청이 없다`);
        const start = Math.max(firstV3.at, firstZerox.at);

        await advanceFakeTimeTo(start + REFETCH_MS);
        await waitUntil(
          () => expect(counts(tradeType).v3, tradeType).toBeGreaterThan(initial.v3),
          READY_TIMEOUT_MS,
        );
        await settleRequests(tradeType);
        const periodic = counts(tradeType);

        // 탭을 숨긴 채 15초 주기를 두 번 보낸다.
        const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
        act(() => {
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await settlePendingWork();
        await advanceFakeTimeTo(start + 3 * REFETCH_MS);
        await settleRequests(tradeType);
        const whileHidden = counts(tradeType);

        // 탭을 되돌리고 창 포커스를 되돌린다.
        visibility.mockReturnValue("visible");
        hidden.mockReturnValue(false);
        focusWindow();
        await waitUntil(
          () => expect(counts(tradeType).v3, tradeType).toBeGreaterThan(whileHidden.v3),
          READY_TIMEOUT_MS,
        );
        await settleRequests(tradeType);
        const focused = counts(tradeType);

        // ── 지갑 복원 중 입력 ──
        resetSample();
        arrangeStubs();
        const restore = await renderRestoringApp();
        await enter(tradeType);
        await waitUntilAdvancingFakeClock(
          () =>
            expect(
              rpc.requests(v3Matcher(tradeType)).some((r) => r.status === "ok"),
              tradeType,
            ).toBe(true),
          10,
        );
        await advanceFakeClockInSteps(DEBOUNCE_MS, 10);
        expect(primaryState(), tradeType).toBe("restoring");
        const restoring = counts(tradeType);

        await restore.endConnected();
        await waitUntilAdvancingFakeClock(
          () => expect(counts(tradeType).zerox, tradeType).toBeGreaterThan(0),
          10,
        );
        await waitUntilAdvancingFakeClock(() => {
          expect(restore.app.probe().wallet.status, tradeType).toBe("connected");
          expect(
            rpc.zerox.requests(zeroxMatcher(tradeType)).every((r) => r.status !== "pending"),
          ).toBe(true);
        }, 10);
        await advanceFakeClockInSteps(DEBOUNCE_MS, 10);
        const restored = counts(tradeType);
        const restoredEndpoints = rpc.zerox
          .requests(zeroxMatcher(tradeType))
          .map((request) => request.endpoint);

        return {
          initial,
          periodic: { v3: periodic.v3 - initial.v3, zerox: periodic.zerox - initial.zerox },
          whileHidden: {
            v3: whileHidden.v3 - periodic.v3,
            zerox: whileHidden.zerox - periodic.zerox,
          },
          focused: { v3: focused.v3 - whileHidden.v3, zerox: focused.zerox - whileHidden.zerox },
          restoring,
          restored,
          restoredEndpoints,
        };
      }

      const exactIn = await scenario("exact-in");
      resetSample();
      const exactOut = await scenario("exact-out");

      expect(exactOut).toEqual(exactIn);
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );

  /**
   * @spec AC-012
   * @ac AC-012
   * @given V3 성공+0x error, V3 revert+0x 성공
   * @when 받는 칸에 입력한다
   * @then 각 견적 상태와 선택 경로가 F13 EC-8~12와 같다
   */
  it(
    "[AC-012] 한쪽 실패 조합은 exact-in과 같은 견적 상태가 된다",
    async () => {
      type TradeType = "exact-in" | "exact-out";
      const samples = [
        { label: "V3 성공 + 0x error", v3: "success", zerox: "error", source: "v3" },
        { label: "V3 revert + 0x 성공", v3: "revert", zerox: "success", source: "0x" },
      ] as const;
      // 0x 성공 응답. 두 방향 모두 한쪽만 성공한 조합이라 값은 선택에 영향이 없다.
      const zeroxSuccess = zeroxReply.liquidity((request) =>
        request.query.buyAmount !== undefined ? { sellAmount: ONE_ETH } : { buyAmount: 1_000_000n },
      );

      async function observe(
        tradeType: TradeType,
        sample: (typeof samples)[number],
      ): Promise<{ status: string; source: string | null }> {
        const label = `${sample.label} (${tradeType})`;
        if (sample.v3 === "success") {
          rpc.setQuoteRule(defaultQuoteRule);
          rpc.setExactOutputQuoteRule(BASE_RULE);
        } else {
          rpc.setQuoteRule({ quote: stubRevertQuote, slot0: defaultQuoteRule.slot0 });
          rpc.setExactOutputQuoteRule(defaultExactOutputQuoteRule);
        }
        rpc.zerox.setDefault(sample.zerox === "error" ? zeroxReply.upstreamError() : zeroxSuccess);
        const app = await renderConnectedApp();
        await chooseToken("out", USDC);
        if (tradeType === "exact-out") await typeAmount("out", AMOUNT_OUT_TEXT);
        else await typeAmount("in", "1");
        await waitUntil(() => {
          expect(app.probe().quote.status, label).not.toBe("loading");
          expect(
            rpc.zerox
              .requests(tradeType === "exact-out" ? exactOutZerox : exactInZerox)
              .some((request) => request.status !== "pending"),
            label,
          ).toBe(true);
        }, READY_TIMEOUT_MS);
        await waitUntil(
          () => expect(app.probe().quote.status, label).not.toBe("loading"),
          READY_TIMEOUT_MS,
        );
        await settlePendingWork();
        return { status: app.probe().quote.status, source: routeAttr("data-source") };
      }

      let first = true;
      for (const sample of samples) {
        const results: Record<TradeType, { status: string; source: string | null }> = {
          "exact-in": { status: "", source: null },
          "exact-out": { status: "", source: null },
        };
        for (const tradeType of ["exact-in", "exact-out"] as const) {
          if (!first) resetSample();
          first = false;
          results[tradeType] = await observe(tradeType, sample);
        }
        // F13 EC-8~12: 한쪽만 성공하면 그 경로로 success다.
        expect(results["exact-in"], sample.label).toEqual({
          status: "success",
          source: sample.source,
        });
        expect(results["exact-out"], sample.label).toEqual(results["exact-in"]);
      }
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );

  /**
   * @spec AC-002 AC-003 EC-02
   * @ac AC-002 AC-003
   * @given 연결 상태 exact-out 견적 success 뒤 다음 V3·0x 응답을 붙잡아 둠
   * @when ① 받는 칸 금액을 바꾼다 ② 연결 계정을 바꾼다 ③ 보내는 칸에 입력해 방향을 바꾼다 ④ 지정하지 않은 보내는 칸의 토큰을 바꾼다, 각 변경 뒤 붙잡아 둔 이전 응답을 푼다
   * @then 각 변경 직후(응답 전) 견적 상태가 loading이고 보내는 칸(①②④) 또는 받는 칸(③)에 스켈레톤이 있으며, 이전 응답을 푼 뒤에도 그 amountIn·sellAmount가 data-amount-in-raw로 나타나지 않고, ③ 뒤 보내는 칸 data-amount-in-raw가 없다
   */
  it(
    "[AC-002][AC-003] 입력이 바뀌면 이전 입력의 응답을 반영하지 않고 방향이 바뀌면 이전 견적 값이 남지 않는다",
    async () => {
      const samples = ["① 받는 칸 금액", "② 연결 계정", "③ 방향", "④ 보내는 칸 토큰"] as const;
      // 붙잡아 둔 이전 입력의 응답 값. 반영되면 선택 경로가 될 만큼 적게 보낸다.
      const LATE_V3_IN = 555n;
      const LATE_SELL = 777n;
      const lateValues = [LATE_V3_IN.toString(), LATE_SELL.toString()];
      const NEW_AMOUNT_OUT_TEXT = "2600";
      const NEW_AMOUNT_OUT_RAW = 2_600_000_000n;

      for (const [index, label] of samples.entries()) {
        if (index > 0) resetSample();
        rpc.setExactOutputQuoteRule(BASE_RULE);
        rpc.zerox.respondWhen(exactOutZerox, zeroxMoreThanBase());
        const app = await renderConnectedApp("stub");
        await enterExactOut();
        await waitUntil(() => {
          expect(app.probe().quote.status, label).toBe("success");
          expect(routeAttr("data-source"), label).toBe("v3");
          expect(routeAttr("data-zerox"), label).toBe("ok");
        }, READY_TIMEOUT_MS);
        await settlePendingWork();
        const baseKey = commitLog.at(-1)!.inputKey;

        // 이전 입력(ETH → USDC 2,500, 연결 계정 TEST_ACCOUNT)으로 다시 보낸 요청의 응답을 붙잡아 둔다.
        const zeroxSince = rpc.zerox.requests().length;
        const lateZerox = matchZerox.and(
          matchZerox.since(zeroxSince),
          matchZerox.query({
            sellToken: ETH,
            buyAmount: AMOUNT_OUT_RAW.toString(),
            taker: TEST_ACCOUNT,
          }),
        );
        rpc.zerox.respondWhen(lateZerox, zeroxReply.liquidity({ sellAmount: LATE_SELL }));
        // 연결 계정은 V3 입력이 아니라(V3는 같은 입력을 다시 읽는다) 이전 입력의 V3 응답이 따로 없다.
        if (label !== "② 연결 계정") {
          rpc.setExactOutputQuoteRule({
            quote: (query) =>
              sameAddress(query.tokenIn, WETH) && query.amount === AMOUNT_OUT_RAW
                ? query.fee === 500
                  ? { status: "ok", amountIn: LATE_V3_IN, sqrtPriceX96After: STUB_Q96 * 2n }
                  : { status: "revert" }
                : BASE_RULE.quote(query),
            slot0: BASE_RULE.slot0,
          });
        }
        const v3Since = rpc.requests().length;
        const lateV3 = match.since(
          v3Since,
          matchExactOutputQuote.input({ tokenIn: WETH, amount: AMOUNT_OUT_RAW }),
        );
        const v3Gate = rpc.holdExactOutputQuote();
        const zeroxGate = rpc.zerox.hold();
        focusWindow();
        await waitUntil(() => {
          expect(rpc.requests(lateV3).length, label).toBeGreaterThan(0);
          expect(rpc.zerox.requests(lateZerox).length, label).toBeGreaterThan(0);
        }, READY_TIMEOUT_MS);
        await settlePendingWork();
        const commitStart = commitLog.length;

        // 입력을 바꾼다.
        if (label === "① 받는 칸 금액") {
          fireEvent.change(amountInput("out"), { target: { value: NEW_AMOUNT_OUT_TEXT } });
        } else if (label === "② 연결 계정") {
          act(() => app.stub!.changeAccounts([SECOND_ACCOUNT]));
          await waitUntil(() =>
            expect(sameAddress(app.probe().wallet.address, SECOND_ACCOUNT), label).toBe(true),
          );
        } else if (label === "③ 방향") {
          fireEvent.change(amountInput("in"), { target: { value: "1" } });
        } else {
          await chooseToken("in", DAI);
        }

        // 변경 직후(응답 전)
        const firstChanged = commitLog
          .slice(commitStart)
          .find((commit) => commit.inputKey !== baseKey);
        expect(firstChanged, label).toBeDefined();
        expect(firstChanged!.status, label).toBe("loading");
        expect(app.probe().quote.status, label).toBe("loading");
        const skeletonSide: Side = label === "③ 방향" ? "out" : "in";
        expect(skeletonCount(field(skeletonSide)), label).toBeGreaterThan(0);
        if (label === "③ 방향") expect(amountInRaw(), label).toBeNull();

        // 붙잡아 둔 이전 응답(과 새 입력의 응답)을 푼다.
        v3Gate.release();
        zeroxGate.release();
        await waitUntil(() => {
          expect(
            rpc.requests(lateV3).every((r) => r.status !== "pending"),
            label,
          ).toBe(true);
          expect(
            rpc.zerox.requests(lateZerox).every((r) => r.status !== "pending"),
            label,
          ).toBe(true);
        }, READY_TIMEOUT_MS);
        await waitUntil(() => {
          expect(app.probe().quote.status, label).toBe("success");
          if (label === "③ 방향") {
            expect(amountInput("out").getAttribute("data-amount-out-raw"), label).not.toBeNull();
          } else {
            const expectedIn = baseAmountIn(
              label === "① 받는 칸 금액" ? NEW_AMOUNT_OUT_RAW : AMOUNT_OUT_RAW,
            );
            expect(amountInRaw(), label).toBe(expectedIn.toString());
          }
        }, READY_TIMEOUT_MS);
        await settlePendingWork();

        // 이전 입력의 amountIn·sellAmount가 반영된 적이 없다.
        const afterChange = commitLog.slice(commitStart);
        expect(
          afterChange.filter(
            (commit) => commit.amountInRaw !== null && lateValues.includes(commit.amountInRaw),
          ),
          label,
        ).toHaveLength(0);
        expect(lateValues, label).not.toContain(amountInRaw());
        if (label === "③ 방향") {
          expect(field("in").getAttribute("data-specified"), label).toBe("true");
          expect(amountInput("in").hasAttribute("data-amount-in-raw"), label).toBe(false);
        }
      }
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );

  /**
   * @spec AC-013
   * @ac AC-013
   * @given exact-out V3 선택, 슬리피지 50bps, 보내는 토큰 USD 단가 스텁 / exact-in 견적 success
   * @when 견적이 끝난다
   * @then exact-out에서 quote-amount-in-maximum[data-amount-in-maximum-raw]가 ceil 값이고 quote-amount-in-maximum-usd[data-usd-micros]가 최대 지불량 × 보내는 토큰 단가이며 quote-amount-out-minimum이 없고, exact-in에서는 그 반대다
   */
  it(
    "[AC-013] exact-out이면 최대 지불량 행과 USD가 있고 최소 수령량 행이 없다",
    async () => {
      // exact-out: V3 선택(0x 기본 응답 503), 슬리피지 기본 50bps. 50bps 최대 지불량이 나누어떨어지지 않는 amountIn이다.
      const V3_IN = 1_003_000_000_000_000_001n;
      const maximum = expectedMaximum(V3_IN, 50n);
      // 전제(테스트 쪽 계산): 올림이 드러난다.
      expect((V3_IN * (BPS + 50n)) % BPS).not.toBe(0n);
      rpc.setExactOutputQuoteRule(v3Rule({ 500: V3_IN }));
      const app = await renderConnectedApp();
      await enterExactOut();
      await waitForRoute(app, "v3", "exact-out");
      await waitUntil(
        () => expect(screen.queryByTestId("quote-amount-in-maximum-usd")).not.toBeNull(),
        READY_TIMEOUT_MS,
      );

      expect(screen.getByTestId("quote-slippage").getAttribute("data-slippage-bps")).toBe("50");
      expect(maximumRows()).toHaveLength(1);
      expect(maximumRaw()).toBe(maximum.toString());
      expect(
        screen.getByTestId("quote-amount-in-maximum-usd").getAttribute("data-usd-micros"),
      ).toBe(stubUsdMicros(maximum, expectedPrice(WETH, 18)).toString());
      expect(screen.queryByTestId("quote-amount-out-minimum")).toBeNull();

      // exact-in 견적 success
      resetSample();
      const exactIn = await renderConnectedApp();
      await chooseToken("out", USDC);
      await typeAmount("in", "1");
      await waitForRoute(exactIn, "v3", "exact-in");

      expect(
        screen.getByTestId("quote-amount-out-minimum").getAttribute("data-amount-out-minimum-raw"),
      ).not.toBeNull();
      expect(maximumRows()).toHaveLength(0);
      expect(screen.queryByTestId("quote-amount-in-maximum-usd")).toBeNull();
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );

  /**
   * @spec AC-013 AC-019 EC-03
   * @ac AC-013 AC-019
   * @given 연결 상태, ERC-20 보내기, exact-out V3 선택 success, 슬리피지 50bps, allowance 충분, 보내는 토큰 잔액이 이전 최대 지불량(50bps ceil) 이상이고 새 최대 지불량(100bps ceil) 미만
   * @when 슬리피지를 50bps에서 100bps로 바꾼다
   * @then 변경 전 주 버튼 data-state가 swap이고, 변경 후 견적 상태가 success를 유지하며 data-amount-in-maximum-raw가 100bps ceil 값이고 주 버튼 data-state가 insufficient-balance다
   */
  it(
    "[AC-013][AC-019] V3 선택에서 슬리피지만 올리면 새 최대 지불량으로 잔액을 다시 판정한다",
    async () => {
      // 보내는 WETH, V3 선택(0x 기본 응답 503). amountIn은 50·100bps 최대 지불량이 모두 올림되는 값이다.
      const V3_IN = 1_000_000_000_000_000_001n;
      const maximum50 = expectedMaximum(V3_IN, 50n);
      const maximum100 = expectedMaximum(V3_IN, 100n);
      expect(maximum50).toBeLessThan(maximum100);
      rpc.setExactOutputQuoteRule(v3Rule({ 500: V3_IN }));
      // 잔액은 이전 최대 지불량(50bps) 이상, 새 최대 지불량(100bps) 미만. V3 라우터 allowance는 충분하다.
      rpc.setBalances(balancesWith({ [WETH]: maximum50 }));
      rpc.setAllowances(allowanceWhen({ spender: ROUTER }, MAX_UINT256));
      const app = await renderConnectedApp();
      await chooseToken("in", WETH);
      await enterExactOut();
      await waitForRoute(app, "v3");
      await waitUntil(() => expect(primaryState()).toBe("swap-ready"), READY_TIMEOUT_MS);
      await settlePendingWork();
      expect(maximumRaw()).toBe(maximum50.toString());
      expect(primaryState()).toBe("swap-ready");

      await openSlippagePopover();
      const commitStart = commitLog.length;
      fireEvent.click(slippageOption(100));
      // 변경 직후 견적 상태는 success를 유지한다(EC-03).
      expect(app.probe().quote.status).toBe("success");
      await waitUntil(() => {
        expect(maximumRaw()).toBe(maximum100.toString());
        expect(primaryState()).toBe("insufficient-balance");
      }, READY_TIMEOUT_MS);
      await settlePendingWork();

      expect(app.probe().quote.status).toBe("success");
      expect(routeAttr("data-source")).toBe("v3");
      expect(maximumRaw()).toBe(maximum100.toString());
      expect(primaryState()).toBe("insufficient-balance");
      // 변경 뒤 커밋에서 견적 상태가 success가 아닌 적이 없다.
      expect(
        commitLog.slice(commitStart).filter((commit) => commit.status !== "success"),
      ).toHaveLength(0);
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-013 AC-020 EC-03
   * @ac AC-013 AC-020
   * @given 연결 상태, ERC-20 보내기, exact-out V3 선택 success, 슬리피지 50bps, 잔액 충분, V3 라우터 allowance가 이전 최대 지불량(50bps ceil) 이상이고 새 최대 지불량(100bps ceil) 미만
   * @when 슬리피지를 50bps에서 100bps로 바꾼다
   * @then 변경 전 주 버튼 data-state가 swap이고, 변경 후 견적 상태가 success를 유지하며 data-amount-in-maximum-raw가 100bps ceil 값이고 주 버튼 data-state가 approve다
   */
  it(
    "[AC-013][AC-020] V3 선택에서 슬리피지만 올리면 새 최대 지불량으로 승인을 다시 판정한다",
    async () => {
      // 보내는 WETH, V3 선택(0x 기본 응답 503). amountIn은 50·100bps 최대 지불량이 모두 올림되는 값이다.
      const V3_IN = 1_000_000_000_000_000_001n;
      const maximum50 = expectedMaximum(V3_IN, 50n);
      const maximum100 = expectedMaximum(V3_IN, 100n);
      expect(maximum50).toBeLessThan(maximum100);
      rpc.setExactOutputQuoteRule(v3Rule({ 500: V3_IN }));
      // 잔액은 충분(기본 규칙), V3 라우터 allowance는 이전 최대 지불량(50bps) 이상, 새 최대 지불량(100bps) 미만이다.
      rpc.setAllowances(allowanceWhen({ spender: ROUTER }, maximum50));
      const app = await renderConnectedApp();
      await chooseToken("in", WETH);
      await enterExactOut();
      await waitForRoute(app, "v3");
      await waitUntil(() => expect(primaryState()).toBe("swap-ready"), READY_TIMEOUT_MS);
      await settlePendingWork();
      expect(maximumRaw()).toBe(maximum50.toString());
      expect(primaryState()).toBe("swap-ready");

      await openSlippagePopover();
      const commitStart = commitLog.length;
      fireEvent.click(slippageOption(100));
      // 변경 직후 견적 상태는 success를 유지한다(EC-03).
      expect(app.probe().quote.status).toBe("success");
      await waitUntil(() => {
        expect(maximumRaw()).toBe(maximum100.toString());
        expect(primaryState()).toBe("approve-required");
      }, READY_TIMEOUT_MS);
      await settlePendingWork();

      expect(app.probe().quote.status).toBe("success");
      expect(routeAttr("data-source")).toBe("v3");
      expect(maximumRaw()).toBe(maximum100.toString());
      expect(primaryState()).toBe("approve-required");
      // 변경 뒤 커밋에서 견적 상태가 success가 아닌 적이 없다.
      expect(
        commitLog.slice(commitStart).filter((commit) => commit.status !== "success"),
      ).toHaveLength(0);
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-013 EC-03
   * @ac AC-013
   * @given exact-out 0x 선택 success
   * @when 슬리피지를 바꾼다
   * @then 견적이 즉시 loading이고 이전 maxSellAmount의 quote-amount-in-maximum 행이 없다
   */
  it(
    "[AC-013] 0x 선택에서 슬리피지만 바뀌면 즉시 loading이고 이전 maxSellAmount를 쓰지 않는다",
    async () => {
      // 0x가 매우 적게 보내 선택 경로가 된다(보내는 ETH라 승인 경로 우대가 없다). maxSellAmount는 sellAmount와 다르다.
      const SELL = 1_000n;
      const MAX_SELL = 1_005n;
      rpc.zerox.respondWhen(
        exactOutZerox,
        zeroxReply.liquidity({ sellAmount: SELL, maxSellAmount: MAX_SELL }),
      );
      const app = await renderConnectedApp();
      await enterExactOut();
      await waitUntil(() => {
        expect(app.probe().quote.status).toBe("success");
        expect(routeAttr("data-source")).toBe("0x");
        expect(maximumRows()[0]?.getAttribute("data-amount-in-maximum-raw")).toBe(
          MAX_SELL.toString(),
        );
      }, READY_TIMEOUT_MS);
      await settlePendingWork();

      // 슬리피지 변경 뒤의 새 0x 응답은 붙잡아 둔다.
      const gate = rpc.zerox.hold();
      await openSlippagePopover();
      fireEvent.click(slippageOption(100));

      // 변경 직후(응답 전)
      expect(app.probe().quote.status).toBe("loading");
      expect(app.probe().trade.amountInMaximum).toBeNull();
      expect(
        maximumRows().filter(
          (row) => row.getAttribute("data-amount-in-maximum-raw") === MAX_SELL.toString(),
        ),
      ).toHaveLength(0);
      expect(maximumRows().every((row) => !row.hasAttribute("data-amount-in-maximum-raw"))).toBe(
        true,
      );

      await waitUntil(() => expect(slippageOption(100).getAttribute("aria-checked")).toBe("true"));
      await waitUntil(() => expect(gate.heldCount).toBeGreaterThanOrEqual(1), READY_TIMEOUT_MS);
      await settlePendingWork();
      expect(app.probe().quote.status).toBe("loading");
      expect(
        maximumRows().filter(
          (row) => row.getAttribute("data-amount-in-maximum-raw") === MAX_SELL.toString(),
        ),
      ).toHaveLength(0);
      // 새 0x 요청은 바뀐 슬리피지(100bps = 10,000ppm)로 나간다.
      expect(rpc.zerox.requests(matchZerox.query({ slippagePpm: "10000" })).length).toBeGreaterThan(
        0,
      );
      gate.release();
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-014
   * @ac AC-014
   * @given exact-out success
   * @when 견적 정보를 연다
   * @then quote-amount-out[data-amount-out-raw]가 지정 받는 금액 raw이고 quote-rate가 두 raw로 계산한 값이다
   */
  it(
    "[AC-014] 예상 수령량 행은 지정 받는 금액이고 환율은 지정 금액과 예상 보낼 양으로 계산한다",
    async () => {
      // 2,500 USDC를 받으려면 1.25 ETH를 보낸다. 환율 raw = 2,500,000,000 × 10^18 / 1.25 × 10^18 = 2,000,000,000(2,000 USDC)
      rpc.setExactOutputQuoteRule(v3Rule({ 500: 1_250_000_000_000_000_000n }));
      const app = await renderConnectedApp();
      await enterExactOut();
      await waitForRoute(app, "v3");

      expect(screen.getByTestId("quote-amount-out").getAttribute("data-amount-out-raw")).toBe(
        AMOUNT_OUT_RAW.toString(),
      );
      expect(screen.getByTestId("quote-rate").textContent).toBe("1 ETH = 2,000 USDC");
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-015
   * @ac AC-015
   * @given exact-out, V3 100 선택, 0x 101
   * @when 견적이 끝나고 경로 패널이 ready가 된다
   * @then quote-route[data-advantage-raw]가 1이고 route-panel[data-trade-type]이 exact-out이며 route-panel-amount[data-amount-raw]가 101이다
   */
  it(
    "[AC-015] advantage와 경로 패널은 보내는 양 기준이다",
    async () => {
      // 보내는 ETH라 승인 경로 우대가 없다. V3 100, 0x 101 → V3 선택
      rpc.setExactOutputQuoteRule(v3Rule({ 500: 100n }));
      rpc.zerox.respondWhen(exactOutZerox, zeroxReply.liquidity({ sellAmount: 101n }));
      const app = await renderConnectedApp();
      await enterExactOut();
      await waitForRoute(app, "v3");
      await waitUntil(
        () => expect(routePanel().getAttribute("data-state")).toBe("ready"),
        READY_TIMEOUT_MS,
      );
      await settlePendingWork();

      expect(routeAttr("data-advantage-raw")).toBe("1");
      expect(routePanel().getAttribute("data-trade-type")).toBe("exact-out");
      const alternative = within(routePanel())
        .getAllByTestId("route-panel-route")
        .filter((area) => area.getAttribute("data-role") === "alternative");
      expect(alternative).toHaveLength(1);
      const amounts = within(alternative[0]!).getAllByTestId("route-panel-amount");
      expect(amounts).toHaveLength(1);
      expect(amounts[0]!.getAttribute("data-amount-raw")).toBe("101");
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-016
   * @ac AC-016
   * @given 연결 상태 exact-out V3 선택, 잔액·allowance 충분, 예상 보낼 양(amountIn)을 보내는 금액으로 본 가격 영향이 차단 기준 15%를 넘는 slot0·amountIn 표본
   * @when 견적이 끝난다
   * @then quote-price-impact[data-severity]가 error(차단 등급)이고 주 버튼 data-state가 price-impact-too-high다
   */
  it(
    "[AC-016] 예상 보낼 양 기준 가격 영향이 차단 등급이면 price-impact-too-high로 막는다",
    async () => {
      // 보내는 WETH(잔액 기본 규칙으로 충분, V3 라우터 allowance 충분), V3 선택(0x 기본 응답 503).
      // slot0 현물가로 1.25 WETH는 3,125 USDC인데 2,500 USDC만 받는다.
      const V3_IN = 1_250_000_000_000_000_000n;
      // 전제(테스트 쪽 계산): (현물 수령량 − 지정 금액) / 현물 수령량 × 10000 − fee/100 이 1500bps를 넘는다.
      const spotOut = V3_IN / WEI_PER_USDC_RAW;
      expect(((spotOut - AMOUNT_OUT_RAW) * BPS) / spotOut - 5n).toBeGreaterThan(1500n);
      rpc.setExactOutputQuoteRule(v3Rule({ 500: V3_IN }));
      rpc.setAllowances(allowanceWhen({ spender: ROUTER }, MAX_UINT256));
      const app = await renderConnectedApp();
      await chooseToken("in", WETH);
      await enterExactOut();
      await waitForRoute(app, "v3");
      await waitUntil(() => expect(primaryState()).toBe("price-impact-too-high"), READY_TIMEOUT_MS);
      await settlePendingWork();

      expect(severity()).toBe("error");
      expect(primaryState()).toBe("price-impact-too-high");
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-016
   * @ac AC-016
   * @given exact-out 0x 선택(V3보다 덜 보냄), 두 토큰 USD 단가 스텁, 0x sellAmount 고정, maxSellAmount는 sellAmount와 다른 값
   * @when 견적이 끝난다
   * @then quote-price-impact의 값과 data-severity가 sellAmount를 보내는 금액으로 넣어 계산한 F13 DoD-16 값과 같다
   */
  it(
    "[AC-016] 0x가 선택되면 가격 영향은 0x sellAmount로 계산한 USD 기준이다",
    async () => {
      // 보내는 ETH(단가는 WETH), 받는 USDC. 0x sellAmount 1 ETH, maxSellAmount 2 ETH. V3는 3 ETH를 보내 0x가 선택된다.
      const SELL = ONE_ETH;
      const MAX_SELL = 2n * ONE_ETH;
      const priceIn = expectedPrice(WETH, 18);
      const priceOut = expectedPrice(USDC, 6);
      const usdIn = stubUsdMicros(SELL, priceIn);
      // 지정 받는 금액: sellAmount 기준 가격 영향이 약 1000bps가 되는 USDC raw
      const buyAmount = (usdIn * 9_000n * priceOut.denominator) / (BPS * priceOut.numerator);
      const usdOut = stubUsdMicros(buyAmount, priceOut);
      // F13 DoD-16(테스트 쪽 계산): (보내는 USD − 받는 USD) / 보내는 USD × 10000, 표시값은 bps 버림
      const displayBps = ((usdIn - usdOut) * BPS) / usdIn;
      const severityOf = (bps: bigint) =>
        bps > 1500n ? "error" : bps > 300n ? "warning" : "normal";
      const expectedSeverity = severityOf(displayBps);
      const expectedLabel = `${displayBps / 100n}.${(displayBps % 100n).toString().padStart(2, "0")}%`;
      // 전제: maxSellAmount로 계산하면 등급이 달라진다.
      const usdMax = stubUsdMicros(MAX_SELL, priceIn);
      expect(severityOf(((usdMax - usdOut) * BPS) / usdMax)).not.toBe(expectedSeverity);
      expect(expectedSeverity).toBe("warning");

      rpc.setExactOutputQuoteRule(v3Rule({ 500: 3n * ONE_ETH }));
      rpc.zerox.respondWhen(
        exactOutZerox,
        zeroxReply.liquidity({ sellAmount: SELL, maxSellAmount: MAX_SELL }),
      );
      const app = await renderConnectedApp();
      await enterExactOut(formatUnits(buyAmount, 6));
      await waitForRoute(app, "0x");
      await waitUntil(() => expect(severity()).toBe(expectedSeverity), READY_TIMEOUT_MS);
      await settlePendingWork();

      expect(routeAttr("data-source")).toBe("0x");
      expect(maximumRaw()).toBe(MAX_SELL.toString());
      expect(severity()).toBe(expectedSeverity);
      expect(screen.getByTestId("quote-price-impact").textContent).toContain(expectedLabel);
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-016 AC-003
   * @ac AC-016 AC-003
   * @given exact-out V3 quoteExactOutputSingle 성공, 선택 티어 풀 slot0 eth_call 실패, 0x 실패(F3 EC-16 근거)
   * @when 받는 칸에 입력한다
   * @then 견적 상태가 error이고 보내는 칸 값이 ''이며 data-amount-in-raw가 없다
   */
  it(
    "[AC-016][AC-003] 선택 티어 slot0 읽기에 실패하면 견적이 error이고 보내는 칸이 비어 있다",
    async () => {
      // 500 티어만 성공하고 그 풀의 slot0 하위 호출이 실패한다. 0x는 상류 오류(502)다.
      rpc.setExactOutputQuoteRule(
        v3Rule({ 500: baseAmountIn(AMOUNT_OUT_RAW) }, (query) =>
          query.fee === 500 ? { status: "revert" } : spotSlot0(),
        ),
      );
      rpc.zerox.setDefault(zeroxReply.upstreamError());
      const app = await renderConnectedApp();
      await enterExactOut();
      await waitUntil(() => expect(app.probe().quote.status).toBe("error"), READY_TIMEOUT_MS);
      await settlePendingWork();

      expect(app.probe().quote.status).toBe("error");
      expect(amountInput("in").value).toBe("");
      expect(amountInRaw()).toBeNull();
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-017
   * @ac AC-017
   * @given exact-out success, 두 토큰 USD 단가 스텁
   * @when 견적이 끝난다
   * @then 보내는 칸 USD raw가 예상 보낼 양 × 보내는 단가, 받는 칸 USD raw가 지정 금액 × 받는 단가다
   */
  it(
    "[AC-017] 보내는 칸 USD는 예상 보낼 양, 받는 칸 USD는 지정 받는 금액 기준이다",
    async () => {
      // V3 선택(0x 기본 응답 503), 두 토큰 단가는 기본 단가 규칙
      const V3_IN = baseAmountIn(AMOUNT_OUT_RAW);
      rpc.setExactOutputQuoteRule(BASE_RULE);
      const app = await renderConnectedApp();
      await enterExactOut();
      await waitForRoute(app, "v3");
      await waitUntil(() => {
        expect(usdMicros("in")).not.toBeNull();
        expect(usdMicros("out")).not.toBeNull();
      }, READY_TIMEOUT_MS);
      await settlePendingWork();

      expect(amountInRaw()).toBe(V3_IN.toString());
      expect(usdMicros("in")).toBe(stubUsdMicros(V3_IN, expectedPrice(WETH, 18)).toString());
      expect(usdMicros("out")).toBe(
        stubUsdMicros(AMOUNT_OUT_RAW, expectedPrice(USDC, 6)).toString(),
      );
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-009 AC-010 EC-05
   * @ac AC-009 AC-010
   * @given 0x 200 응답의 maxSellAmount < sellAmount, V3 성공
   * @when 견적이 끝난다
   * @then 선택 경로가 V3이고 quote-route에 data-advantage-raw가 없다
   */
  it(
    "[AC-009][AC-010] 0x 응답 검증에 실패하면 V3 결과로 선택한다",
    async () => {
      // 0x 200 응답은 V3보다 덜 보내지만 maxSellAmount < sellAmount라 검증에 실패한다.
      const V3_IN = baseAmountIn(AMOUNT_OUT_RAW);
      const SELL = V3_IN - 1_000n;
      rpc.setExactOutputQuoteRule(v3Rule({ 500: V3_IN }));
      rpc.zerox.respondWhen(
        exactOutZerox,
        zeroxReply.liquidity({ sellAmount: SELL, maxSellAmount: SELL - 1n }),
      );
      const app = await renderConnectedApp();
      await enterExactOut();
      await waitUntil(() => {
        expect(app.probe().quote.status).toBe("success");
        expect(rpc.zerox.requests(exactOutZerox).some((r) => r.responseStatus === 200)).toBe(true);
      }, READY_TIMEOUT_MS);
      await settlePendingWork();

      expect(routeAttr("data-source")).toBe("v3");
      expect(hasRouteAttr("data-advantage-raw")).toBe(false);
      expect(amountInRaw()).toBe(V3_IN.toString());
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-028
   * @ac AC-028
   * @given 보내는 칸에 입력한 exact-in 견적 success
   * @when 견적과 경로 패널이 끝난다
   * @then quoteExactInputSingle·sellAmount 요청이 나가고 quote-amount-out-minimum이 있으며 quote-amount-in-maximum이 없고 route-panel[data-trade-type]이 exact-in이다
   */
  it(
    "[AC-028] exact-in 견적 표시는 이 기능 전과 같고 trade-type은 exact-in이다",
    async () => {
      // V3는 기본 견적 규칙, 0x는 기본 응답(503)이다.
      const app = await renderConnectedApp();
      await chooseToken("out", USDC);
      await typeAmount("in", "1");
      await waitUntil(() => {
        expect(app.probe().quote.status).toBe("success");
        expect(screen.getByTestId("route-panel").getAttribute("data-state")).toBe("ready");
      }, READY_TIMEOUT_MS);
      await settlePendingWork();

      expect(field("in").getAttribute("data-specified")).toBe("true");
      expect(field("out").getAttribute("data-specified")).toBe("false");
      // V3는 quoteExactInputSingle(보내는 금액 1 ETH), 0x는 sellAmount로 요청한다.
      expect(rpc.requests(matchQuote.input({ amountIn: ONE_ETH })).length).toBeGreaterThan(0);
      expect(rpc.zerox.requests(exactInZerox).length).toBeGreaterThan(0);
      expect(rpc.zerox.requests(exactOutZerox)).toHaveLength(0);
      for (const request of rpc.zerox.requests()) {
        expect(request.query.sellAmount).toBe(ONE_ETH.toString());
      }
      // 견적 정보는 최소 수령량 행이 있고 최대 지불량 행이 없다.
      const minimum = screen.getByTestId("quote-amount-out-minimum");
      expect(minimum.getAttribute("data-amount-out-minimum-raw")).not.toBeNull();
      expect(maximumRows()).toHaveLength(0);
      expect(screen.queryByTestId("quote-amount-in-maximum-usd")).toBeNull();
      expect(amountInput("in").hasAttribute("data-amount-in-raw")).toBe(false);
      expect(amountInput("out").getAttribute("data-amount-out-raw")).not.toBeNull();
      expect(screen.getByTestId("route-panel").getAttribute("data-trade-type")).toBe("exact-in");
    },
    CASE_TIMEOUT_MS,
  );
});
