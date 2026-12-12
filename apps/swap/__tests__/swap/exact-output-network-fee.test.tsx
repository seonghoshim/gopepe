import { fireEvent, screen, within } from "@testing-library/react";
import { type Address, type Hex, decodeFunctionData, formatUnits, parseAbi } from "viem";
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
  type StubPrice,
  allowanceAlways,
  balancesWith,
  expectedStubUsdPrice,
  installBalanceRpcStub,
  matchExactOutputQuote,
  matchNetworkFee,
  networkFeeRuleWith,
  parityQuoteRule,
  sameAddress,
  stubUsdMicros,
} from "../support/rpc-balance-stub";
import { createStubEip1193, installWalletTransactions } from "../support/stub-eip1193";
import {
  TEST_ACCOUNT,
  advanceFakeTimeTo,
  clearCookies,
  createNoopWagmiStorage,
  renderAppHook,
  settlePendingWork,
  stubConnector,
  waitUntil,
  yieldToPendingWork,
} from "../support/wagmi-harness";
import { type ZeroxResponder, zeroxReply } from "../support/zerox-stub";

// exact-output 통합 테스트: 받는 금액 지정(exact-out)의 네트워크 수수료(AC-017 비율, AC-025, F10 DoD-35·36 대응).
// 앱 전체(실제 wagmi·Provider·화면)를 스텁 EIP-1193 지갑으로 Ethereum에 연결해 렌더링하고, 받는 칸 amount-input에 입력한다.
// 판정은 network-fee[data-state·data-severity·data-fee-wei], network-fee-eth-shortage 유무, RPC 스텁의 `eth_estimateGas` 기록
// (params를 테스트 쪽 ABI 리터럴로 디코드)으로 한다. 문구는 판정하지 않는다.
// mock 경계: 스텁 EIP-1193 지갑, 전역 fetch URL 라우팅 스텁(RPC 프록시: 잔액·allowance·견적·단가·수수료, 0x 프록시 응답),
// 주기 타이머(setInterval)와 시계(Date)만 가짜로 둔 가짜 타이머. vi.mock은 쓰지 않는다.
// 데이터 격리: 테스트(표본)마다 config·RPC 스텁(0x 스텁 포함)·지갑 스텁·QueryClient를 새로 만들고 clearCookies를 부른다.
// 기대 주소는 제품 config를 쓰지 않고 리터럴로 적고, 기대 USD·등급은 제품 함수를 쓰지 않는 테스트 쪽 계산이다.

const CASE_TIMEOUT_MS = 90_000;
const READY_TIMEOUT_MS = 10_000;

// Ethereum 공식 주소(리터럴)
const ETH: Address = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const DAI: Address = "0x6B175474E89094C44Da98b954EedeAC495271d0F";

const MAX_UINT256 = 2n ** 256n - 1n;
// Ethereum SwapRouter02(F5 §4.1 리터럴)
const ROUTER: Address = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
// 슬리피지 초기값(bps)
const SLIPPAGE_BPS = 50n;
// 견적 15초 주기, 입력 반영 대기 300ms(F3 리터럴)
const QUOTE_REFETCH_MS = 15_000;
const QUOTE_DEBOUNCE_MS = 300;

// 수수료 규칙: 모든 추정 gas가 FLAT_GAS, 가스 가격이 FEE_GAS_PRICE(feeWei 고정)
const FLAT_GAS = 100_000n;
const FEE_GAS_PRICE = 10n ** 9n;
const FEE_WEI = FLAT_GAS * FEE_GAS_PRICE;

// 스펙 F10 §4.3 NETWORK_FEE_WARNING_BPS(리터럴)
const WARNING_BPS = 500n;
const BPS = 10_000n;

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

function primaryState(): string | null {
  return screen.getByTestId("primary-button").getAttribute("data-state");
}

function feeAttr(name: string): string | null {
  return screen.queryByTestId("network-fee")?.getAttribute(name) ?? null;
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

type Scenario = { probe: () => ReturnType<typeof useProbe> };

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
  rpc.setNetworkFeeRule(
    networkFeeRuleWith({
      estimateGas: () => ({ status: "ok", gas: FLAT_GAS }),
      gasPrice: () => FEE_GAS_PRICE,
    }),
  );
  if (zerox) rpc.zerox.setDefault(zerox);
  if (allowance) rpc.setAllowances(allowance);
  if (balances) rpc.setBalances(balancesWith(balances));
  const stub = createStubEip1193({
    chainId: mainnet.id,
    accounts: [TEST_ACCOUNT],
    authorized: true,
    knownChainIds: [mainnet.id, base.id, arbitrum.id],
  });
  installWalletTransactions(stub);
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
  return { probe: () => view.result.current };
}

// ─── V3 받는 금액 지정 견적 규칙과 calldata 디코드(테스트 쪽) ───────────────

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

// SwapRouter02 테스트 쪽 ABI 리터럴(제품 config의 ABI를 쓰지 않는다)
const STUB_ROUTER_ABI = parseAbi([
  "function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)",
  "function exactOutputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountOut, uint256 amountInMaximum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountIn)",
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)",
  "function refundETH() payable",
  "function unwrapWETH9(uint256 amountMinimum, address recipient) payable",
]);

type RouterCall = { functionName: string; args: readonly unknown[] };

// `multicall(deadline, data)` 안의 호출을 순서대로 디코드한다. 바깥이 multicall이 아니면 throw한다.
function decodeRouterCalls(data: Hex | undefined): RouterCall[] {
  if (!data) throw new Error("calldata가 없다");
  const outer = decodeFunctionData({ abi: STUB_ROUTER_ABI, data });
  if (outer.functionName !== "multicall")
    throw new Error(`multicall이 아니다: ${outer.functionName}`);
  return outer.args[1].map((callData) => {
    const decoded = decodeFunctionData({ abi: STUB_ROUTER_ABI, data: callData });
    return { functionName: decoded.functionName, args: decoded.args ?? [] };
  });
}

function firstParams<T>(call: RouterCall | undefined, functionName: string, label?: string): T {
  expect(call?.functionName, label).toBe(functionName);
  return call!.args[0] as T;
}

function estimates() {
  return rpc.requests(matchNetworkFee.estimateGas());
}

function amountInMaximumRaw(): string | null {
  return (
    screen.queryByTestId("quote-amount-in-maximum")?.getAttribute("data-amount-in-maximum-raw") ??
    null
  );
}

function ethShortage(): boolean {
  return screen.queryByTestId("network-fee-eth-shortage") !== null;
}

// 스텁 단가 규칙이 낼 토큰 단가(테스트 쪽 계산)
function expectedPrice(token: Address, decimals: number): StubPrice {
  const expected = expectedStubUsdPrice(rpc.usdPriceRule(), {
    chainId: mainnet.id,
    token,
    decimals,
  });
  expect(expected.status, `${token} 단가`).toBe("success");
  if (expected.status !== "success") throw new Error("unreachable");
  return expected.price;
}

// F10 DoD-22·23의 USD 비교 등급(테스트 쪽 계산): 수수료 USD / 금액 USD ≥ 500bps이면 warning
function severityFor(feeUsdMicros: bigint, amountUsdMicros: bigint): "warning" | "normal" {
  return feeUsdMicros * BPS >= amountUsdMicros * WARNING_BPS ? "warning" : "normal";
}

describe("받는 금액 지정 네트워크 수수료 — 실제 보낼 트랜잭션으로 추정하고 예상 보낼 양 기준으로 등급을 매긴다", () => {
  /**
   * @spec AC-025
   * @ac AC-025
   * @given ETH→USDC exact-out V3 선택
   * @when 네트워크 수수료가 표시된다
   * @then eth_estimateGas 요청의 data가 exactOutputSingle+refundETH multicall이고 value가 최대 지불량이다
   */
  it(
    "[AC-025] 수수료 추정 eth_estimateGas는 실제 보낼 exact-out 트랜잭션으로 요청한다",
    async () => {
      // 보내는 ETH, 받는 USDC 1(지정 금액 1_000_000), V3 500 티어 보낼 양 900_000 wei. 0x는 503이라 V3가 선택된다.
      const amountIn = 900_000n;
      const maximum = expectedMaximum(amountIn);
      await renderConnectedApp({
        v3: v3ExactOutRule(amountIn),
        balances: { [ETH]: 10n ** 20n },
      });
      await chooseToken("out", USDC);
      await typeAmountOut("1");
      await waitPrimary("swap-ready");
      expect(amountInMaximumRaw()).toBe(maximum.toString());
      await waitUntil(() => {
        expect(feeAttr("data-state")).toBe("success");
        expect(feeAttr("data-kind")).toBe("swap");
      }, READY_TIMEOUT_MS);
      await settlePendingWork();

      const last = estimates().at(-1)?.estimateGas;
      if (!last) throw new Error("eth_estimateGas 요청이 없다");
      expect(last.to?.toLowerCase()).toBe(ROUTER.toLowerCase());
      expect(last.from?.toLowerCase()).toBe(TEST_ACCOUNT.toLowerCase());
      expect(last.value).toBe(maximum);
      const calls = decodeRouterCalls(last.data);
      expect(calls.map((call) => call.functionName)).toEqual(["exactOutputSingle", "refundETH"]);
      const params = firstParams<{
        tokenIn: Address;
        tokenOut: Address;
        amountOut: bigint;
        amountInMaximum: bigint;
      }>(calls[0], "exactOutputSingle");
      expect(params.tokenIn.toLowerCase()).toBe(WETH.toLowerCase());
      expect(params.tokenOut.toLowerCase()).toBe(USDC.toLowerCase());
      expect(params.amountOut).toBe(1_000_000n);
      expect(params.amountInMaximum).toBe(maximum);
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-017
   * @ac AC-017
   * @given exact-out, 수수료 USD 고정, 예상 보낼 양 USD와 지정 받는 금액 USD가 F10 등급 경계의 서로 다른 쪽에 놓이는 표본(가격 영향 큼)
   * @when 네트워크 수수료가 표시된다
   * @then network-fee[data-severity]가 예상 보낼 양 USD로 계산한 등급이고 지정 받는 금액 USD로 계산했을 등급과 다르다
   */
  it(
    "[AC-017] 수수료 등급 비율의 분모는 예상 보낼 양이다",
    async () => {
      // 표본: 보내는 USDC(단가 정확히 1, raw = USD micros), 받는 DAI, 0x 선택(V3 경로 없음).
      // 수수료 USD는 FEE_WEI × ETH 단가로 고정이다. 예상 보낼 양 USD는 수수료 USD의 10배(1000bps → warning),
      // 지정 받는 금액 USD는 수수료 USD의 100배 이상(100bps 이하 → normal)이라 두 금액이 등급 경계의 서로 다른 쪽이다.
      // 받는 USD가 보내는 USD보다 커서 가격 영향은 음수(`normal`)이고 주 버튼을 막지 않는다.
      const feeUsdMicros = stubUsdMicros(FEE_WEI, expectedPrice(ETH, 18));
      // 전제: 수수료 USD가 양수다.
      expect(feeUsdMicros > 0n).toBe(true);
      const sellAmount = feeUsdMicros * 10n;
      const daiPrice = expectedPrice(DAI, 18);
      // 지정 받는 금액(DAI raw): USD가 수수료 USD의 100배 이상이 되도록 정수 DAI로 올린다.
      const wholeDai =
        (feeUsdMicros * 100n * daiPrice.denominator) / (daiPrice.numerator * 10n ** 18n) + 1n;
      const amountOutRaw = wholeDai * 10n ** 18n;
      const amountOutUsdMicros = stubUsdMicros(amountOutRaw, daiPrice);

      const bySent = severityFor(feeUsdMicros, sellAmount);
      const byReceived = severityFor(feeUsdMicros, amountOutUsdMicros);
      // 전제: 두 금액으로 계산한 등급이 다르다.
      expect(bySent).toBe("warning");
      expect(byReceived).toBe("normal");

      const s = await renderConnectedApp({
        zerox: zeroxReply.liquidity({ sellAmount, maxSellAmount: sellAmount + 1n }),
        allowance: allowanceAlways(MAX_UINT256),
        balances: { [USDC]: sellAmount * 100n },
      });
      await chooseToken("in", USDC);
      await chooseToken("out", DAI);
      await typeAmountOut(formatUnits(amountOutRaw, 18));
      await waitPrimary("swap-ready");
      // 전제: 0x 견적의 예상 보낼 양이 표본 값이다.
      const quote = s.probe().quote;
      expect(quote.status).toBe("success");
      if (quote.status === "success") expect(quote.quote.source).toBe("0x");
      expect(amountInput("in").getAttribute("data-amount-in-raw")).toBe(sellAmount.toString());

      await waitUntil(() => {
        expect(feeAttr("data-state")).toBe("success");
        expect(feeAttr("data-usd-micros")).toBe(feeUsdMicros.toString());
      }, READY_TIMEOUT_MS);
      await settlePendingWork();
      expect(feeAttr("data-fee-wei")).toBe(FEE_WEI.toString());
      expect(feeAttr("data-severity")).toBe(bySent);
      expect(feeAttr("data-severity")).not.toBe(byReceived);
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-025 AC-029
   * @ac AC-025 AC-029
   * @given 연결 ETH→USDC exact-out V3 선택 success, 가짜 타이머, ETH 잔액이 feeWei + 이전 최대 지불량 이상이고 feeWei + 다음 최대 지불량 미만
   * @when 15초 갱신 견적이 amountIn만 키워 최대 지불량만 바뀐다(F10 DoD-35 대응)
   * @then eth_estimateGas 요청 수가 갱신 전과 같고 network-fee-eth-shortage가 갱신 전에는 없고 갱신 뒤에는 있다
   */
  it(
    "[AC-025][AC-029] 최대 지불량만 바뀐 갱신은 다시 추정하지 않고 ETH 부족은 새 valueWei로 판정한다",
    async () => {
      // 주기 타이머와 시계만 가짜로 둔다. 입력 반영 대기(setTimeout)는 실제 시간으로 흐른다.
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
      // 보내는 ETH, 받는 USDC 1. 갱신 전 V3 보낼 양 900_000(최대 지불량 904_500), 갱신 뒤 1_000_000(최대 지불량 1_005_000).
      const before = expectedMaximum(900_000n);
      const after = expectedMaximum(1_000_000n);
      const ethBalance = FEE_WEI + 950_000n;
      // 전제: ETH 잔액이 feeWei + 이전 최대 지불량 이상, feeWei + 다음 최대 지불량 미만이다.
      expect(ethBalance >= FEE_WEI + before && ethBalance < FEE_WEI + after).toBe(true);
      await renderConnectedApp({
        v3: v3ExactOutRule(900_000n),
        balances: { [ETH]: ethBalance },
      });
      await chooseToken("out", USDC);
      await typeAmountOut("1");
      await waitPrimary("swap-ready");
      expect(amountInMaximumRaw()).toBe(before.toString());
      await waitUntil(() => {
        expect(feeAttr("data-state")).toBe("success");
        expect(feeAttr("data-fee-wei")).toBe(FEE_WEI.toString());
      }, READY_TIMEOUT_MS);
      await settlePendingWork();
      expect(ethShortage(), "갱신 전 ETH 부족").toBe(false);
      const estimatesBefore = estimates().length;
      expect(estimatesBefore, "전제: 추정 요청").toBeGreaterThan(0);

      // 15초 갱신 견적이 보낼 양만 키운다(같은 티어, 지정 금액 그대로).
      rpc.setExactOutputQuoteRule(v3ExactOutRule(1_000_000n));
      const lastQuoteAt = rpc.requests(matchExactOutputQuote.input()).at(-1)!.at;
      await advanceFakeTimeTo(lastQuoteAt + QUOTE_REFETCH_MS);
      await waitUntil(() => expect(amountInMaximumRaw()).toBe(after.toString()), READY_TIMEOUT_MS);
      await settlePendingWork();
      // 추정 요청이 나갈 수 있는 구간: 대기 중인 비동기 작업 정리 + 견적 입력 반영 대기(300ms)보다 긴 실제 시간
      await yieldToPendingWork(QUOTE_DEBOUNCE_MS + 200);
      await settlePendingWork();

      expect(estimates().length, "갱신 뒤 추정 요청 수").toBe(estimatesBefore);
      await waitUntil(() => expect(ethShortage(), "갱신 뒤 ETH 부족").toBe(true), READY_TIMEOUT_MS);
      expect(estimates().length, "갱신 뒤 추정 요청 수").toBe(estimatesBefore);
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-025
   * @ac AC-025
   * @given 연결 ERC-20 보내기 exact-out V3 선택 success, 수수료 추정 1회 완료
   * @when ① 받는 칸 지정 금액을 바꾼다 ② 보내는 칸에 입력해 exact-in으로 바꾼다(F10 DoD-36 대응)
   * @then 각 변경 뒤 eth_estimateGas가 새로 1회 나가고 그 data가 새 지정 금액의 exactOutputSingle(①) 또는 exactInputSingle(②)이다
   */
  it(
    "[AC-025] 지정 금액이나 지정 방향이 바뀌면 다시 추정한다",
    async () => {
      // 보내는 USDC(라우터 allowance 충분), 받는 DAI. V3 500 티어 보낼 양 990_000. 보내는 금액 지정 견적은 parity 규칙이다.
      rpc.setQuoteRule(parityQuoteRule);
      await renderConnectedApp({
        v3: v3ExactOutRule(990_000n),
        allowance: allowanceAlways(MAX_UINT256),
        balances: { [USDC]: 10n ** 12n },
      });
      await chooseToken("in", USDC);
      await chooseToken("out", DAI);
      await typeAmountOut("1");
      await waitPrimary("swap-ready");
      await waitUntil(() => {
        expect(feeAttr("data-state")).toBe("success");
        expect(estimates().length).toBeGreaterThan(0);
      }, READY_TIMEOUT_MS);
      await settlePendingWork();

      // ① 받는 칸 지정 금액을 바꾼다.
      const countBeforeAmount = estimates().length;
      await typeAmountOut("2");
      await waitUntil(() => {
        expect(estimates().length).toBeGreaterThan(countBeforeAmount);
        expect(feeAttr("data-state")).toBe("success");
      }, READY_TIMEOUT_MS);
      await settlePendingWork();
      expect(estimates().length, "① 새 추정 수").toBe(countBeforeAmount + 1);
      const amountCalls = decodeRouterCalls(estimates().at(-1)!.estimateGas!.data);
      expect(amountCalls).toHaveLength(1);
      const outParams = firstParams<{ amountOut: bigint; amountInMaximum: bigint }>(
        amountCalls[0],
        "exactOutputSingle",
        "①",
      );
      expect(outParams.amountOut).toBe(2n * 10n ** 18n);
      expect(outParams.amountInMaximum).toBe(expectedMaximum(990_000n));

      // ② 보내는 칸에 입력해 exact-in으로 바꾼다.
      const countBeforeDirection = estimates().length;
      fireEvent.change(amountInput("in"), { target: { value: "1" } });
      await waitUntil(() => {
        expect(amountInput("in").value).toBe("1");
        expect(field("in").getAttribute("data-specified")).toBe("true");
      });
      await waitPrimary("swap-ready", "②");
      await waitUntil(() => {
        expect(estimates().length).toBeGreaterThan(countBeforeDirection);
        expect(feeAttr("data-state")).toBe("success");
      }, READY_TIMEOUT_MS);
      await settlePendingWork();
      expect(estimates().length, "② 새 추정 수").toBe(countBeforeDirection + 1);
      const directionCalls = decodeRouterCalls(estimates().at(-1)!.estimateGas!.data);
      expect(directionCalls).toHaveLength(1);
      const inParams = firstParams<{ amountIn: bigint }>(
        directionCalls[0],
        "exactInputSingle",
        "②",
      );
      expect(inParams.amountIn).toBe(1_000_000n);
    },
    CASE_TIMEOUT_MS,
  );
});
