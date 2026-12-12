import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { type Address, toFunctionSelector } from "viem";
import { arbitrum, base, mainnet } from "viem/chains";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getConnection } from "wagmi/actions";

import { createWagmiConfig } from "@/config/wagmi";
import { useSwapQuote } from "@/providers/swap-quote-provider";

import {
  type AllowanceFn,
  type BalanceRpcStub,
  type ExactOutputQuoteRule,
  STUB_Q96,
  type StubFeeTier,
  allowanceAlways,
  allowanceWhen,
  balancesWith,
  expectedStubUsdPrice,
  installBalanceRpcStub,
  match,
  sameAddress,
} from "../support/rpc-balance-stub";
import {
  type WalletTransactionControl,
  createStubEip1193,
  installWalletTransactions,
} from "../support/stub-eip1193";
import {
  TEST_ACCOUNT,
  clearCookies,
  createNoopWagmiStorage,
  decodeApproveCalldata,
  renderAppHook,
  settlePendingWork,
  stubConnector,
  waitUntil,
} from "../support/wagmi-harness";
import {
  STUB_ALLOWANCE_HOLDER,
  type ZeroxLiquidityOptions,
  type ZeroxResponder,
  matchZerox,
  zeroxReply,
} from "../support/zerox-stub";

// exact-output 통합 테스트: 받는 금액 지정(exact-out)의 주 버튼 판정(AC-010·011·018~020·026, EC-04·08·09).
// 앱 전체(실제 wagmi·Provider·화면)를 스텁 EIP-1193 지갑으로 Ethereum에 연결해 렌더링하고, 받는 칸 amount-input에 입력한다.
// 판정은 primary-button[data-state]·disabled, token-field[data-specified], amount-input[data-amount-in-raw|data-amount-out-raw],
// quote-amount-in-maximum[data-amount-in-maximum-raw], 0x 스텁·RPC 스텁의 요청 기록으로 한다. 문구는 판정하지 않는다.
// mock 경계: 스텁 EIP-1193 지갑, 전역 fetch URL 라우팅 스텁(RPC 프록시: 잔액·allowance·견적·단가, 0x 프록시 응답). vi.mock은 쓰지 않는다.
// 데이터 격리: 테스트(표본)마다 config·RPC 스텁(0x 스텁 포함)·지갑 스텁·QueryClient를 새로 만들고 clearCookies를 부른다.
// 기대 주소는 제품 config를 쓰지 않고 리터럴로 적는다.

const CASE_TIMEOUT_MS = 90_000;
const MULTI_SAMPLE_TIMEOUT_MS = 240_000;
const READY_TIMEOUT_MS = 10_000;

// Ethereum 공식 주소(리터럴)
const ETH: Address = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const DAI: Address = "0x6B175474E89094C44Da98b954EedeAC495271d0F";

const MAX_UINT256 = 2n ** 256n - 1n;
// Ethereum SwapRouter02(F5 §4.1 리터럴)
const ROUTER: Address = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";
// 슬리피지 초기값(bps)
const SLIPPAGE_BPS = 50n;

// QuoterV2 `quoteExactOutputSingle((address,address,uint256,uint24,uint160))` 셀렉터(테스트 쪽 계산)
const QUOTE_EXACT_OUTPUT_SELECTOR = toFunctionSelector(
  "quoteExactOutputSingle((address,address,uint256,uint24,uint160))",
).slice(2);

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

function primaryButton(): HTMLButtonElement {
  return screen.getByTestId("primary-button") as HTMLButtonElement;
}

function primaryState(): string | null {
  return primaryButton().getAttribute("data-state");
}

function amountInMaximumRaw(): string | null {
  return (
    screen.queryByTestId("quote-amount-in-maximum")?.getAttribute("data-amount-in-maximum-raw") ??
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

// 받는 칸에 입력하고 지정 방향이 받는 칸(exact-out)으로 반영되기를 기다린다.
async function typeAmountOut(value: string) {
  fireEvent.change(amountInput("out"), { target: { value } });
  await waitUntil(() => {
    expect(amountInput("out").value).toBe(value);
    expect(field("out").getAttribute("data-specified")).toBe("true");
  });
}

async function waitPrimary(state: string, label?: string) {
  await waitUntil(() => expect(primaryState(), label).toBe(state), READY_TIMEOUT_MS);
  await settlePendingWork();
  expect(primaryState(), label).toBe(state);
}

// ─── 렌더 ─────────────────────────────────────────────────────────

function useProbe() {
  return { quote: useSwapQuote() };
}

type Scenario = { wallet: WalletTransactionControl; probe: () => ReturnType<typeof useProbe> };

type AppSetup = {
  // V3 받는 금액 지정 견적 규칙(생략하면 스텁 기본값: 모든 티어 revert → V3 no-route)
  v3?: ExactOutputQuoteRule;
  zerox?: ZeroxResponder;
  allowance?: AllowanceFn;
  balances?: Readonly<Record<string, bigint>>;
};

// 스텁 EIP-1193 지갑으로 Ethereum에 연결된 앱을 렌더링한다(보내는 칸 기본값은 ETH).
async function renderConnectedApp({ v3, zerox, allowance, balances }: AppSetup): Promise<Scenario> {
  if (v3) rpc.setExactOutputQuoteRule(v3);
  if (zerox) rpc.zerox.setDefault(zerox);
  if (allowance) rpc.setAllowances(allowance);
  if (balances) rpc.setBalances(balancesWith(balances));
  const stub = createStubEip1193({
    chainId: mainnet.id,
    accounts: [TEST_ACCOUNT],
    authorized: true,
    knownChainIds: [mainnet.id, base.id, arbitrum.id],
  });
  const wallet = installWalletTransactions(stub);
  const config = createWagmiConfig({
    connectors: [stubConnector(stub)],
    storage: createNoopWagmiStorage(),
    multiInjectedProviderDiscovery: false,
  });
  const view = renderAppHook(useProbe, { config, initialChainId: mainnet.id });
  await waitUntil(() => {
    const connection = getConnection(config);
    expect(connection.status).toBe("connected");
    expect(connection.chainId).toBe(mainnet.id);
  }, READY_TIMEOUT_MS);
  return { wallet, probe: () => view.result.current };
}

async function choosePair(tokenIn: Address, tokenOut: Address) {
  if (!sameAddress(tokenIn, ETH)) await chooseToken("in", tokenIn);
  await chooseToken("out", tokenOut);
}

// 0x 받는 금액 지정 응답(예상 보낼 양 sellAmount, 최대 지불량 maxSellAmount)
function zeroxExactOut(options: ZeroxLiquidityOptions): ZeroxResponder {
  return zeroxReply.liquidity(options);
}

// RPC 프록시로 나간 JSON-RPC 본문 중 QuoterV2 `quoteExactOutputSingle` 하위 호출을 담은 요청이 있는지
function sentExactOutputQuote(): boolean {
  return rpc.fetchStub
    .calls()
    .some((call) => call.body.toLowerCase().includes(QUOTE_EXACT_OUTPUT_SELECTOR));
}

// `fee` 티어만 보낼 양 `amountIn`으로 성공하고 나머지 티어는 revert, slot0 가격은 1(sqrtPriceX96 = 2^96)이다.
// 표본의 보낼 양(raw)은 지정 받는 금액(raw) 이하라 가격 영향이 음수(`normal`)다.
function v3ExactOutRule(amountIn: bigint, fee: StubFeeTier = 500): ExactOutputQuoteRule {
  return {
    quote: (query) =>
      query.fee === fee
        ? { status: "ok", amountIn, sqrtPriceX96After: STUB_Q96 * 2n }
        : { status: "revert" },
    slot0: () => ({ status: "ok", sqrtPriceX96: STUB_Q96 }),
  };
}

// 최대 지불량(테스트 쪽 식, AC-013): ceil(amountIn × (10000 + bps) / 10000)
function expectedMaximum(amountIn: bigint, bps: bigint = SLIPPAGE_BPS): bigint {
  return (amountIn * (10_000n + bps) + 9_999n) / 10_000n;
}

// 선택 경로(V3 견적의 `source`는 없거나 "v3"다, zerox-quote §4.3)
function selectedSource(s: Scenario): string | null {
  const quote = s.probe().quote;
  return quote.status === "success" ? (quote.quote.source ?? "v3") : null;
}

function quoteStatus(s: Scenario): string {
  return s.probe().quote.status;
}

describe("받는 금액 지정 주 버튼 — 지정 금액과 최대 지불량으로 입력, 잔액, 승인 상태를 판정한다", () => {
  /**
   * @spec AC-018
   * @ac AC-018
   * @given 연결 상태, 받는 칸 지정
   * @when 받는 칸에 '0'을 입력하고, 이어서 지운다
   * @then 주 버튼 data-state가 enter-amount이고 비활성이다
   */
  it(
    "[AC-018] 지정 받는 금액이 비었거나 0이면 enter-amount다",
    async () => {
      await renderConnectedApp({
        zerox: zeroxExactOut({ sellAmount: 1_000n }),
        allowance: allowanceAlways(MAX_UINT256),
      });
      await choosePair(USDC, DAI);

      await typeAmountOut("0");
      await waitPrimary("enter-amount", "'0'");
      expect(primaryButton().disabled, "'0' 비활성").toBe(true);

      fireEvent.change(amountInput("out"), { target: { value: "" } });
      await waitUntil(() => expect(amountInput("out").value).toBe(""));
      await waitPrimary("enter-amount", "빈 값");
      expect(primaryButton().disabled, "빈 값 비활성").toBe(true);
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-019 EC-04
   * @ac AC-019
   * @given 보내는 토큰 잔액이 예상 보낼 양 이상·최대 지불량 미만
   * @when 견적이 success가 된다
   * @then 주 버튼 data-state가 insufficient-balance이고 견적 정보가 표시돼 있다
   */
  it(
    "[AC-019] 최대 지불량이 잔액보다 크면 insufficient-balance다",
    async () => {
      const sellAmount = 1_000n;
      const maxSellAmount = 1_100n;
      const balance = 1_050n;
      // 전제: 잔액이 예상 보낼 양 이상, 최대 지불량 미만이다.
      expect(balance >= sellAmount && balance < maxSellAmount).toBe(true);
      const s = await renderConnectedApp({
        zerox: zeroxExactOut({ sellAmount, maxSellAmount }),
        allowance: allowanceAlways(MAX_UINT256),
        balances: { [USDC]: balance },
      });
      await choosePair(USDC, DAI);
      await typeAmountOut("1");

      await waitUntil(() => expect(quoteStatus(s)).toBe("success"), READY_TIMEOUT_MS);
      await waitPrimary("insufficient-balance");
      expect(primaryButton().disabled).toBe(true);
      // 견적 정보는 그대로 표시한다(EC-04).
      expect(screen.queryByTestId("quote-details")).not.toBeNull();
      expect(amountInMaximumRaw()).toBe(maxSellAmount.toString());
      expect(amountInput("in").getAttribute("data-amount-in-raw")).toBe(sellAmount.toString());
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-019 EC-09
   * @ac AC-019
   * @given 잔액 0, 지정 받는 금액 있음
   * @when 견적이 loading·no-route·error가 된다
   * @then 각 주 버튼 상태가 그 견적 상태의 기존 F3·F13 상태이고, success가 되면 insufficient-balance가 된다
   */
  it(
    "[AC-019] 견적 전과 실패 상태에서는 잔액 부족을 판정하지 않는다",
    async () => {
      // 지정 금액별 0x 응답: 1 DAI는 유동성 없음(no-route), 2 DAI는 상류 오류(error), 3 DAI는 성공(success)
      const s = await renderConnectedApp({
        zerox: zeroxReply.noKey(),
        allowance: allowanceAlways(MAX_UINT256),
        balances: { [USDC]: 0n },
      });
      rpc.zerox.respondWhen(
        matchZerox.query({ buyAmount: (10n ** 18n).toString() }),
        zeroxReply.noLiquidity(),
      );
      rpc.zerox.respondWhen(
        matchZerox.query({ buyAmount: (2n * 10n ** 18n).toString() }),
        zeroxReply.upstreamError(),
      );
      rpc.zerox.respondWhen(
        matchZerox.query({ buyAmount: (3n * 10n ** 18n).toString() }),
        zeroxExactOut({ sellAmount: 1_000n, maxSellAmount: 1_100n }),
      );
      await choosePair(USDC, DAI);

      // loading: 0x 응답을 붙잡는다.
      const gate = rpc.zerox.hold();
      await typeAmountOut("1");
      await waitUntil(() => expect(gate.heldCount).toBeGreaterThan(0), READY_TIMEOUT_MS);
      await settlePendingWork();
      expect(quoteStatus(s), "loading 전제").toBe("loading");
      expect(primaryState(), "loading").toBe("quoting");

      // no-route
      gate.release();
      await waitUntil(() => expect(quoteStatus(s)).toBe("no-route"), READY_TIMEOUT_MS);
      await waitPrimary("no-route", "no-route");

      // error
      await typeAmountOut("2");
      await waitUntil(() => expect(quoteStatus(s)).toBe("error"), READY_TIMEOUT_MS);
      await waitPrimary("quote-error", "error");

      // success → 최대 지불량 기준 잔액 부족
      await typeAmountOut("3");
      await waitUntil(() => expect(quoteStatus(s)).toBe("success"), READY_TIMEOUT_MS);
      await waitPrimary("insufficient-balance", "success");
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-019 EC-08
   * @ac AC-019
   * @given ETH 보내기, 0x 선택, transaction.value > maxSellAmount, 잔액이 그 사이
   * @when /quote 응답 뒤 견적이 success가 된다
   * @then 주 버튼 data-state가 insufficient-balance다
   */
  it(
    "[AC-019] ETH 보내기 0x는 transaction.value가 크면 그 값으로 잔액을 비교한다",
    async () => {
      const sellAmount = 10n ** 12n;
      const maxSellAmount = 11n * 10n ** 11n;
      const transactionValue = 2n * 10n ** 12n;
      const balance = 15n * 10n ** 11n;
      // 전제: 잔액이 최대 지불량 이상, transaction.value 미만이다.
      expect(balance >= maxSellAmount && balance < transactionValue).toBe(true);
      const s = await renderConnectedApp({
        zerox: zeroxExactOut({
          sellAmount,
          maxSellAmount,
          transaction: { value: transactionValue.toString() },
        }),
        balances: { [ETH]: balance },
      });
      await choosePair(ETH, USDC);
      await typeAmountOut("1");

      await waitUntil(() => {
        const quote = s.probe().quote;
        expect(quote.status).toBe("success");
        if (quote.status === "success") expect(quote.quote.source).toBe("0x");
      }, READY_TIMEOUT_MS);
      // 전제: /quote 응답을 받았고 최대 지불량이 maxSellAmount다.
      expect(
        rpc.zerox.requests(matchZerox.endpoint("quote")).some((request) => request.status === "ok"),
      ).toBe(true);
      expect(amountInMaximumRaw()).toBe(maxSellAmount.toString());
      await waitPrimary("insufficient-balance");
      expect(primaryButton().disabled).toBe(true);
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-020
   * @ac AC-020
   * @given ERC-20 보내기, allowance ① 예상 보낼 양 이상·최대 지불량 미만 ② 최대 지불량
   * @when 견적이 success가 된다
   * @then ① 승인 상태 ② 스왑 상태다
   */
  it(
    "[AC-020] 선택 경로 승인 대상 allowance가 최대 지불량보다 작으면 승인 상태다",
    async () => {
      const sellAmount = 1_000n;
      const maxSellAmount = 1_100n;
      const samples = [
        {
          label: "① 예상 보낼 양 이상·최대 지불량 미만",
          allowance: 1_050n,
          state: "approve-required",
        },
        { label: "② 최대 지불량", allowance: maxSellAmount, state: "swap-ready" },
      ];
      for (const [index, sample] of samples.entries()) {
        if (index > 0) resetSample();
        const s = await renderConnectedApp({
          zerox: zeroxExactOut({ sellAmount, maxSellAmount }),
          // 선택 경로(0x)의 승인 대상 allowanceTarget allowance만 표본 값이다.
          allowance: allowanceWhen(
            { spender: STUB_ALLOWANCE_HOLDER, token: USDC },
            sample.allowance,
          ),
          balances: { [USDC]: 10n ** 12n },
        });
        await choosePair(USDC, DAI);
        await typeAmountOut("1");
        await waitUntil(() => {
          const quote = s.probe().quote;
          expect(quote.status, sample.label).toBe("success");
          if (quote.status === "success") expect(quote.quote.source, sample.label).toBe("0x");
        }, READY_TIMEOUT_MS);
        expect(amountInMaximumRaw(), sample.label).toBe(maxSellAmount.toString());
        await waitPrimary(sample.state, sample.label);
      }
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );

  /**
   * @spec AC-010 AC-011
   * @ac AC-010 AC-011
   * @given 연결 ERC-20 보내기, V3 라우터 allowance = V3 최대 지불량, 0x allowanceTarget allowance 0, 0x 예상 보낼 양이 V3보다 ① 5bps 적음 ② 20bps 적음 ③ 5bps 적고 V3 라우터 allowance가 V3 예상 보낼 양 이상·최대 지불량 미만
   * @when 견적이 success가 된다
   * @then ① 선택 V3, 주 버튼 swap 상태 ② 선택 0x, 주 버튼 approve 상태이고 승인 spender가 allowanceTarget ③ 선택 0x(우대 없음), 주 버튼 approve 상태
   */
  it(
    "[AC-010][AC-011] 우대 결과로 고른 경로의 승인 대상 allowance가 승인과 스왑 상태를 정한다",
    async () => {
      // 보내는 USDC, 받는 DAI. V3 500 티어 예상 보낼 양 1_000_000(최대 지불량 1_005_000).
      const v3AmountIn = 1_000_000n;
      const v3Maximum = expectedMaximum(v3AmountIn);
      const samples = [
        {
          label: "① 0x가 5bps 적게 보냄, V3 승인 충분",
          zeroxSell: v3AmountIn - (v3AmountIn * 5n) / 10_000n,
          routerAllowance: v3Maximum,
          source: "v3",
          state: "swap-ready",
        },
        {
          label: "② 0x가 20bps 적게 보냄, V3 승인 충분",
          zeroxSell: v3AmountIn - (v3AmountIn * 20n) / 10_000n,
          routerAllowance: v3Maximum,
          source: "0x",
          state: "approve-required",
        },
        {
          label: "③ 0x가 5bps 적게 보냄, V3 승인이 예상 보낼 양 이상·최대 지불량 미만",
          zeroxSell: v3AmountIn - (v3AmountIn * 5n) / 10_000n,
          routerAllowance: v3AmountIn + 2_000n,
          source: "0x",
          state: "approve-required",
        },
      ];
      // 전제: ③의 V3 승인이 예상 보낼 양 이상, 최대 지불량 미만이다.
      expect(samples[2]!.routerAllowance >= v3AmountIn).toBe(true);
      expect(samples[2]!.routerAllowance < v3Maximum).toBe(true);

      for (const [index, sample] of samples.entries()) {
        const { label } = sample;
        if (index > 0) resetSample();
        // 지정 받는 DAI는 USD가 보내는 USDC(1 USDC 안팎)보다 충분히 커서 0x 가격 영향이 음수(`normal`)인 정수 DAI다.
        const daiPrice = expectedStubUsdPrice(rpc.usdPriceRule(), {
          chainId: mainnet.id,
          token: DAI,
          decimals: 18,
        });
        if (daiPrice.status !== "success") throw new Error("전제: DAI 단가가 있다");
        const wholeDai =
          (10_000_000n * daiPrice.price.denominator) / (daiPrice.price.numerator * 10n ** 18n) + 1n;
        const s = await renderConnectedApp({
          v3: v3ExactOutRule(v3AmountIn),
          zerox: zeroxExactOut({
            sellAmount: sample.zeroxSell,
            maxSellAmount: sample.zeroxSell + 1_000n,
          }),
          // V3 라우터 대상 allowance는 표본 값, 0x allowanceTarget 대상 allowance는 0이다.
          allowance: allowanceWhen({ spender: ROUTER, token: USDC }, sample.routerAllowance),
          balances: { [USDC]: 10n ** 12n },
        });
        await choosePair(USDC, DAI);
        await typeAmountOut(wholeDai.toString());
        await waitUntil(
          () => expect(selectedSource(s), label).toBe(sample.source),
          READY_TIMEOUT_MS,
        );
        await waitPrimary(sample.state, label);
        expect(selectedSource(s), label).toBe(sample.source);

        if (sample.source === "0x" && index === 1) {
          // 승인 spender는 선택 경로(0x)의 allowanceTarget이다.
          fireEvent.click(primaryButton());
          await waitUntil(() => expect(s.wallet.sent, label).toHaveLength(1), READY_TIMEOUT_MS);
          expect(s.wallet.sent[0]!.to?.toLowerCase(), `${label} approve to`).toBe(
            USDC.toLowerCase(),
          );
          const approve = decodeApproveCalldata(s.wallet.sent[0]!.data!);
          expect(approve.spender.toLowerCase(), `${label} spender`).toBe(
            STUB_ALLOWANCE_HOLDER.toLowerCase(),
          );
        }
      }
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );

  /**
   * @spec AC-026
   * @ac AC-026
   * @given ETH→WETH, 잔액 ① 지정 금액 이상 ② 미만
   * @when 받는 칸에 금액을 입력한다
   * @then 보내는 칸 값과 data-amount-in-raw가 지정 받는 금액(raw)과 같고 0x·quoter 요청이 없으며 quote-amount-in-maximum이 없고, 주 버튼이 ① wrap ② insufficient-balance다
   */
  it(
    "[AC-026] ETH→WETH exact-out은 견적 없이 wrap이다",
    async () => {
      const amount = "0.5";
      const amountRaw = 5n * 10n ** 17n;
      const samples = [
        { label: "① 잔액이 지정 금액 이상", balance: amountRaw, state: "wrap-ready" },
        {
          label: "② 잔액이 지정 금액 미만",
          balance: amountRaw - 1n,
          state: "insufficient-balance",
        },
      ];
      for (const [index, sample] of samples.entries()) {
        if (index > 0) resetSample();
        const s = await renderConnectedApp({
          zerox: zeroxExactOut({ sellAmount: amountRaw }),
          balances: { [ETH]: sample.balance },
        });
        await choosePair(ETH, WETH);
        await typeAmountOut(amount);
        await waitUntil(() => expect(quoteStatus(s), sample.label).toBe("wrap"), READY_TIMEOUT_MS);
        await waitPrimary(sample.state, sample.label);

        expect(amountInput("in").value, sample.label).toBe(amount);
        expect(amountInput("in").getAttribute("data-amount-in-raw"), sample.label).toBe(
          amountRaw.toString(),
        );
        expect(amountInput("out").getAttribute("data-amount-out-raw"), sample.label).toBe(
          amountRaw.toString(),
        );
        expect(rpc.zerox.requests(), `${sample.label} 0x 요청`).toHaveLength(0);
        expect(rpc.requests(match.kind("quote")), `${sample.label} quoter 요청`).toHaveLength(0);
        expect(sentExactOutputQuote(), `${sample.label} quoteExactOutputSingle 요청`).toBe(false);
        expect(screen.queryByTestId("quote-amount-in-maximum"), sample.label).toBeNull();
      }
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );
});
