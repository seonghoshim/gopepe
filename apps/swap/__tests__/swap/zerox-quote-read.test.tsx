import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { useLayoutEffect } from "react";
import type { Address } from "viem";
import { base, mainnet } from "viem/chains";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateConnectorFn } from "wagmi";
import { disconnect } from "wagmi/actions";

import { type WagmiConfig, createWagmiConfig } from "@/config/wagmi";
import { useWalletRestore } from "@/hooks/use-wallet-restore";
import { useSwapForm } from "@/providers/swap-form-provider";
import { useSwapQuote, useSwapRoute } from "@/providers/swap-quote-provider";

import {
  type BalanceRpcStub,
  type HoldGate,
  type QuoteInputFilter,
  type QuoteRule,
  DEFAULT_SQRT_PRICE_X96_AFTER,
  STUB_MAX_UINT256,
  STUB_Q96,
  allowanceWhen,
  bestStubQuote,
  defaultQuoteRule,
  defaultUsdPriceRule,
  expectedStubUsdPrice,
  installBalanceRpcStub,
  matchAllowance,
  matchQuote,
  sameAddress,
  stubRevertQuote,
  stubUsdMicros,
} from "../support/rpc-balance-stub";
import { type StubEip1193, createStubEip1193, providerRpcError } from "../support/stub-eip1193";
import {
  TEST_ACCOUNT,
  advanceFakeClockInSteps,
  advanceFakeTimeTo,
  chooseChainFromDropdown,
  clearCookies,
  createNoopWagmiStorage,
  mockConnector,
  renderAppHook,
  settlePendingWork,
  stubConnector,
  waitUntil,
  waitUntilAdvancingFakeClock,
  yieldToPendingWork,
} from "../support/wagmi-harness";
import {
  STUB_ALLOWANCE_HOLDER,
  type ZeroxRequest,
  type ZeroxRequestMatcher,
  type ZeroxResponder,
  matchZerox,
  zeroxReply,
} from "../support/zerox-stub";

// 통합 경계: 실제 wagmi·Provider·화면, mock 커넥터·스텁 EIP-1193, fetch URL 라우팅 스텁(0x 프록시 응답 스텁 포함), 가짜 타이머, visibility·focus 이벤트. vi.mock 금지.
// 프록시 라우트는 거치지 않는다. 프록시 응답 코드 자체(EC-2의 504 생성 등)는 라우트 단위 테스트(T-11)가 맡는다.
// slippagePpm 변환 표본 목록은 단위 테스트(__tests__/lib/zerox-quote.test.ts, T-10)가 가지고, 이 파일은 EC-17 case에서 바뀐 프리셋 하나(1.0%)를 요청에 실린 값으로 본다(DoD-8).
// "0x 요청"은 0x 프록시(`/api/0x/<체인>/price|quote`)로 간 fetch 1건, "V3 견적 요청"은 QuoterV2 하위 호출을 담은 JSON-RPC 항목 1건이다.
// 기대 수령량·최소 수령량은 스텁 규칙과 테스트 쪽 bigint 식으로 계산한다(제품 함수를 쓰지 않는다). 기대 주소는 리터럴이다.

const CASE_TIMEOUT_MS = 30_000;
const MULTI_SAMPLE_TIMEOUT_MS = 120_000;
const READY_TIMEOUT_MS = 10_000;

// 스펙 값: 0x 견적 주기 15초(DoD-5, V3와 같음), 입력 반영 대기 300ms(F3)
const REFETCH_MS = 15_000;
const DEBOUNCE_MS = 300;

// Ethereum 공식 주소(리터럴)
const ETH: Address = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const DAI: Address = "0x6B175474E89094C44Da98b954EedeAC495271d0F";
const SWAP_ROUTER02: Address = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";
const SECOND_ACCOUNT: Address = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";

const ONE = 10n ** 18n;
// F4 기본 슬리피지 0.5%
const DEFAULT_SLIPPAGE_BPS = 50n;

// 직접 풀 견적이 없는 V3 규칙(모든 티어 revert)
const NO_ROUTE_RULE: QuoteRule = {
  quote: () => ({ status: "revert" }),
  slot0: defaultQuoteRule.slot0,
};

// V3 가격 영향이 `normal`인 규칙: 500 티어만 성공하고 수령량은 보내는 금액의 2배, slot0 가격은 1이다
// (slot0 가격으로 받을 양보다 많이 받아 가격 영향이 음수다. T-14 zerox-execution.test.tsx의 V3 규칙과 같은 구성).
const V3_NORMAL_IMPACT_RULE: QuoteRule = {
  quote: (query) =>
    query.fee === 500
      ? {
          status: "ok",
          amountOut: query.amountIn * 2n,
          sqrtPriceX96After: DEFAULT_SQRT_PRICE_X96_AFTER,
        }
      : stubRevertQuote(),
  slot0: () => ({ status: "ok", sqrtPriceX96: STUB_Q96 }),
};

function v3AmountOut(tokenIn: Address, tokenOut: Address, amountIn: bigint): bigint {
  const best = bestStubQuote(defaultQuoteRule, {
    chainId: mainnet.id,
    tokenIn,
    tokenOut,
    amountIn,
  });
  if (!best) throw new Error("스텁 규칙에 후보 티어가 없다");
  return best.amountOut;
}

// V3는 ETH를 WETH로 바꿔 견적한다.
const ETH_USDC_V3 = v3AmountOut(WETH, USDC, ONE);
const DAI_USDC_V3 = v3AmountOut(DAI, USDC, ONE);

const ETH_USDC_INPUT: QuoteInputFilter = {
  chainId: mainnet.id,
  tokenIn: WETH,
  tokenOut: USDC,
  amountIn: ONE,
};
const DAI_USDC_INPUT: QuoteInputFilter = {
  chainId: mainnet.id,
  tokenIn: DAI,
  tokenOut: USDC,
  amountIn: ONE,
};

// F4 식(getAmountOutMinimum)의 테스트 쪽 계산: 수령량 × (10000 − bps) / 10000 버림
function f4Minimum(amountOut: bigint, bps: bigint): bigint {
  return (amountOut * (10_000n - bps)) / 10_000n;
}

// 1 DAI의 F9 단가 USD(micros)와 같은 USDC raw 양. 0x 가격 영향이 0인 수령량이다.
function fairDaiToUsdcAmount(): bigint {
  const price = expectedStubUsdPrice(defaultUsdPriceRule, {
    chainId: mainnet.id,
    token: DAI,
    decimals: 18,
  });
  if (price.status !== "success") throw new Error("DAI 스텁 단가가 없다");
  return stubUsdMicros(ONE, price.price);
}

// 0x 요청 조건(Ethereum)
function zeroxInput(
  sellToken: Address,
  buyToken: Address,
  sellAmount: bigint,
): ZeroxRequestMatcher {
  return matchZerox.and(
    matchZerox.chain(mainnet.id),
    matchZerox.query({ sellToken, buyToken, sellAmount: sellAmount.toString() }),
  );
}

const ETH_USDC_ZEROX = zeroxInput(ETH, USDC, ONE);
const DAI_USDC_ZEROX = zeroxInput(DAI, USDC, ONE);

// 응답 검증 실패 표본: 보내는 금액이 요청과 다른 응답(EC-6)
function invalidReply(buyAmount: bigint): ZeroxResponder {
  return zeroxReply.liquidity({ buyAmount, sellAmount: "1" });
}

let rpc: BalanceRpcStub;

// ─── 커밋 기록 ────────────────────────────────────────────────────

type Commit = {
  // 체인·받는 토큰·금액·연결 계정
  inputKey: string;
  status: string;
  amountOut: string | null;
  source: string | null;
};

let commitLog: Commit[] = [];

function useProbe() {
  const probe = {
    quote: useSwapQuote(),
    route: useSwapRoute(),
    form: useSwapForm(),
    wallet: useWalletRestore(),
  };
  // 커밋마다 상태를 기록한다(즉시 판정용).
  useLayoutEffect(() => {
    commitLog.push({
      inputKey: [
        probe.form.chainId,
        probe.form.tokenOut?.address.toLowerCase() ?? "none",
        probe.form.amountInRaw?.toString() ?? "none",
        probe.wallet.address?.toLowerCase() ?? "none",
      ].join(":"),
      status: probe.quote.status,
      amountOut: probe.quote.status === "success" ? probe.quote.quote.amountOut.toString() : null,
      source: probe.route?.source ?? null,
    });
  });
  return probe;
}

type Probe = ReturnType<typeof useProbe>;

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

function resetSample() {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearCookies();
  rpc = installBalanceRpcStub();
  commitLog = [];
}

function fakePeriodicTimers() {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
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

function amountInput(): HTMLInputElement {
  return within(field("in")).getByTestId("amount-input") as HTMLInputElement;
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

function detailsAmountRaw(): string | null {
  return screen.queryByTestId("quote-amount-out")?.getAttribute("data-amount-out-raw") ?? null;
}

function minimumRaw(): string | null {
  return (
    screen.queryByTestId("quote-amount-out-minimum")?.getAttribute("data-amount-out-minimum-raw") ??
    null
  );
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
async function enterPair(tokenIn: Address, tokenOut: Address, amount = "1") {
  if (!sameAddress(tokenIn, ETH)) await chooseToken("in", tokenIn);
  await chooseToken("out", tokenOut);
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

// ─── 렌더 ─────────────────────────────────────────────────────────

type App = { probe: () => Probe; config: WagmiConfig; stub?: StubEip1193 };

function appConfig(connectors: CreateConnectorFn[] = []) {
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

// 지갑이 계정 응답을 끝내지 않아 복원 중인 앱. 복원 제한 시간(5초)이 실제 시간으로 지나지 않도록 가짜 타이머를 켜고
// 시계는 필요한 만큼만 움직인다(F2·F3 관례). 계정 응답을 계정으로 끝내면 연결, 오류로 끝내면 미연결로 복원이 끝난다.
async function renderRestoringApp() {
  vi.useFakeTimers();
  const stub = createStubEip1193({
    chainId: mainnet.id,
    accounts: [TEST_ACCOUNT],
    authorized: true,
  });
  let resolveAccounts!: (accounts: readonly Address[]) => void;
  let rejectAccounts!: (error: unknown) => void;
  const accounts = new Promise<readonly Address[]>((resolve, reject) => {
    resolveAccounts = resolve;
    rejectAccounts = reject;
  });
  // 처리되지 않은 거부로 보지 않게 한다(지갑 쪽 호출자가 처리한다).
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
    async endDisconnected() {
      await act(async () => {
        rejectAccounts(providerRpcError(-32603, "Internal error"));
      });
    },
  };
}

// 가짜 타이머(setTimeout 포함)에서 가짜 시계를 10ms씩 움직이며 기다린다.
function waitAdvancing(assertion: () => void) {
  return waitUntilAdvancingFakeClock(assertion, 10);
}

function zeroxRequests(matcher?: ZeroxRequestMatcher): ZeroxRequest[] {
  return rpc.zerox.requests(matcher);
}

function v3QuoteCount(filter: QuoteInputFilter = {}): number {
  return rpc.requests(matchQuote.input(filter)).length;
}

function settled(request: { status: string }): boolean {
  return request.status !== "pending";
}

describe("0x와 V3를 함께 견적해 직접 풀이 없는 페어도 스왑하고 같은 페어는 더 많이 받는다", () => {
  describe("0x 견적 요청 조건", () => {
    /**
     * @spec DoD-1
     * @given 지갑이 연결되어 있고 ERC-20 페어와 보내는 금액을 입력했다
     * @when 견적을 요청한다
     * @then V3 견적과 0x `/quote`를 함께 요청한다
     * @then 0x `/quote` 요청의 `taker`는 연결 계정이다
     */
    it(
      "[DoD-1] 연결 상태에서 V3 견적과 taker가 연결 계정인 0x /quote를 함께 요청한다",
      async () => {
        rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: DAI_USDC_V3 - 1_000n }));
        const app = await renderConnectedApp();

        await enterPair(DAI, USDC);
        await waitUntil(() => {
          expect(v3QuoteCount(DAI_USDC_INPUT)).toBeGreaterThan(0);
          expect(zeroxRequests(DAI_USDC_ZEROX).length).toBeGreaterThan(0);
          expect(app.probe().quote.status).toBe("success");
        }, READY_TIMEOUT_MS);
        await settlePendingWork();

        const requests = zeroxRequests();
        expect(requests.length).toBeGreaterThan(0);
        for (const request of requests) {
          expect(request.endpoint).toBe("quote");
          expect(sameAddress(request.query.taker, TEST_ACCOUNT)).toBe(true);
        }
        expect(zeroxRequests(matchZerox.endpoint("price"))).toHaveLength(0);
      },
      CASE_TIMEOUT_MS,
    );

    /**
     * @spec DoD-4 EC-26
     * @given 지갑이 연결되어 있지 않고 ERC-20 페어와 보내는 금액을 입력했으며, `/price` 응답에는 `transaction`이 없다(실제 형태). 표본은 V3 `no-route`, `/price` `buyAmount`가 V3 `amountOut`보다 많음이다
     * @when 견적을 요청한다
     * @then 0x `/price` 요청이 기록된다
     * @then 0x `/quote`를 요청하지 않는다
     * @then 선택 경로는 0x다(`quote-route[data-source]`=`0x`)
     * @then 표시 수령량은 `/price` 응답의 `buyAmount`다
     */
    it(
      "[DoD-4][EC-26] 미연결이면 0x /price로 견적을 표시하고 /quote를 요청하지 않는다",
      async () => {
        const samples = [
          { label: "V3 no-route", noRoute: true, buyAmount: 987_654_321n },
          { label: "/price buyAmount > V3", noRoute: false, buyAmount: DAI_USDC_V3 + 1_000n },
        ];
        for (const [index, sample] of samples.entries()) {
          if (index > 0) resetSample();
          const { label } = sample;
          if (sample.noRoute) rpc.setQuoteRule(NO_ROUTE_RULE);
          // 스텁의 `/price` 응답에는 `transaction`이 없다.
          rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: sample.buyAmount }));
          const app = await renderDisconnectedApp();

          await enterPair(DAI, USDC);
          await waitUntil(() => {
            expect(app.probe().quote.status, label).toBe("success");
            expect(routeAttr("data-source"), label).toBe("0x");
          }, READY_TIMEOUT_MS);
          await settlePendingWork();

          const prices = zeroxRequests(matchZerox.endpoint("price"));
          expect(prices.length, label).toBeGreaterThan(0);
          expect(
            prices.some((request) => request.responseStatus === 200),
            label,
          ).toBe(true);
          expect(zeroxRequests(matchZerox.endpoint("quote")), label).toHaveLength(0);
          expect(routeAttr("data-source"), label).toBe("0x");
          expect(detailsAmountRaw(), label).toBe(sample.buyAmount.toString());
        }
      },
      MULTI_SAMPLE_TIMEOUT_MS,
    );

    /**
     * @spec DoD-30
     * @given 지갑 복원 중이고 복원 결과가 연결이다
     * @when 복원 중 입력이 갖춰진 뒤 복원이 끝난다
     * @then 복원 중에는 0x를 요청하지 않는다
     * @then 복원이 끝나면 0x `/quote`를 요청한다
     */
    it(
      "[DoD-30] 복원 중에는 0x를 요청하지 않고 복원 뒤 연결이면 /quote를 요청한다",
      async () => {
        rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: ETH_USDC_V3 - 1_000n }));
        const restore = await renderRestoringApp();

        await enterPair(ETH, USDC);
        // 반영 대기가 지나 V3 견적이 응답을 받을 때까지(복원 중) 진행한다.
        await waitAdvancing(() =>
          expect(
            rpc.requests(matchQuote.input(ETH_USDC_INPUT)).some((r) => r.status === "ok"),
          ).toBe(true),
        );
        await advanceFakeClockInSteps(DEBOUNCE_MS, 10);
        expect(primaryState()).toBe("restoring");
        expect(zeroxRequests()).toHaveLength(0);

        await restore.endConnected();
        await waitAdvancing(() => expect(zeroxRequests().length).toBeGreaterThan(0));
        await waitAdvancing(() => expect(restore.app.probe().wallet.status).toBe("connected"));

        const requests = zeroxRequests();
        expect(requests.every((request) => request.endpoint === "quote")).toBe(true);
        expect(requests.every((request) => sameAddress(request.query.taker, TEST_ACCOUNT))).toBe(
          true,
        );
        expect(zeroxRequests(ETH_USDC_ZEROX).length).toBeGreaterThan(0);
      },
      CASE_TIMEOUT_MS,
    );

    /**
     * @spec DoD-30
     * @given 지갑 복원 중이고 복원 결과가 미연결이다
     * @when 복원 중 입력이 갖춰진 뒤 복원이 끝난다
     * @then 복원 중에는 0x를 요청하지 않는다
     * @then 복원이 끝나면 0x `/price`를 요청한다
     */
    it(
      "[DoD-30] 복원 중에는 0x를 요청하지 않고 복원 뒤 미연결이면 /price를 요청한다",
      async () => {
        rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: ETH_USDC_V3 - 1_000n }));
        const restore = await renderRestoringApp();

        await enterPair(ETH, USDC);
        await waitAdvancing(() =>
          expect(
            rpc.requests(matchQuote.input(ETH_USDC_INPUT)).some((r) => r.status === "ok"),
          ).toBe(true),
        );
        await advanceFakeClockInSteps(DEBOUNCE_MS, 10);
        expect(primaryState()).toBe("restoring");
        expect(zeroxRequests()).toHaveLength(0);

        await restore.endDisconnected();
        await waitAdvancing(() => expect(primaryState()).toBe("disconnected"));
        await waitAdvancing(() => expect(zeroxRequests().length).toBeGreaterThan(0));

        const requests = zeroxRequests();
        expect(requests.every((request) => request.endpoint === "price")).toBe(true);
        expect(zeroxRequests(matchZerox.endpoint("quote"))).toHaveLength(0);
        expect(zeroxRequests(ETH_USDC_ZEROX).length).toBeGreaterThan(0);
      },
      CASE_TIMEOUT_MS,
    );

    /**
     * @spec DoD-7
     * @given ETH ↔ WETH 페어(ETH → WETH, WETH → ETH)와 보내는 금액을 입력했다
     * @when 견적 단계를 거친다
     * @then 지금처럼 견적 없이 `wrap`이다
     * @then 0x를 요청하지 않는다
     */
    it(
      "[DoD-7] ETH ↔ WETH는 견적 없이 wrap이고 0x를 요청하지 않는다",
      async () => {
        const samples = [
          { label: "ETH → WETH", tokenIn: ETH, tokenOut: WETH },
          { label: "WETH → ETH", tokenIn: WETH, tokenOut: ETH },
        ];
        for (const [index, sample] of samples.entries()) {
          if (index > 0) resetSample();
          const { label } = sample;
          rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: ONE }));
          const app = await renderConnectedApp();

          await enterPair(sample.tokenIn, sample.tokenOut);
          await waitUntil(() => expect(app.probe().quote.status, label).toBe("wrap"));
          // 입력 반영 대기(300ms)보다 오래 기다린다.
          await yieldToPendingWork(DEBOUNCE_MS * 2);
          await settlePendingWork();

          expect(app.probe().quote.status, label).toBe("wrap");
          expect(v3QuoteCount(), label).toBe(0);
          expect(zeroxRequests(), label).toHaveLength(0);
        }
      },
      MULTI_SAMPLE_TIMEOUT_MS,
    );
  });

  describe("0x 견적 갱신", () => {
    /**
     * @spec DoD-5
     * @given 0x 견적이 표시되어 있고 탭이 보인다
     * @when 가짜 시계를 0x 견적 주기 시작 시점부터 15초 진행한다
     * @then 15초 직전까지 0x 요청 수가 늘지 않는다
     * @then 15초가 되면 0x 요청이 정확히 1건 늘어난다
     */
    it(
      "[DoD-5] 0x 견적도 V3와 같이 15초마다 다시 요청한다",
      async () => {
        fakePeriodicTimers();
        rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: ETH_USDC_V3 - 1_000n }));
        const app = await renderConnectedApp();
        await enterPair(ETH, USDC);
        await waitUntil(() => {
          expect(app.probe().quote.status).toBe("success");
          expect(routeAttr("data-zerox")).toBe("ok");
        }, READY_TIMEOUT_MS);
        await settlePendingWork();

        const first = zeroxRequests(ETH_USDC_ZEROX)[0];
        if (!first) throw new Error("기본 입력의 0x 요청이 없다");
        const start = first.at;
        const count = () => zeroxRequests(ETH_USDC_ZEROX).length;
        const before = count();

        await advanceFakeTimeTo(start + REFETCH_MS - 1);
        await settlePendingWork();
        expect(count()).toBe(before);

        await advanceFakeTimeTo(start + REFETCH_MS);
        await waitUntil(() => expect(count()).toBeGreaterThanOrEqual(before + 1));
        await settlePendingWork();
        expect(count()).toBe(before + 1);
      },
      CASE_TIMEOUT_MS,
    );

    /**
     * @spec DoD-6
     * @given 0x 견적이 표시된 뒤 브라우저 탭이 숨겨졌다
     * @when 숨겨진 동안 15초 주기가 지난다
     * @then 0x 주기 요청을 하지 않는다
     */
    it(
      "[DoD-6] 탭이 숨겨진 동안에는 0x 주기 요청을 하지 않는다",
      async () => {
        fakePeriodicTimers();
        rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: ETH_USDC_V3 - 1_000n }));
        const app = await renderConnectedApp();
        await enterPair(ETH, USDC);
        await waitUntil(() => {
          expect(app.probe().quote.status).toBe("success");
          expect(routeAttr("data-zerox")).toBe("ok");
        }, READY_TIMEOUT_MS);
        await settlePendingWork();
        const first = zeroxRequests(ETH_USDC_ZEROX)[0];
        if (!first) throw new Error("기본 입력의 0x 요청이 없다");
        const start = first.at;

        // 탭 숨김(visibility 스텁). afterEach의 restoreAllMocks가 되돌린다.
        vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        vi.spyOn(document, "hidden", "get").mockReturnValue(true);
        act(() => {
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await settlePendingWork();
        const before = zeroxRequests().length;

        await advanceFakeTimeTo(start + REFETCH_MS);
        await settlePendingWork();
        expect(zeroxRequests()).toHaveLength(before);

        await advanceFakeTimeTo(start + 2 * REFETCH_MS);
        await settlePendingWork();
        expect(zeroxRequests()).toHaveLength(before);
      },
      CASE_TIMEOUT_MS,
    );

    /**
     * @spec DoD-29
     * @given 0x 견적이 표시되어 있고 창 포커스가 떠나 있다
     * @when 창 포커스가 돌아온다
     * @then V3와 같이 0x 견적도 즉시 다시 요청한다
     */
    it(
      "[DoD-29] 창 포커스가 돌아오면 V3와 같이 0x 견적도 즉시 다시 요청한다",
      async () => {
        rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: ETH_USDC_V3 - 1_000n }));
        const app = await renderConnectedApp();
        await enterPair(ETH, USDC);
        await waitUntil(() => {
          expect(app.probe().quote.status).toBe("success");
          expect(routeAttr("data-zerox")).toBe("ok");
        }, READY_TIMEOUT_MS);
        await settlePendingWork();
        const zeroxBefore = zeroxRequests(ETH_USDC_ZEROX).length;
        const v3Before = v3QuoteCount(ETH_USDC_INPUT);

        focusWindow();

        await waitUntil(() => {
          expect(zeroxRequests(ETH_USDC_ZEROX).length).toBeGreaterThanOrEqual(zeroxBefore + 1);
          expect(v3QuoteCount(ETH_USDC_INPUT)).toBeGreaterThanOrEqual(v3Before + 1);
        });
        await settlePendingWork();
        expect(zeroxRequests(ETH_USDC_ZEROX)).toHaveLength(zeroxBefore + 1);
        expect(v3QuoteCount(ETH_USDC_INPUT)).toBe(v3Before + 1);
      },
      CASE_TIMEOUT_MS,
    );
  });

  describe("두 견적의 결합", () => {
    /**
     * @spec EC-1
     * @given 지연 표본은 0x 응답 지연, V3 응답 지연이다
     * @when 지연되지 않은 쪽 견적이 먼저 끝난다
     * @then 두 견적이 모두 끝날 때까지 견적 상태는 `loading`이다
     */
    it(
      "[EC-1] V3와 0x 견적이 모두 끝날 때까지 견적 상태는 loading이다",
      async () => {
        const samples = ["0x 응답 지연", "V3 응답 지연"] as const;
        for (const [index, label] of samples.entries()) {
          if (index > 0) resetSample();
          rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: ETH_USDC_V3 - 1_000n }));
          const app = await renderConnectedApp();
          await chooseToken("out", USDC);
          const gate: HoldGate = label === "0x 응답 지연" ? rpc.zerox.hold() : rpc.holdQuote();

          await typeAmount("1");
          await waitUntil(() => {
            expect(gate.heldCount, label).toBeGreaterThanOrEqual(1);
            if (label === "0x 응답 지연") {
              expect(
                rpc.requests(matchQuote.input(ETH_USDC_INPUT)).some((r) => r.status === "ok"),
                label,
              ).toBe(true);
            } else {
              expect(
                zeroxRequests(ETH_USDC_ZEROX).some((r) => r.status === "ok"),
                label,
              ).toBe(true);
            }
          }, READY_TIMEOUT_MS);
          await settlePendingWork();

          expect(app.probe().quote.status, label).toBe("loading");
          expect(routeAttr("data-source"), label).toBeNull();
          expect(detailsAmountRaw(), label).toBeNull();

          gate.release();
          await waitUntil(
            () => expect(app.probe().quote.status, label).toBe("success"),
            READY_TIMEOUT_MS,
          );
        }
      },
      MULTI_SAMPLE_TIMEOUT_MS,
    );

    /**
     * @spec EC-28
     * @given 지갑 복원 중이고 복원 결과가 미연결이며, V3 견적은 성공하고 복원 뒤 0x `/price` 응답의 `buyAmount`는 V3 `amountOut`보다 많다
     * @when 복원 중 입력이 갖춰진 뒤 복원이 끝난다
     * @then 복원 중: 0x를 기다리지 않고 V3 결과만으로 견적 상태를 정한다(견적 `success`, `quote-route[data-source]`=`v3`)
     * @then 복원 중: `quote-route`에 `data-zerox` 속성이 없다(판정: 속성 유무)
     * @then 복원 뒤: DoD-30대로 0x를 요청해 다시 골라 `quote-route[data-source]`=`0x`다
     */
    it(
      "[EC-28] 지갑 복원 중에는 0x를 기다리지 않고 V3 결과만으로 견적 상태를 정하며 data-zerox가 없고 복원 뒤 다시 고른다",
      async () => {
        const zeroxBuy = ETH_USDC_V3 + 1_000n;
        rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: zeroxBuy }));
        const restore = await renderRestoringApp();

        await enterPair(ETH, USDC);
        await waitAdvancing(() => {
          expect(restore.app.probe().quote.status).toBe("success");
          expect(routeAttr("data-source")).toBe("v3");
        });
        expect(primaryState()).toBe("restoring");
        expect(zeroxRequests()).toHaveLength(0);
        expect(restore.app.probe().quote.status).toBe("success");
        expect(routeAttr("data-source")).toBe("v3");
        expect(hasRouteAttr("data-zerox")).toBe(false);
        expect(detailsAmountRaw()).toBe(ETH_USDC_V3.toString());

        await restore.endDisconnected();
        await waitAdvancing(() => {
          expect(zeroxRequests(matchZerox.endpoint("price")).length).toBeGreaterThan(0);
          expect(restore.app.probe().quote.status).toBe("success");
          expect(routeAttr("data-source")).toBe("0x");
        });
        expect(detailsAmountRaw()).toBe(zeroxBuy.toString());
      },
      CASE_TIMEOUT_MS,
    );

    /**
     * @spec DoD-9
     * @given 선택 경로가 0x인 견적을 받았고 0x 응답 `minBuyAmount`는 F4 식(`getAmountOutMinimum(buyAmount, slippage)`) 결과와 다른 값이다
     * @when 최소 수령량을 표시한다
     * @then 최소 수령량은 0x 응답의 `minBuyAmount`다(F4 식 결과가 아니다)
     */
    it(
      "[DoD-9] 선택 경로가 0x이면 최소 수령량은 0x 응답의 minBuyAmount다",
      async () => {
        const buyAmount = ETH_USDC_V3 + 10_000n;
        const f4 = f4Minimum(buyAmount, DEFAULT_SLIPPAGE_BPS);
        const minBuyAmount = f4 - 7n;
        rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount, minBuyAmount }));
        const app = await renderConnectedApp();

        await enterPair(ETH, USDC);
        await waitUntil(() => {
          expect(app.probe().quote.status).toBe("success");
          expect(routeAttr("data-source")).toBe("0x");
          expect(minimumRaw()).not.toBeNull();
        }, READY_TIMEOUT_MS);

        expect(minimumRaw()).toBe(minBuyAmount.toString());
        expect(minimumRaw()).not.toBe(f4.toString());
      },
      CASE_TIMEOUT_MS,
    );

    /**
     * @spec DoD-9
     * @given 0x 견적도 성공했지만 수령량이 V3보다 적어 V3가 선택되었고, 0x 응답 `minBuyAmount`는 F4 식(`getAmountOutMinimum(buyAmount, slippage)`) 결과와 다른 값이다
     * @when 최소 수령량을 표시한다
     * @then 최소 수령량은 지금 계산 그대로다
     */
    it(
      "[DoD-9] 선택 경로가 V3이면 최소 수령량은 지금 계산 그대로다",
      async () => {
        const buyAmount = ETH_USDC_V3 - 10_000n;
        const minBuyAmount = f4Minimum(buyAmount, DEFAULT_SLIPPAGE_BPS) - 7n;
        rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount, minBuyAmount }));
        const app = await renderConnectedApp();

        await enterPair(ETH, USDC);
        await waitUntil(() => {
          expect(app.probe().quote.status).toBe("success");
          expect(routeAttr("data-source")).toBe("v3");
          expect(routeAttr("data-zerox")).toBe("ok");
          expect(minimumRaw()).not.toBeNull();
        }, READY_TIMEOUT_MS);

        expect(minimumRaw()).toBe(f4Minimum(ETH_USDC_V3, DEFAULT_SLIPPAGE_BPS).toString());
        expect(minimumRaw()).not.toBe(minBuyAmount.toString());
      },
      CASE_TIMEOUT_MS,
    );
  });

  describe("입력이 바뀌는 동안의 경합", () => {
    // 바뀌기 전 입력: Ethereum, 보내는 ETH, 받는 USDC, 금액 1, 연결 계정 TEST_ACCOUNT
    const oldInput = matchZerox.and(
      ETH_USDC_ZEROX,
      matchZerox.endpoint("quote"),
      matchZerox.query({ taker: TEST_ACCOUNT }),
    );
    // 늦게 도착하는 이전 응답의 수령량. V3보다 많아 반영되면 0x가 선택되고 이 값이 표시된다.
    const lateBuy = ETH_USDC_V3 + 424_242n;

    // 바뀌기 전 입력의 견적이 success로 표시된 뒤, 주기 재요청(포커스 복귀)으로 보낸 이전 입력의 0x 요청을 붙잡는다.
    async function arrangeHeldOldResponse(label: string) {
      rpc.zerox.respondWhen(oldInput, zeroxReply.liquidity({ buyAmount: ETH_USDC_V3 - 1_000n }));
      const app = await renderConnectedApp("stub");
      await enterPair(ETH, USDC);
      await waitUntil(() => {
        expect(app.probe().quote.status, label).toBe("success");
        expect(routeAttr("data-source"), label).toBe("v3");
        expect(routeAttr("data-zerox"), label).toBe("ok");
      }, READY_TIMEOUT_MS);
      await settlePendingWork();
      const baseKey = commitLog.at(-1)!.inputKey;

      const since = zeroxRequests().length;
      const lateRequests = matchZerox.and(oldInput, matchZerox.since(since));
      rpc.zerox.respondWhen(lateRequests, zeroxReply.liquidity({ buyAmount: lateBuy }));
      const gate = rpc.zerox.hold();
      focusWindow();
      await waitUntil(() => expect(zeroxRequests(lateRequests).length, label).toBeGreaterThan(0));
      await settlePendingWork();
      return { app, baseKey, lateRequests, gate, commitStart: commitLog.length };
    }

    // 붙잡은 이전 응답을 늦게 도착시킨다.
    async function releaseOldResponse(
      label: string,
      held: { gate: HoldGate; lateRequests: ZeroxRequestMatcher },
    ) {
      held.gate.release();
      await waitUntil(() =>
        expect(zeroxRequests(held.lateRequests).every(settled), label).toBe(true),
      );
      await settlePendingWork();
    }

    // 변경 뒤 커밋과 화면에 이전 응답이 반영되지 않았다.
    function expectOldResponseNotReflected(label: string, commitStart: number) {
      const afterChange = commitLog.slice(commitStart);
      expect(
        afterChange.filter((commit) => commit.amountOut === lateBuy.toString()),
        label,
      ).toHaveLength(0);
      expect(
        afterChange.filter((commit) => commit.source === "0x"),
        label,
      ).toHaveLength(0);
      expect(detailsAmountRaw(), label).not.toBe(lateBuy.toString());
      expect(routeAttr("data-source"), label).not.toBe("0x");
    }

    /**
     * @spec EC-3
     * @given 선택 경로 견적이 `success`로 표시된 상태에서 바뀌기 전 입력으로 보낸 0x 요청(예: 주기 재요청)의 응답을 붙잡아 두었고(붙잡은 이전 응답의 `buyAmount`는 새 응답과 구별되는 값), 입력 표본은 토큰, 금액, 연결 계정이다
     * @when 표본 입력 하나를 바꾼 뒤 붙잡아 둔 바뀌기 전 입력의 0x 응답이 늦게 도착한다
     * @then 입력이 바뀌는 즉시 견적 상태는 `loading`이 된다
     * @then 바뀌기 전 입력으로 보낸 0x 요청의 응답이 늦게 도착해도 표시와 상태에 반영하지 않는다
     */
    it(
      "[EC-3] 토큰·금액·연결 계정이 바뀌면 즉시 loading이고 이전 입력의 0x 응답을 반영하지 않는다",
      async () => {
        const samples = ["토큰", "금액", "연결 계정"] as const;
        // 바뀐 입력의 기대 V3 수령량(바뀐 입력의 0x는 기본 응답 503이라 V3가 선택된다)
        const expectedNew: Record<(typeof samples)[number], bigint> = {
          토큰: v3AmountOut(WETH, DAI, ONE),
          금액: v3AmountOut(WETH, USDC, 2n * ONE),
          "연결 계정": ETH_USDC_V3,
        };

        for (const [index, label] of samples.entries()) {
          if (index > 0) resetSample();
          const held = await arrangeHeldOldResponse(label);
          const { app } = held;

          if (label === "토큰") {
            await chooseToken("out", DAI);
          } else if (label === "금액") {
            fireEvent.change(amountInput(), { target: { value: "2" } });
          } else {
            act(() => app.stub!.changeAccounts([SECOND_ACCOUNT]));
            await waitUntil(() =>
              expect(sameAddress(app.probe().wallet.address, SECOND_ACCOUNT), label).toBe(true),
            );
          }

          // 입력이 바뀐 첫 커밋의 견적 상태
          const firstChanged = commitLog
            .slice(held.commitStart)
            .find((commit) => commit.inputKey !== held.baseKey);
          expect(firstChanged, label).toBeDefined();
          expect(firstChanged!.status, label).toBe("loading");

          await releaseOldResponse(label, held);
          await waitUntil(() => {
            expect(app.probe().quote.status, label).toBe("success");
            expect(detailsAmountRaw(), label).toBe(expectedNew[label].toString());
          }, READY_TIMEOUT_MS);
          await settlePendingWork();

          expectOldResponseNotReflected(label, held.commitStart);
        }
      },
      MULTI_SAMPLE_TIMEOUT_MS,
    );

    /**
     * @spec EC-3
     * @given 선택 경로 견적이 `success`로 표시된 상태에서 바뀌기 전 체인으로 보낸 0x 요청(예: 주기 재요청)의 응답을 붙잡아 두었다(붙잡은 이전 응답의 `buyAmount`는 새 응답과 구별되는 값)
     * @when 선택 체인을 바꾼 뒤 붙잡아 둔 바뀌기 전 체인의 0x 응답이 늦게 도착한다
     * @then 체인이 바뀌면 기존 F3 EC-13대로 입력이 초기화되고 견적 상태는 `idle`이다
     * @then 바뀌기 전 체인으로 보낸 0x 요청의 응답이 늦게 도착해도 표시와 상태에 반영하지 않는다
     */
    it(
      "[EC-3] 체인이 바뀌면 F3 EC-13대로 idle이고 바뀌기 전 체인의 0x 응답을 반영하지 않는다",
      async () => {
        const label = "체인";
        const held = await arrangeHeldOldResponse(label);
        const { app } = held;

        await chooseChainFromDropdown(base);

        // 체인이 바뀐 첫 커밋부터 입력이 초기화되고 견적 상태는 idle이다.
        const firstChanged = commitLog
          .slice(held.commitStart)
          .find((commit) => commit.inputKey !== held.baseKey);
        expect(firstChanged, label).toBeDefined();
        expect(firstChanged!.status, label).toBe("idle");
        expect(app.probe().form.chainId, label).toBe(base.id);
        expect(app.probe().form.tokenOut, label).toBeNull();
        expect(amountInput().value, label).toBe("");
        expect(app.probe().quote.status, label).toBe("idle");

        await releaseOldResponse(label, held);
        await settlePendingWork();

        expect(app.probe().quote.status, label).toBe("idle");
        expectOldResponseNotReflected(label, held.commitStart);
      },
      CASE_TIMEOUT_MS,
    );
  });

  describe("0x 실패 조합", () => {
    /**
     * @spec EC-2 EC-5 EC-8
     * @given V3 견적이 성공하고 0x 프록시 응답 표본은 503(키 없음), 502(HTTP 오류·429), 504(시간 초과), 응답 검증 실패, `liquidityAvailable: false`다(`liquidityAvailable: false` 응답은 `liquidityAvailable`과 `zid`만 가진다)
     * @when 두 견적을 결합한다
     * @then 선택 경로는 V3다(`quote-route[data-source]`=`v3`)
     * @then `quote-route[data-zerox]`는 503이면 `no-key`, 502·504·응답 검증 실패이면 `unavailable`, `liquidityAvailable: false`이면 `no-liquidity`다
     */
    it(
      "[EC-2][EC-5][EC-8] V3 성공 + 0x 사용 불가(키 없음·HTTP 오류·429·시간 초과·응답 검증 실패) 또는 liquidityAvailable false이면 V3 경로이고 data-zerox가 0x 상태를 드러낸다",
      async () => {
        const samples = [
          { label: "503 키 없음", reply: zeroxReply.noKey(), zerox: "no-key" },
          { label: "502 HTTP 오류", reply: zeroxReply.upstreamError(), zerox: "unavailable" },
          { label: "504 시간 초과", reply: zeroxReply.timeout(), zerox: "unavailable" },
          {
            label: "응답 검증 실패",
            reply: invalidReply(ETH_USDC_V3 + 1_000n),
            zerox: "unavailable",
          },
          {
            label: "liquidityAvailable false",
            reply: zeroxReply.noLiquidity(),
            zerox: "no-liquidity",
          },
        ];
        for (const [index, sample] of samples.entries()) {
          if (index > 0) resetSample();
          const { label } = sample;
          rpc.zerox.setDefault(sample.reply);
          const app = await renderConnectedApp();

          await enterPair(ETH, USDC);
          await waitUntil(() => {
            expect(zeroxRequests(ETH_USDC_ZEROX).some(settled), label).toBe(true);
            expect(app.probe().quote.status, label).toBe("success");
            expect(routeAttr("data-zerox"), label).not.toBeNull();
          }, READY_TIMEOUT_MS);
          await settlePendingWork();

          expect(routeAttr("data-source"), label).toBe("v3");
          expect(routeAttr("data-zerox"), label).toBe(sample.zerox);
          expect(detailsAmountRaw(), label).toBe(ETH_USDC_V3.toString());
        }
      },
      MULTI_SAMPLE_TIMEOUT_MS,
    );

    /**
     * @spec EC-9 EC-10
     * @given 표본은 V3 `no-route` + 0x `liquidityAvailable: false`, V3 `no-route` + 0x 키 없음(503)이다(`liquidityAvailable: false` 응답은 `liquidityAvailable`과 `zid`만 가진다)
     * @when 두 견적을 결합한다
     * @then 견적 상태는 `no-route`다
     */
    it(
      "[EC-9][EC-10] V3 no-route + 0x liquidityAvailable false 또는 키 없음이면 no-route다",
      async () => {
        const samples = [
          { label: "liquidityAvailable false", reply: zeroxReply.noLiquidity() },
          { label: "503 키 없음", reply: zeroxReply.noKey() },
        ];
        for (const [index, sample] of samples.entries()) {
          if (index > 0) resetSample();
          const { label } = sample;
          rpc.setQuoteRule(NO_ROUTE_RULE);
          rpc.zerox.setDefault(sample.reply);
          const app = await renderConnectedApp();

          await enterPair(ETH, USDC);
          await waitUntil(() => {
            expect(zeroxRequests(ETH_USDC_ZEROX).some(settled), label).toBe(true);
            expect(app.probe().quote.status, label).toBe("no-route");
          }, READY_TIMEOUT_MS);
          await settlePendingWork();

          expect(app.probe().quote.status, label).toBe("no-route");
          expect(primaryState(), label).toBe("no-route");
        }
      },
      MULTI_SAMPLE_TIMEOUT_MS,
    );

    /**
     * @spec EC-10
     * @given V3 견적이 `no-route`이고 0x 표본은 키 없음 밖의 사용 불가(HTTP 오류·429, 시간 초과, 응답 검증 실패)다
     * @when 두 견적을 결합한다
     * @then 견적 상태는 `quote-error`다
     */
    it(
      "[EC-10] V3 no-route + 키 없음 밖의 0x 사용 불가이면 quote-error다",
      async () => {
        const samples = [
          { label: "502 HTTP 오류·429", reply: zeroxReply.upstreamError() },
          { label: "504 시간 초과", reply: zeroxReply.timeout() },
          { label: "응답 검증 실패", reply: invalidReply(1_000_000n) },
        ];
        for (const [index, sample] of samples.entries()) {
          if (index > 0) resetSample();
          const { label } = sample;
          rpc.setQuoteRule(NO_ROUTE_RULE);
          rpc.zerox.setDefault(sample.reply);
          const app = await renderConnectedApp();

          await enterPair(ETH, USDC);
          await waitUntil(() => {
            expect(zeroxRequests(ETH_USDC_ZEROX).some(settled), label).toBe(true);
            expect(app.probe().quote.status, label).toBe("error");
          }, READY_TIMEOUT_MS);
          await settlePendingWork();

          expect(app.probe().quote.status, label).toBe("error");
          expect(primaryState(), label).toBe("quote-error");
        }
      },
      MULTI_SAMPLE_TIMEOUT_MS,
    );

    /**
     * @spec EC-11
     * @given V3 견적이 `error`이고 0x 견적이 성공했다
     * @when 두 견적을 결합한다
     * @then 선택 경로는 0x다
     */
    it(
      "[EC-11] V3 error + 0x 성공이면 0x 경로다",
      async () => {
        const buyAmount = ETH_USDC_V3 - 1_000n;
        rpc.failQuoteWhen(matchQuote.input());
        rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount }));
        const app = await renderConnectedApp();

        await enterPair(ETH, USDC);
        await waitUntil(() => {
          expect(
            rpc.requests(matchQuote.input(ETH_USDC_INPUT)).some((r) => r.status === "failed"),
          ).toBe(true);
          expect(app.probe().quote.status).toBe("success");
          expect(routeAttr("data-source")).toBe("0x");
        }, READY_TIMEOUT_MS);

        expect(detailsAmountRaw()).toBe(buyAmount.toString());
      },
      CASE_TIMEOUT_MS,
    );

    /**
     * @spec EC-12
     * @given V3 견적이 `error`이고 0x 표본은 키 없음(503), 그 밖의 사용 불가(502 등), `liquidityAvailable: false`다(`liquidityAvailable: false` 응답은 `liquidityAvailable`과 `zid`만 가진다)
     * @when 두 견적을 결합한다
     * @then 견적 상태는 `quote-error`다
     */
    it(
      "[EC-12] V3 error + 0x 사용 불가 또는 liquidityAvailable false이면 quote-error다",
      async () => {
        const samples = [
          { label: "503 키 없음", reply: zeroxReply.noKey() },
          { label: "502 HTTP 오류", reply: zeroxReply.upstreamError() },
          { label: "liquidityAvailable false", reply: zeroxReply.noLiquidity() },
        ];
        for (const [index, sample] of samples.entries()) {
          if (index > 0) resetSample();
          const { label } = sample;
          rpc.failQuoteWhen(matchQuote.input());
          rpc.zerox.setDefault(sample.reply);
          const app = await renderConnectedApp();

          await enterPair(ETH, USDC);
          await waitUntil(() => {
            expect(zeroxRequests(ETH_USDC_ZEROX).some(settled), label).toBe(true);
            expect(app.probe().quote.status, label).toBe("error");
          }, READY_TIMEOUT_MS);
          await settlePendingWork();

          expect(app.probe().quote.status, label).toBe("error");
          expect(primaryState(), label).toBe("quote-error");
        }
      },
      MULTI_SAMPLE_TIMEOUT_MS,
    );
  });

  describe("승인 경로 우대", () => {
    /**
     * @spec EC-14
     * @given 지갑이 연결되어 있고 ERC-20을 보내며 V3와 0x 견적이 모두 성공했다
     * @when 경로를 고른다
     * @then V3 대상(SwapRouter02)의 allowance를 읽는다
     * @then 0x 대상(`allowanceTarget`)의 allowance를 읽는다
     */
    it(
      "[EC-14] V3 대상과 0x 대상의 allowance를 모두 읽는다",
      async () => {
        rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: DAI_USDC_V3 - 1_000n }));
        const app = await renderConnectedApp();

        await enterPair(DAI, USDC);
        await waitUntil(() => {
          expect(app.probe().quote.status).toBe("success");
          expect(routeAttr("data-zerox")).toBe("ok");
        }, READY_TIMEOUT_MS);
        await settlePendingWork();

        const key = { chainId: mainnet.id, owner: TEST_ACCOUNT, token: DAI };
        expect(
          rpc.requests(matchAllowance.query({ ...key, spender: SWAP_ROUTER02 })).length,
        ).toBeGreaterThan(0);
        expect(
          rpc.requests(matchAllowance.query({ ...key, spender: STUB_ALLOWANCE_HOLDER })).length,
        ).toBeGreaterThan(0);
      },
      CASE_TIMEOUT_MS,
    );

    /**
     * @spec EC-18
     * @given 연결 상태에서 ERC-20을 보내고 V3와 0x 견적이 모두 성공했으며, 붙잡기 표본은 V3 대상만 붙잡음, 0x 대상만 붙잡음, 두 대상 함께 붙잡음이다
     * @when 붙잡은 allowance 읽기가 끝나기 전 견적 상태를 본다
     * @then 각 표본에서 두 대상 allowance 읽기가 끝날 때까지 견적 상태는 `loading`이다
     */
    it(
      "[EC-18] 두 견적이 모두 성공하면 두 대상 allowance 읽기가 끝날 때까지 loading이다",
      async () => {
        const samples = [
          { label: "V3 대상만 붙잡음", spenders: [SWAP_ROUTER02] },
          { label: "0x 대상만 붙잡음", spenders: [STUB_ALLOWANCE_HOLDER] },
          { label: "두 대상 함께 붙잡음", spenders: [SWAP_ROUTER02, STUB_ALLOWANCE_HOLDER] },
        ];
        for (const [index, sample] of samples.entries()) {
          if (index > 0) resetSample();
          const { label } = sample;
          rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: DAI_USDC_V3 - 1_000n }));
          const app = await renderConnectedApp();
          const gates = sample.spenders.map((spender) =>
            rpc.holdAllowance(matchAllowance.query({ spender })),
          );
          const freeSpenders = [SWAP_ROUTER02, STUB_ALLOWANCE_HOLDER].filter(
            (spender) => !sample.spenders.includes(spender),
          );

          await enterPair(DAI, USDC);
          await waitUntil(() => {
            expect(
              rpc.requests(matchQuote.input(DAI_USDC_INPUT)).some((r) => r.status === "ok"),
              label,
            ).toBe(true);
            expect(
              zeroxRequests(DAI_USDC_ZEROX).some((r) => r.status === "ok"),
              label,
            ).toBe(true);
            for (const gate of gates) expect(gate.heldCount, label).toBeGreaterThanOrEqual(1);
            for (const spender of freeSpenders) {
              expect(
                rpc
                  .requests(matchAllowance.query({ spender }))
                  .some((request) => request.status === "ok"),
                label,
              ).toBe(true);
            }
          }, READY_TIMEOUT_MS);
          await settlePendingWork();

          expect(app.probe().quote.status, label).toBe("loading");
          expect(routeAttr("data-source"), label).toBeNull();

          for (const gate of gates) gate.release();
          await waitUntil(
            () => expect(app.probe().quote.status, label).toBe("success"),
            READY_TIMEOUT_MS,
          );
        }
      },
      MULTI_SAMPLE_TIMEOUT_MS,
    );

    /**
     * @spec EC-18
     * @given 연결 상태에서 ERC-20을 보내고 표본은 V3 견적만 성공, 0x 견적만 성공이며 allowance 읽기가 붙잡혀 있다
     * @when allowance 읽기가 끝나기 전 견적 상태와 주 버튼을 본다
     * @then 견적 상태는 `success`다
     * @then 주 버튼은 allowance 확인 중 `checking-allowance`다
     */
    it(
      "[EC-18] ERC-20 입력에서 한쪽 견적만 성공하면 allowance를 기다리지 않고 success와 checking-allowance다",
      async () => {
        const samples = ["V3 견적만 성공", "0x 견적만 성공"] as const;
        for (const [index, label] of samples.entries()) {
          if (index > 0) resetSample();
          if (label === "V3 견적만 성공") {
            // V3 가격 영향이 `normal`인 규칙이라 가격 영향 등급으로 막히지 않는다.
            rpc.setQuoteRule(V3_NORMAL_IMPACT_RULE);
            rpc.zerox.setDefault(zeroxReply.noKey());
          } else {
            rpc.setQuoteRule(NO_ROUTE_RULE);
            // 가격 영향이 0인 수령량(F9 단가 기준)이라 가격 영향 등급으로 막히지 않는다.
            rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: fairDaiToUsdcAmount() }));
          }
          const app = await renderConnectedApp();
          const gate = rpc.holdAllowance();

          await enterPair(DAI, USDC);
          await waitUntil(() => {
            expect(zeroxRequests(DAI_USDC_ZEROX).some(settled), label).toBe(true);
            expect(gate.heldCount, label).toBeGreaterThanOrEqual(1);
            expect(app.probe().quote.status, label).toBe("success");
          }, READY_TIMEOUT_MS);
          await settlePendingWork();

          expect(app.probe().quote.status, label).toBe("success");
          expect(routeAttr("data-source"), label).toBe(label === "V3 견적만 성공" ? "v3" : "0x");
          expect(primaryState(), label).toBe("checking-allowance");

          gate.release();
        }
      },
      MULTI_SAMPLE_TIMEOUT_MS,
    );

    /**
     * @spec EC-18
     * @given 연결 상태에서 보내는 토큰이 ETH이고 V3와 0x 견적이 모두 성공했다
     * @when 견적 상태와 주 버튼을 본다
     * @then allowance 대기 없이 견적 상태는 `success`다
     * @then 주 버튼은 `swap-ready`다
     */
    it(
      "[EC-18] ETH 입력이면 allowance를 기다리지 않고 success와 swap-ready다",
      async () => {
        rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: ETH_USDC_V3 - 1_000n }));
        const app = await renderConnectedApp();
        // allowance 읽기가 있다면 붙잡아 대기 여부가 드러나게 한다.
        const gate = rpc.holdAllowance();

        await enterPair(ETH, USDC);
        await waitUntil(() => {
          expect(app.probe().quote.status).toBe("success");
          expect(routeAttr("data-zerox")).toBe("ok");
        }, READY_TIMEOUT_MS);
        await settlePendingWork();

        expect(app.probe().quote.status).toBe("success");
        expect(gate.heldCount).toBe(0);
        expect(rpc.requests(matchAllowance.any)).toHaveLength(0);
        expect(primaryState()).toBe("swap-ready");
        gate.release();
      },
      CASE_TIMEOUT_MS,
    );

    /**
     * @spec EC-19
     * @given 연결 상태에서 V3와 0x 견적이 모두 성공했고 allowance 읽기 실패 표본은 V3 대상, 0x 대상이다. 읽기에 실패한 쪽이 10bps 이하로 더 받고 다른 쪽 allowance는 충분하다(우대가 적용됐다면 결과가 달라진다)
     * @when 경로를 고른다
     * @then 승인 경로 우대 없이 DoD-2로 골라 더 받는 쪽(읽기에 실패한 쪽)이 선택 경로다
     */
    it(
      "[EC-19] allowance 읽기가 실패하면 승인 경로 우대 없이 DoD-2로 고른다",
      async () => {
        // 차이 1 raw는 어느 쪽 수령량의 0.1%보다도 작다.
        const samples = [
          {
            label: "V3 대상 읽기 실패",
            failed: SWAP_ROUTER02,
            sufficient: STUB_ALLOWANCE_HOLDER,
            zeroxBuy: DAI_USDC_V3 - 1n,
            expected: "v3",
          },
          {
            label: "0x 대상 읽기 실패",
            failed: STUB_ALLOWANCE_HOLDER,
            sufficient: SWAP_ROUTER02,
            zeroxBuy: DAI_USDC_V3 + 1n,
            expected: "0x",
          },
        ];
        for (const [index, sample] of samples.entries()) {
          if (index > 0) resetSample();
          const { label } = sample;
          rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: sample.zeroxBuy }));
          rpc.setAllowances(allowanceWhen({ spender: sample.sufficient }, STUB_MAX_UINT256));
          rpc.failAllowanceWhen(matchAllowance.query({ spender: sample.failed }));
          const app = await renderConnectedApp();

          await enterPair(DAI, USDC);
          await waitUntil(() => {
            expect(
              rpc
                .requests(matchAllowance.query({ spender: sample.failed }))
                .some((request) => request.status === "failed"),
              label,
            ).toBe(true);
            expect(
              rpc
                .requests(matchAllowance.query({ spender: sample.sufficient }))
                .some((request) => request.status === "ok"),
              label,
            ).toBe(true);
            expect(app.probe().quote.status, label).toBe("success");
            expect(routeAttr("data-source"), label).not.toBeNull();
          }, READY_TIMEOUT_MS);
          await settlePendingWork();

          expect(routeAttr("data-source"), label).toBe(sample.expected);
        }
      },
      MULTI_SAMPLE_TIMEOUT_MS,
    );

    /**
     * @spec EC-20
     * @given 직전 연결 계정에서 한쪽 경로만 allowance가 충분했고 그 경로가 10bps 이하로 적게 받는다. 이후 연결이 해제되었고 미연결 상태에서 V3와 0x 견적이 모두 성공했다
     * @when 경로를 고른다
     * @then 승인 경로 우대를 하지 않고 DoD-2대로 수령량이 많은 경로를 고른다
     */
    it(
      "[EC-20] 미연결이면 승인 경로 우대를 하지 않는다",
      async () => {
        // V3 대상만 allowance가 충분하고 V3가 1 raw 적게 받는다(0x 수령량의 0.1% 이하).
        const zeroxBuy = DAI_USDC_V3 + 1n;
        rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: zeroxBuy }));
        rpc.setAllowances(allowanceWhen({ spender: SWAP_ROUTER02 }, STUB_MAX_UINT256));
        const app = await renderConnectedApp();

        await enterPair(DAI, USDC);
        // 전제: 연결 상태에서는 우대가 적용되어 allowance가 충분한 V3가 선택된다.
        await waitUntil(() => {
          expect(app.probe().quote.status, "연결 중").toBe("success");
          expect(routeAttr("data-source"), "연결 중").toBe("v3");
        }, READY_TIMEOUT_MS);

        await act(async () => {
          await disconnect(app.config);
        });
        await waitUntil(() => expect(primaryState()).toBe("disconnected"), READY_TIMEOUT_MS);
        await waitUntil(() => {
          expect(
            zeroxRequests(matchZerox.and(DAI_USDC_ZEROX, matchZerox.endpoint("price"))).some(
              (request) => request.status === "ok",
            ),
          ).toBe(true);
          expect(app.probe().quote.status).toBe("success");
          expect(routeAttr("data-source")).toBe("0x");
        }, READY_TIMEOUT_MS);
        await settlePendingWork();

        expect(routeAttr("data-source")).toBe("0x");
        expect(detailsAmountRaw()).toBe(zeroxBuy.toString());
      },
      CASE_TIMEOUT_MS,
    );
  });

  describe("슬리피지 변경", () => {
    /**
     * @spec EC-17 DoD-8
     * @given 0x와 V3 견적이 표시되어 있다(변환 표본 목록은 __tests__/lib/zerox-quote.test.ts와 공유한다)
     * @when 슬리피지만 기본값이 아닌 프리셋 1.0%로 바꾼다
     * @then 0x는 다시 요청한다
     * @then 새 0x 요청의 `slippagePpm`은 바뀐 슬리피지 설정값 1.0%에 해당하는 10000이다
     * @then V3는 견적 RPC를 다시 보내지 않는다
     */
    it(
      "[EC-17][DoD-8] 슬리피지만 바뀌면 0x는 다시 요청하고 V3는 견적 RPC를 다시 보내지 않는다",
      async () => {
        rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount: ETH_USDC_V3 - 1_000n }));
        const app = await renderConnectedApp();
        await enterPair(ETH, USDC);
        await waitUntil(() => {
          expect(app.probe().quote.status).toBe("success");
          expect(routeAttr("data-zerox")).toBe("ok");
        }, READY_TIMEOUT_MS);
        await settlePendingWork();
        const v3Before = v3QuoteCount();
        const since = zeroxRequests().length;
        const newRequests = matchZerox.since(since);

        await openSlippagePopover();
        fireEvent.click(slippageOption(100));

        await waitUntil(() => expect(zeroxRequests(newRequests).length).toBeGreaterThan(0));
        // 입력 반영 대기(300ms)보다 오래 기다린다.
        await yieldToPendingWork(DEBOUNCE_MS * 2);
        await settlePendingWork();

        const requests = zeroxRequests(newRequests);
        expect(requests.length).toBeGreaterThan(0);
        for (const request of requests) {
          expect(request.query.slippagePpm).toBe("10000");
          expect(ETH_USDC_ZEROX(request)).toBe(true);
        }
        expect(v3QuoteCount()).toBe(v3Before);
      },
      CASE_TIMEOUT_MS,
    );

    /**
     * @spec EC-23
     * @given 선택 경로가 0x인 견적이 표시되어 있고 그 0x 응답 `minBuyAmount`는 F4 식(`getAmountOutMinimum(buyAmount, slippage)`) 결과와 다른 값이다
     * @when 슬리피지를 바꾼다
     * @then 견적 상태는 즉시 `loading`이다
     * @then 이전 0x 응답의 `minBuyAmount`를 최소 수령량으로 쓰지 않는다
     */
    it(
      "[EC-23] 선택 경로가 0x이면 슬리피지 변경 시 즉시 loading이고 이전 minBuyAmount를 쓰지 않는다",
      async () => {
        const buyAmount = ETH_USDC_V3 + 10_000n;
        const oldMinBuy = f4Minimum(buyAmount, DEFAULT_SLIPPAGE_BPS) - 7n;
        const newMinBuy = f4Minimum(buyAmount, 100n) - 11n;
        rpc.zerox.setDefault(zeroxReply.liquidity({ buyAmount, minBuyAmount: oldMinBuy }));
        rpc.zerox.respondWhen(
          matchZerox.query({ slippagePpm: "10000" }),
          zeroxReply.liquidity({ buyAmount, minBuyAmount: newMinBuy }),
        );
        const app = await renderConnectedApp();
        await enterPair(ETH, USDC);
        await waitUntil(() => {
          expect(app.probe().quote.status).toBe("success");
          expect(routeAttr("data-source")).toBe("0x");
          expect(minimumRaw()).toBe(oldMinBuy.toString());
        }, READY_TIMEOUT_MS);
        await settlePendingWork();
        await openSlippagePopover();
        const gate = rpc.zerox.hold();

        fireEvent.click(slippageOption(100));

        // 변경 직후(기다리지 않고)
        expect(app.probe().quote.status).toBe("loading");
        expect(minimumRaw()).not.toBe(oldMinBuy.toString());

        await waitUntil(() => expect(gate.heldCount).toBeGreaterThanOrEqual(1));
        await settlePendingWork();
        expect(app.probe().quote.status).toBe("loading");
        expect(minimumRaw()).not.toBe(oldMinBuy.toString());

        gate.release();
        await waitUntil(() => {
          expect(app.probe().quote.status).toBe("success");
          expect(minimumRaw()).toBe(newMinBuy.toString());
        }, READY_TIMEOUT_MS);
      },
      CASE_TIMEOUT_MS,
    );

    /**
     * @spec EC-24 EC-25
     * @given 0x 견적도 성공했지만 수령량이 V3보다 적어 V3가 선택되어 있고(0x 응답 `minBuyAmount`는 F4 식 결과와 다른 값), 슬리피지 변경 뒤 새 0x 응답의 `buyAmount`는 V3 `amountOut`보다 많다
     * @when 슬리피지를 바꾸고 새 0x 응답이 도착한다
     * @then 도착 전: 견적 상태는 `success`를 유지하고 최소 수령량을 F4 규칙대로 즉시 다시 계산한다
     * @then 도착 전: `quote-route`에 `data-advantage-raw` 속성이 없고 차이를 표시하지 않는다(판정: 속성 유무)
     * @then 도착 뒤: DoD-2로 다시 골라 `quote-route[data-source]`=`0x`다
     */
    it(
      "[EC-24][EC-25] 선택 경로가 V3이면 슬리피지 변경 시 success를 유지하고 최소 수령량을 바로 다시 계산하며 새 0x 응답 전까지 차이를 표시하지 않고 응답 뒤 다시 고른다",
      async () => {
        const oldBuy = ETH_USDC_V3 - 1_000n;
        const newBuy = ETH_USDC_V3 + 1_000n;
        rpc.zerox.setDefault(
          zeroxReply.liquidity({
            buyAmount: oldBuy,
            minBuyAmount: f4Minimum(oldBuy, DEFAULT_SLIPPAGE_BPS) - 7n,
          }),
        );
        rpc.zerox.respondWhen(
          matchZerox.query({ slippagePpm: "10000" }),
          zeroxReply.liquidity({ buyAmount: newBuy }),
        );
        const app = await renderConnectedApp();
        await enterPair(ETH, USDC);
        await waitUntil(() => {
          expect(app.probe().quote.status).toBe("success");
          expect(routeAttr("data-source")).toBe("v3");
          expect(routeAttr("data-advantage-raw")).not.toBeNull();
        }, READY_TIMEOUT_MS);
        await settlePendingWork();
        expect(minimumRaw()).toBe(f4Minimum(ETH_USDC_V3, DEFAULT_SLIPPAGE_BPS).toString());
        await openSlippagePopover();
        const gate = rpc.zerox.hold();

        fireEvent.click(slippageOption(100));

        const expectBeforeArrival = (label: string) => {
          expect(app.probe().quote.status, label).toBe("success");
          expect(routeAttr("data-source"), label).toBe("v3");
          expect(minimumRaw(), label).toBe(f4Minimum(ETH_USDC_V3, 100n).toString());
          expect(hasRouteAttr("data-advantage-raw"), label).toBe(false);
        };
        // 변경 직후(기다리지 않고)
        expectBeforeArrival("변경 직후");

        await waitUntil(() => expect(gate.heldCount).toBeGreaterThanOrEqual(1));
        await settlePendingWork();
        expectBeforeArrival("새 0x 응답 대기 중");

        gate.release();
        await waitUntil(() => {
          expect(app.probe().quote.status).toBe("success");
          expect(routeAttr("data-source")).toBe("0x");
        }, READY_TIMEOUT_MS);
        expect(detailsAmountRaw()).toBe(newBuy.toString());
      },
      CASE_TIMEOUT_MS,
    );
  });
});
