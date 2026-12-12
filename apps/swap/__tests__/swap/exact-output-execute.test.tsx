import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { type Address, type Hex, decodeFunctionData, hexToBigInt, parseAbi } from "viem";
import { arbitrum, base, mainnet } from "viem/chains";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getConnection } from "wagmi/actions";

import { createWagmiConfig } from "@/config/wagmi";
import { useSwapExecution } from "@/providers/swap-execution-provider";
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
  installBalanceRpcStub,
  makeReceiptRule,
  matchExactOutputQuote,
  matchReceipt,
  sameAddress,
} from "../support/rpc-balance-stub";
import {
  SEND_TRANSACTION_METHODS,
  type StubEip1193,
  type WalletCallsControl,
  type WalletTransactionControl,
  atomicCapabilities,
  createStubEip1193,
  installWalletCalls,
  installWalletTransactions,
} from "../support/stub-eip1193";
import {
  STUB_WETH_ABI,
  TEST_ACCOUNT,
  advanceFakeTimeTo,
  clearCookies,
  createNoopWagmiStorage,
  decodeApproveCalldata,
  renderAppHook,
  requestsSince,
  settlePendingWork,
  stubConnector,
  waitUntil,
} from "../support/wagmi-harness";
import {
  STUB_ALLOWANCE_HOLDER,
  type ZeroxLiquidityOptions,
  type ZeroxRequest,
  type ZeroxResponder,
  type ZeroxTransaction,
  matchZerox,
  zeroxLiquidityBody,
  zeroxReply,
} from "../support/zerox-stub";

// exact-output 통합 테스트: 받는 금액 지정(exact-out) 실행(AC-007·020~026, EC-06·07·08).
// 앱 전체(실제 wagmi·Provider·화면)를 스텁 EIP-1193 지갑으로 Ethereum에 연결해 렌더링하고, 받는 칸 amount-input에 입력한 뒤 주 버튼을 누른다.
// 판정은 스텁 지갑의 요청 기록(`eth_sendTransaction`·`wallet_sendCalls` params)을 테스트 쪽 ABI 리터럴로 디코드한 값,
// tx-status[data-status]·tx-link[href], token-field[data-specified], amount-input 값으로 한다. 문구는 판정하지 않는다.
// mock 경계: 스텁 EIP-1193 지갑(전송 해시 응답·붙잡기, 배치 지원·상태), 전역 fetch URL 라우팅 스텁(RPC 프록시: 잔액·allowance·견적·
// 단가·수수료·영수증, 0x 프록시 응답), window `focus` 이벤트. vi.mock은 쓰지 않는다.
// 데이터 격리: 테스트(표본)마다 config·RPC 스텁(0x 스텁 포함)·지갑 스텁·QueryClient를 새로 만들고 clearCookies를 부른다.
// 기대 주소는 제품 config를 쓰지 않고 리터럴로 적는다. 기대 0x transaction은 스텁이 받은 요청과 응답 옵션으로
// 지원 파일의 `zeroxLiquidityBody`가 만드는 본문(스텁이 실제로 응답한 값)에서 꺼낸다.

const CASE_TIMEOUT_MS = 90_000;
const MULTI_SAMPLE_TIMEOUT_MS = 300_000;
const READY_TIMEOUT_MS = 10_000;

// Ethereum 공식 주소(리터럴)
const ETH: Address = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const DAI: Address = "0x6B175474E89094C44Da98b954EedeAC495271d0F";
// allowance 0 초기화 대상(F5 EC-12)
const USDT: Address = "0xdAC17F958D2ee523a2206206994597C13D831ec7";

const MAX_UINT256 = 2n ** 256n - 1n;
// Ethereum SwapRouter02(F5 §4.1 리터럴)
const ROUTER: Address = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";
// Uniswap swap-router-contracts `Constants.ADDRESS_THIS`(라우터 자신을 뜻하는 recipient, 리터럴)
const ADDRESS_THIS: Address = "0x0000000000000000000000000000000000000002";
// 슬리피지 초기값(bps)
const SLIPPAGE_BPS = 50n;
// 견적 15초 주기(F3 리터럴)
const QUOTE_REFETCH_MS = 15_000;
// ETH 보내기 0x 표본의 지정 받는 USDC. 예상 보낼 ETH(10^12 wei 안팎)보다 받는 USD가 훨씬 커서 0x 가격 영향이 음수(`normal`)다.
const ETH_SAMPLE_USDC_OUT = "1000000000";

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

function clickPrimary() {
  fireEvent.click(primaryButton());
}

function txStatus(): HTMLElement | null {
  return screen.queryByTestId("tx-status");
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

function focusWindow() {
  act(() => {
    window.dispatchEvent(new FocusEvent("focus"));
  });
}

async function waitPrimary(state: string, label?: string) {
  await waitUntil(() => expect(primaryState(), label).toBe(state), READY_TIMEOUT_MS);
  await settlePendingWork();
  expect(primaryState(), label).toBe(state);
}

function expectSameAddress(actual: string | undefined, expected: Address, label?: string) {
  expect(actual?.toLowerCase(), label).toBe(expected.toLowerCase());
}

function hexValue(value: Hex | undefined): bigint {
  return value === undefined ? 0n : hexToBigInt(value);
}

// ─── 렌더 ─────────────────────────────────────────────────────────

function useProbe() {
  return { execution: useSwapExecution(), quote: useSwapQuote() };
}

type Scenario = {
  stub: StubEip1193;
  wallet: WalletTransactionControl;
  calls: WalletCallsControl;
  probe: () => ReturnType<typeof useProbe>;
};

type AppSetup = {
  // V3 받는 금액 지정 견적 규칙(생략하면 스텁 기본값: 모든 티어 revert → V3 no-route)
  v3?: ExactOutputQuoteRule;
  zerox?: ZeroxResponder;
  allowance?: AllowanceFn;
  balances?: Readonly<Record<string, bigint>>;
  // 원자 배치를 지원하는 지갑이면 참(기본 거짓: wallet_getCapabilities 미지원)
  batch?: boolean;
};

// 스텁 EIP-1193 지갑으로 Ethereum에 연결된 앱을 렌더링한다(보내는 칸 기본값은 ETH). `eth_sendTransaction`은 해시로 응답한다.
async function renderConnectedApp({
  v3,
  zerox,
  allowance,
  balances,
  batch = false,
}: AppSetup): Promise<Scenario> {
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
  const calls = installWalletCalls(stub);
  if (batch) calls.capabilities.reply(atomicCapabilities({ [mainnet.id]: "supported" }));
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
  return { stub, wallet, calls, probe: () => view.result.current };
}

// 페어를 고르고 받는 칸에 금액을 입력한 뒤 주 버튼이 `state`가 될 때까지 기다린다.
async function enterExactOut(tokenIn: Address, tokenOut: Address, amount: string, state: string) {
  if (!sameAddress(tokenIn, ETH)) await chooseToken("in", tokenIn);
  await chooseToken("out", tokenOut);
  await typeAmountOut(amount);
  await waitPrimary(state);
}

function sendCount(stub: StubEip1193): number {
  return requestsSince(stub, 0, SEND_TRANSACTION_METHODS).length;
}

function expectZeroxSelected(s: Scenario, label?: string) {
  const quote = s.probe().quote;
  expect(quote.status, label).toBe("success");
  if (quote.status === "success") expect(quote.quote.source, label).toBe("0x");
}

// 응답에 성공한 마지막 0x `/quote` 요청
function lastOkQuoteRequest(): ZeroxRequest {
  const last = rpc.zerox
    .requests(matchZerox.endpoint("quote"))
    .filter((request) => request.status === "ok")
    .at(-1);
  if (!last) throw new Error("응답한 0x quote 요청이 없다");
  return last;
}

// 스텁이 그 요청에 응답한 `transaction`
function respondedTransaction(
  request: ZeroxRequest,
  options: ZeroxLiquidityOptions,
): ZeroxTransaction {
  const transaction = zeroxLiquidityBody(request, options).transaction;
  if (!transaction) throw new Error("응답에 transaction이 없다");
  return transaction as ZeroxTransaction;
}

function expectSentEquals(
  sent: { to: Address | undefined; data: Hex | undefined; value: Hex | undefined },
  expected: ZeroxTransaction,
  label?: string,
) {
  expect(sent.to?.toLowerCase(), `${label} to`).toBe(expected.to.toLowerCase());
  expect(sent.data?.toLowerCase(), `${label} data`).toBe(expected.data.toLowerCase());
  expect(hexValue(sent.value), `${label} value`).toBe(BigInt(expected.value));
}

// 영수증 응답(`eth_getTransactionReceipt` 성공 응답)이 새로 1건 이상 끝나기를 기다린다.
async function waitForReceiptResponses(fromCount: number) {
  await waitUntil(
    () =>
      expect(
        rpc
          .requests(matchReceipt.method("eth_getTransactionReceipt"))
          .slice(fromCount)
          .some((request) => request.status === "ok"),
      ).toBe(true),
    READY_TIMEOUT_MS,
  );
}

function receiptCount(): number {
  return rpc.requests(matchReceipt.method("eth_getTransactionReceipt")).length;
}

// 두 금액 칸이 비고 지정 방향이 보내는 칸(exact-in)이다.
function expectClearedToExactIn(label: string) {
  expect(amountInput("in").value, `${label} 보내는 칸`).toBe("");
  expect(amountInput("out").value, `${label} 받는 칸`).toBe("");
  expect(field("in").getAttribute("data-specified"), `${label} in`).toBe("true");
  expect(field("out").getAttribute("data-specified"), `${label} out`).toBe("false");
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

type ExactOutputSingleParams = {
  tokenIn: Address;
  tokenOut: Address;
  fee: number;
  recipient: Address;
  amountOut: bigint;
  amountInMaximum: bigint;
  sqrtPriceLimitX96: bigint;
};

// `multicall(deadline, data)`와 안의 호출을 순서대로 디코드한다. 바깥이 multicall이 아니면 throw한다.
function decodeRouterMulticall(data: Hex): { deadline: bigint; calls: RouterCall[] } {
  const outer = decodeFunctionData({ abi: STUB_ROUTER_ABI, data });
  if (outer.functionName !== "multicall")
    throw new Error(`multicall이 아니다: ${outer.functionName}`);
  const [deadline, inner] = outer.args;
  const calls = inner.map((callData) => {
    const decoded = decodeFunctionData({ abi: STUB_ROUTER_ABI, data: callData });
    return { functionName: decoded.functionName, args: decoded.args ?? [] };
  });
  return { deadline, calls };
}

function exactOutputParams(call: RouterCall | undefined, label?: string): ExactOutputSingleParams {
  expect(call?.functionName, label).toBe("exactOutputSingle");
  return call!.args[0] as ExactOutputSingleParams;
}

function amountInMaximumRaw(): string | null {
  return (
    screen.queryByTestId("quote-amount-in-maximum")?.getAttribute("data-amount-in-maximum-raw") ??
    null
  );
}

function expectV3Selected(s: Scenario, label?: string) {
  const quote = s.probe().quote;
  expect(quote.status, label).toBe("success");
  // V3 견적의 `source`는 없거나 "v3"다(zerox-quote §4.3).
  if (quote.status === "success") expect(quote.quote.source ?? "v3", label).toBe("v3");
}

describe("받는 금액 지정 실행 — 클릭한 견적의 지정 금액과 최대 지불량을 그대로 보낸다", () => {
  /**
   * @spec AC-021
   * @ac AC-021
   * @given ERC-20 보내기, V3 선택, allowance 충분
   * @when 주 버튼을 누른다
   * @then 보낸 트랜잭션 data를 decode하면 exactOutputSingle의 amountOut이 지정 금액, amountInMaximum이 quote-amount-in-maximum raw다
   */
  it(
    "[AC-021] V3 exact-out 스왑은 exactOutputSingle을 보낸다",
    async () => {
      // 보내는 USDC, 받는 DAI 1(지정 금액 10^18), V3 500 티어 보낼 양 990_000. 0x는 503(키 없음)이라 V3가 선택된다.
      const amountIn = 990_000n;
      const amountOut = 10n ** 18n;
      const s = await renderConnectedApp({
        v3: v3ExactOutRule(amountIn),
        allowance: allowanceAlways(MAX_UINT256),
        balances: { [USDC]: 10n ** 12n },
      });
      await enterExactOut(USDC, DAI, "1", "swap-ready");
      expectV3Selected(s);
      const maximumAtClick = amountInMaximumRaw();
      // 전제: 표시한 최대 지불량이 테스트 쪽 식과 같다.
      expect(maximumAtClick).toBe(expectedMaximum(amountIn).toString());

      clickPrimary();
      await waitUntil(() => expect(s.wallet.sent).toHaveLength(1), READY_TIMEOUT_MS);
      const sent = s.wallet.sent[0]!;
      expectSameAddress(sent.to, ROUTER, "to");
      expect(hexValue(sent.value)).toBe(0n);
      const { calls } = decodeRouterMulticall(sent.data!);
      expect(calls).toHaveLength(1);
      const params = exactOutputParams(calls[0]);
      expectSameAddress(params.tokenIn, USDC, "tokenIn");
      expectSameAddress(params.tokenOut, DAI, "tokenOut");
      expect(params.fee).toBe(500);
      expectSameAddress(params.recipient, TEST_ACCOUNT, "recipient");
      expect(params.amountOut).toBe(amountOut);
      expect(params.amountInMaximum.toString()).toBe(maximumAtClick);
      expect(params.sqrtPriceLimitX96).toBe(0n);
      await waitUntil(() => expect(s.probe().execution.phase).toBe("idle"), READY_TIMEOUT_MS);
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-022
   * @ac AC-022
   * @given ETH→USDC exact-out V3 선택
   * @when 주 버튼을 누른다
   * @then 보낸 트랜잭션 value가 최대 지불량이고 multicall 내부 마지막 호출이 refundETH다
   */
  it(
    "[AC-022] ETH 보내기 V3는 value가 최대 지불량이고 refundETH를 붙인다",
    async () => {
      // 보내는 ETH, 받는 USDC 1(지정 금액 1_000_000), V3 500 티어 보낼 양 900_000 wei
      const amountIn = 900_000n;
      const s = await renderConnectedApp({
        v3: v3ExactOutRule(amountIn),
        balances: { [ETH]: 10n ** 20n },
      });
      await enterExactOut(ETH, USDC, "1", "swap-ready");
      expectV3Selected(s);
      const maximum = expectedMaximum(amountIn);
      expect(amountInMaximumRaw()).toBe(maximum.toString());

      clickPrimary();
      await waitUntil(() => expect(s.wallet.sent).toHaveLength(1), READY_TIMEOUT_MS);
      const sent = s.wallet.sent[0]!;
      expectSameAddress(sent.to, ROUTER, "to");
      expect(hexValue(sent.value)).toBe(maximum);
      const { calls } = decodeRouterMulticall(sent.data!);
      expect(calls.map((call) => call.functionName)).toEqual(["exactOutputSingle", "refundETH"]);
      expect(calls.at(-1)?.functionName).toBe("refundETH");
      const params = exactOutputParams(calls[0]);
      expectSameAddress(params.tokenIn, WETH, "tokenIn");
      expectSameAddress(params.tokenOut, USDC, "tokenOut");
      expect(params.amountOut).toBe(1_000_000n);
      expect(params.amountInMaximum).toBe(maximum);
      await waitUntil(() => expect(s.probe().execution.phase).toBe("idle"), READY_TIMEOUT_MS);
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-023
   * @ac AC-023
   * @given USDC→ETH exact-out V3 선택
   * @when 주 버튼을 누른다
   * @then multicall 내부가 exactOutputSingle(recipient=라우터) 다음 unwrapWETH9(지정 금액, 계정)이다
   */
  it(
    "[AC-023] ETH 받기 V3는 unwrapWETH9를 붙인다",
    async () => {
      // 보내는 USDC, 받는 ETH 0.001(지정 금액 10^15 wei), V3 500 티어 보낼 양 9 × 10^14
      const amountIn = 9n * 10n ** 14n;
      const amountOut = 10n ** 15n;
      const s = await renderConnectedApp({
        v3: v3ExactOutRule(amountIn),
        allowance: allowanceAlways(MAX_UINT256),
        balances: { [USDC]: 10n ** 18n },
      });
      await enterExactOut(USDC, ETH, "0.001", "swap-ready");
      expectV3Selected(s);

      clickPrimary();
      await waitUntil(() => expect(s.wallet.sent).toHaveLength(1), READY_TIMEOUT_MS);
      const sent = s.wallet.sent[0]!;
      expectSameAddress(sent.to, ROUTER, "to");
      expect(hexValue(sent.value)).toBe(0n);
      const { calls } = decodeRouterMulticall(sent.data!);
      expect(calls.map((call) => call.functionName)).toEqual(["exactOutputSingle", "unwrapWETH9"]);
      const params = exactOutputParams(calls[0]);
      expectSameAddress(params.tokenIn, USDC, "tokenIn");
      expectSameAddress(params.tokenOut, WETH, "tokenOut");
      expectSameAddress(params.recipient, ADDRESS_THIS, "recipient(라우터)");
      expect(params.amountOut).toBe(amountOut);
      expect(params.amountInMaximum).toBe(expectedMaximum(amountIn));
      const [unwrapAmount, unwrapRecipient] = calls[1]!.args as readonly [bigint, Address];
      expect(unwrapAmount).toBe(amountOut);
      expectSameAddress(unwrapRecipient, TEST_ACCOUNT, "unwrap recipient");
      await waitUntil(() => expect(s.probe().execution.phase).toBe("idle"), READY_TIMEOUT_MS);
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-024 AC-020
   * @ac AC-024 AC-020
   * @given ERC-20 보내기, 0x 선택, allowance 부족
   * @when 승인 후 스왑을 누른다
   * @then approve spender가 allowanceTarget이고 금액이 maxUint256이며, 스왑 to·data·value가 /quote transaction과 같다
   */
  it(
    "[AC-024][AC-020] 0x 선택이면 클릭 시점 transaction을 그대로 보내고 승인 대상은 allowanceTarget이다",
    async () => {
      const options: ZeroxLiquidityOptions = { sellAmount: 1_000n, maxSellAmount: 1_100n };
      const s = await renderConnectedApp({
        zerox: zeroxReply.liquidity(options),
        allowance: allowanceAlways(0n),
        balances: { [USDC]: 10n ** 12n },
      });
      await enterExactOut(USDC, DAI, "1", "approve-required");
      expectZeroxSelected(s);

      // 승인(서명을 붙잡아 체결 전에 스텁 allowance를 바꾼다)
      const approveGate = s.wallet.hold();
      clickPrimary();
      await waitUntil(() => expect(approveGate.heldCount).toBe(1), READY_TIMEOUT_MS);
      expect(s.wallet.sent).toHaveLength(1);
      expectSameAddress(s.wallet.sent[0]!.to, USDC, "approve to");
      const approve = decodeApproveCalldata(s.wallet.sent[0]!.data!);
      expectSameAddress(approve.spender, STUB_ALLOWANCE_HOLDER, "approve spender");
      expect(approve.amount).toBe(MAX_UINT256);

      // 승인이 체결되면 allowanceTarget 대상 allowance가 최대값이다.
      rpc.setAllowances(
        allowanceWhen({ token: USDC, spender: STUB_ALLOWANCE_HOLDER }, MAX_UINT256),
      );
      approveGate.release();
      await waitPrimary("swap-ready", "승인 뒤");
      expectZeroxSelected(s, "승인 뒤");

      // 스왑: 클릭 시점 /quote transaction 그대로
      const atClick = respondedTransaction(lastOkQuoteRequest(), options);
      clickPrimary();
      await waitUntil(() => expect(s.wallet.sent).toHaveLength(2), READY_TIMEOUT_MS);
      expectSentEquals(s.wallet.sent[1]!, atClick, "swap");
      await waitUntil(() => expect(s.probe().execution.phase).toBe("idle"), READY_TIMEOUT_MS);
      expect(sendCount(s.stub)).toBe(2);
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-024 EC-08
   * @ac AC-024
   * @given ETH→USDC exact-out 0x 선택
   * @when 주 버튼을 누른다
   * @then 보낸 to·data·value가 /quote transaction과 같다
   */
  it(
    "[AC-024] ETH 보내기 0x는 refundETH를 붙이지 않고 transaction을 그대로 보낸다",
    async () => {
      // transaction.value는 예상 보낼 양보다 큰 최대 지불량이다(0x가 남은 ETH를 같은 트랜잭션에서 돌려준다).
      const options: ZeroxLiquidityOptions = {
        sellAmount: 10n ** 12n,
        maxSellAmount: 11n * 10n ** 11n,
        transaction: { value: (11n * 10n ** 11n).toString() },
      };
      const s = await renderConnectedApp({
        zerox: zeroxReply.liquidity(options),
        balances: { [ETH]: 10n ** 20n },
      });
      await enterExactOut(ETH, USDC, ETH_SAMPLE_USDC_OUT, "swap-ready");
      expectZeroxSelected(s);
      const atClick = respondedTransaction(lastOkQuoteRequest(), options);

      clickPrimary();
      await waitUntil(() => expect(s.wallet.sent).toHaveLength(1), READY_TIMEOUT_MS);
      // to·data·value가 응답 그대로다. data가 바이트 단위로 같으므로 앱이 덧붙인 호출(refundETH 등)이 없다.
      expectSentEquals(s.wallet.sent[0]!, atClick, "ETH 0x swap");
      await waitUntil(() => expect(s.probe().execution.phase).toBe("idle"), READY_TIMEOUT_MS);
      expect(sendCount(s.stub)).toBe(1);
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-020
   * @ac AC-020
   * @given 0 초기화 대상 토큰, 기존 allowance가 예상 보낼 양 이상·최대 지불량 미만
   * @when 승인을 진행한다
   * @then approve(0) 다음 approve(maxUint256)을 보낸다
   */
  it(
    "[AC-020] 0 초기화 대상 토큰은 최대 지불량 기준으로 0 초기화 후 승인한다",
    async () => {
      const sellAmount = 1_000n;
      const maxSellAmount = 1_100n;
      const existing = 1_050n;
      // 전제: 기존 allowance가 예상 보낼 양 이상, 최대 지불량 미만이다.
      expect(existing >= sellAmount && existing < maxSellAmount).toBe(true);
      const s = await renderConnectedApp({
        zerox: zeroxReply.liquidity({ sellAmount, maxSellAmount }),
        allowance: allowanceWhen({ token: USDT, spender: STUB_ALLOWANCE_HOLDER }, existing),
        balances: { [USDT]: 10n ** 12n },
      });
      await enterExactOut(USDT, DAI, "1", "approve-required");
      expectZeroxSelected(s);

      const sendGate = s.wallet.hold();
      clickPrimary();
      await waitUntil(() => expect(sendGate.heldCount).toBe(1), READY_TIMEOUT_MS);
      expect(s.wallet.sent).toHaveLength(1);
      expectSameAddress(s.wallet.sent[0]!.to, USDT, "첫 승인 to");
      const first = decodeApproveCalldata(s.wallet.sent[0]!.data!);
      expectSameAddress(first.spender, STUB_ALLOWANCE_HOLDER, "첫 승인 spender");
      expect(first.amount).toBe(0n);

      // approve(0)이 체결되면 allowance는 0이다.
      rpc.setAllowances(allowanceWhen({ token: USDT, spender: STUB_ALLOWANCE_HOLDER }, 0n));
      const before = receiptCount();
      sendGate.release();
      await waitForReceiptResponses(before);
      await waitUntil(() => {
        expect(s.probe().execution.phase).toBe("idle");
        expect(primaryState()).toBe("approve-required");
      }, READY_TIMEOUT_MS);
      await settlePendingWork(10);
      expect(primaryState()).toBe("approve-required");

      clickPrimary();
      await waitUntil(() => expect(s.wallet.sent).toHaveLength(2), READY_TIMEOUT_MS);
      expectSameAddress(s.wallet.sent[1]!.to, USDT, "다음 승인 to");
      const second = decodeApproveCalldata(s.wallet.sent[1]!.data!);
      expectSameAddress(second.spender, STUB_ALLOWANCE_HOLDER, "다음 승인 spender");
      expect(second.amount).toBe(MAX_UINT256);
      await waitUntil(() => expect(s.probe().execution.phase).toBe("idle"), READY_TIMEOUT_MS);
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-025
   * @ac AC-025
   * @given batch 지원 지갑, allowance 부족, V3 선택
   * @when 주 버튼을 누른다
   * @then wallet_sendCalls calls가 approve·multicall(exactOutputSingle) 순서다
   */
  it(
    "[AC-025] 원자 배치 지원 지갑은 exact-out 호출을 한 배치로 보낸다",
    async () => {
      const amountIn = 990_000n;
      const s = await renderConnectedApp({
        v3: v3ExactOutRule(amountIn),
        allowance: allowanceAlways(0n),
        balances: { [USDC]: 10n ** 12n },
        batch: true,
      });
      await enterExactOut(USDC, DAI, "1", "batch-ready");
      expectV3Selected(s);
      const maximum = expectedMaximum(amountIn);

      clickPrimary();
      await waitUntil(() => expect(s.calls.sendCalls.sent).toHaveLength(1), READY_TIMEOUT_MS);
      expect(sendCount(s.stub)).toBe(0);
      const { calls } = s.calls.sendCalls.sent[0]!;
      expect(calls).toHaveLength(2);
      // 1번째: USDC approve(SwapRouter02, maxUint256)
      expectSameAddress(calls[0]!.to, USDC, "approve to");
      const approve = decodeApproveCalldata(calls[0]!.data!);
      expectSameAddress(approve.spender, ROUTER, "approve spender");
      expect(approve.amount).toBe(MAX_UINT256);
      // 2번째: SwapRouter02 multicall(exactOutputSingle)
      expectSameAddress(calls[1]!.to, ROUTER, "swap to");
      expect(hexValue(calls[1]!.value)).toBe(0n);
      const decoded = decodeRouterMulticall(calls[1]!.data!);
      expect(decoded.calls).toHaveLength(1);
      const params = exactOutputParams(decoded.calls[0]);
      expect(params.amountOut).toBe(10n ** 18n);
      expect(params.amountInMaximum).toBe(maximum);
      await waitUntil(() => expect(s.probe().execution.phase).toBe("idle"), READY_TIMEOUT_MS);
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-021 AC-025 EC-06
   * @ac AC-021 AC-025
   * @given V3 exact-out 영수증 status reverted
   * @when 주 버튼을 누른다
   * @then tx-status가 실패이고 받는 칸 값과 out data-specified=true가 그대로다
   */
  it(
    "[AC-021][AC-025] 스왑이 revert되면 실패 상태를 보이고 입력과 지정 방향을 유지한다",
    async () => {
      const s = await renderConnectedApp({
        v3: v3ExactOutRule(990_000n),
        allowance: allowanceAlways(MAX_UINT256),
        balances: { [USDC]: 10n ** 12n },
      });
      rpc.setReceiptRule(makeReceiptRule("reverted"));
      await enterExactOut(USDC, DAI, "1", "swap-ready");
      expectV3Selected(s);

      clickPrimary();
      await waitUntil(() => expect(s.wallet.hashes()).toHaveLength(1), READY_TIMEOUT_MS);
      await waitUntil(() => {
        expect(txStatus()?.getAttribute("data-status")).toBe("reverted");
        expect(txStatus()?.getAttribute("data-kind")).toBe("swap");
      }, READY_TIMEOUT_MS);
      await settlePendingWork();
      // 전제: 보낸 트랜잭션이 exactOutputSingle이다.
      exactOutputParams(decodeRouterMulticall(s.wallet.sent[0]!.data!).calls[0]);
      expect(txStatus()?.getAttribute("data-status")).toBe("reverted");
      expect(amountInput("out").value).toBe("1");
      expect(field("out").getAttribute("data-specified")).toBe("true");
      expect(field("in").getAttribute("data-specified")).toBe("false");
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-021 AC-025 EC-07
   * @ac AC-021 AC-025
   * @given V3 선택 상태에서 서명을 붙잡아 둠, 그 사이 0x가 더 적게 보내는 갱신 견적 도착
   * @when 서명을 풀어 준다
   * @then 보낸 트랜잭션이 클릭 시점 V3 exactOutputSingle이고 amountInMaximum이 클릭 시점 최대 지불량이다
   */
  it(
    "[AC-021][AC-025] 서명 대기 중 도착한 갱신 견적은 V3 전송의 경로와 최대 지불량을 바꾸지 않는다",
    async () => {
      // 클릭 시점: V3 보낼 양 990_000(선택 V3), 0x는 503. 서명 대기 중: V3 보낼 양 995_000, 0x 예상 보낼 양 900_000(더 적음 → 0x 선택).
      const amountIn = 990_000n;
      const s = await renderConnectedApp({
        v3: v3ExactOutRule(amountIn),
        allowance: allowanceAlways(MAX_UINT256),
        balances: { [USDC]: 10n ** 12n },
      });
      await enterExactOut(USDC, DAI, "1", "swap-ready");
      expectV3Selected(s);
      const maximumAtClick = amountInMaximumRaw();
      expect(maximumAtClick).toBe(expectedMaximum(amountIn).toString());

      const sendGate = s.wallet.hold();
      clickPrimary();
      await waitUntil(() => expect(sendGate.heldCount).toBe(1), READY_TIMEOUT_MS);
      expect(s.probe().execution.phase).toBe("awaiting-signature");

      // 서명 대기 중 갱신 견적(창 포커스 복귀 → V3·0x 다시 요청)
      rpc.setExactOutputQuoteRule(v3ExactOutRule(995_000n));
      rpc.zerox.setDefault(zeroxReply.liquidity({ sellAmount: 900_000n, maxSellAmount: 905_000n }));
      focusWindow();
      await waitUntil(() => {
        const quote = s.probe().quote;
        expect(quote.status === "success" && quote.quote.source).toBe("0x");
      }, READY_TIMEOUT_MS);
      await settlePendingWork();

      sendGate.release();
      await waitUntil(() => expect(s.wallet.hashes()).toHaveLength(1), READY_TIMEOUT_MS);
      await waitUntil(() => expect(s.probe().execution.phase).toBe("idle"), READY_TIMEOUT_MS);
      expect(sendCount(s.stub)).toBe(1);
      const sent = s.wallet.sent[0]!;
      expectSameAddress(sent.to, ROUTER, "to");
      const params = exactOutputParams(decodeRouterMulticall(sent.data!).calls[0]);
      expect(params.fee).toBe(500);
      expect(params.amountOut).toBe(10n ** 18n);
      expect(params.amountInMaximum.toString()).toBe(maximumAtClick);
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-021 AC-025 EC-07
   * @ac AC-021 AC-025
   * @given V3 exact-out 전송이 pending(영수증 대기), 그 사이 15초 갱신 견적 도착
   * @when 갱신 견적이 반영된다
   * @then eth_sendTransaction 호출이 1회 그대로이고 tx-status 해시가 처음 해시와 같다
   */
  it(
    "[AC-021][AC-025] pending 중 도착한 갱신 견적은 추가 전송을 만들지 않는다",
    async () => {
      // 주기 타이머와 시계만 가짜로 둔다. 입력 반영 대기(setTimeout)는 실제 시간으로 흐른다.
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
      const s = await renderConnectedApp({
        v3: v3ExactOutRule(990_000n),
        allowance: allowanceAlways(MAX_UINT256),
        balances: { [USDC]: 10n ** 12n },
      });
      await enterExactOut(USDC, DAI, "1", "swap-ready");
      expectV3Selected(s);
      const receiptGate = rpc.holdReceipt();

      clickPrimary();
      await waitUntil(() => expect(s.wallet.hashes()).toHaveLength(1), READY_TIMEOUT_MS);
      await waitUntil(
        () => expect(txStatus()?.getAttribute("data-status")).toBe("pending"),
        READY_TIMEOUT_MS,
      );
      const hash = s.wallet.hashes()[0]!;
      const linkBefore = screen.queryByTestId("tx-link")?.getAttribute("href");
      expect(linkBefore).toContain(hash);

      // pending 중 15초 갱신 견적(보낼 양이 바뀐다)
      rpc.setExactOutputQuoteRule(v3ExactOutRule(995_000n));
      const quoteRequests = () => rpc.requests(matchExactOutputQuote.input());
      const before = quoteRequests().length;
      await advanceFakeTimeTo(quoteRequests().at(-1)!.at + QUOTE_REFETCH_MS);
      await waitUntil(() => {
        expect(
          quoteRequests()
            .slice(before)
            .some((request) => request.status === "ok"),
        ).toBe(true);
        expect(amountInMaximumRaw()).toBe(expectedMaximum(995_000n).toString());
      }, READY_TIMEOUT_MS);
      await settlePendingWork();

      expect(sendCount(s.stub)).toBe(1);
      expect(txStatus()?.getAttribute("data-status")).toBe("pending");
      expect(screen.queryByTestId("tx-link")?.getAttribute("href")).toBe(linkBefore);
      receiptGate.release();
      await waitUntil(() => expect(s.probe().execution.phase).toBe("idle"), READY_TIMEOUT_MS);
      expect(sendCount(s.stub)).toBe(1);
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-024 EC-07
   * @ac AC-024
   * @given 0x 선택 상태에서 서명을 붙잡아 둠, 그 사이 transaction.data·value가 다른 갱신 /quote 응답 도착
   * @when 서명을 풀어 준다
   * @then 보낸 트랜잭션 to·data·value가 클릭 시점 /quote transaction과 같고 갱신 응답 값과 다르다
   */
  it(
    "[AC-024] 0x 선택에서 서명 대기 중 transaction이 다른 갱신 /quote가 와도 클릭 시점 transaction을 보낸다",
    async () => {
      // 갱신 전(1)·갱신 뒤(2) 응답. ETH 보내기라 transaction.value는 sellAmount이고, data도 sellAmount를 담아 둘 다 다르다.
      let version: 1 | 2 = 1;
      const optionsOf = (v: 1 | 2): ZeroxLiquidityOptions =>
        v === 1
          ? { sellAmount: 10n ** 12n, maxSellAmount: 11n * 10n ** 11n }
          : { sellAmount: 9n * 10n ** 11n, maxSellAmount: 10n ** 12n };
      const s = await renderConnectedApp({
        zerox: zeroxReply.liquidity(() => optionsOf(version)),
        balances: { [ETH]: 10n ** 20n },
      });
      await enterExactOut(ETH, USDC, ETH_SAMPLE_USDC_OUT, "swap-ready");
      expectZeroxSelected(s);
      const atClick = respondedTransaction(lastOkQuoteRequest(), optionsOf(1));

      const sendGate = s.wallet.hold();
      clickPrimary();
      await waitUntil(() => expect(sendGate.heldCount).toBe(1), READY_TIMEOUT_MS);
      expect(s.probe().execution.phase).toBe("awaiting-signature");

      // 서명 대기 중 갱신 /quote 응답을 받게 한다(창 포커스 복귀 → 0x 다시 요청).
      version = 2;
      const seqBefore = rpc.zerox.requests().length;
      focusWindow();
      await waitUntil(
        () =>
          expect(
            rpc.zerox
              .requests(matchZerox.and(matchZerox.since(seqBefore), matchZerox.endpoint("quote")))
              .some((request) => request.status === "ok"),
          ).toBe(true),
        READY_TIMEOUT_MS,
      );
      await settlePendingWork();
      const refreshed = respondedTransaction(lastOkQuoteRequest(), optionsOf(2));
      // 전제: 갱신 응답의 transaction은 data·value가 클릭 시점과 다르다.
      expect(refreshed.data).not.toBe(atClick.data);
      expect(refreshed.value).not.toBe(atClick.value);

      sendGate.release();
      await waitUntil(() => expect(s.wallet.hashes()).toHaveLength(1), READY_TIMEOUT_MS);
      await waitUntil(() => expect(s.probe().execution.phase).toBe("idle"), READY_TIMEOUT_MS);
      await settlePendingWork();

      expect(sendCount(s.stub)).toBe(1);
      const sent = s.wallet.sent[0]!;
      expectSentEquals(sent, atClick, "클릭 시점");
      expect(sent.data?.toLowerCase()).not.toBe(refreshed.data.toLowerCase());
      expect(hexValue(sent.value)).not.toBe(BigInt(refreshed.value));
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-007
   * @ac AC-007
   * @given ① exact-out 스왑 영수증 성공 ② ETH→WETH wrap 성공 ③ WETH→ETH unwrap 성공 ④ 같은 체인·계정의 배치 성공
   * @when 각 전송이 성공한다
   * @then 두 amount-input 값이 ''이고 in data-specified=true다
   */
  it(
    "[AC-007] 성공 뒤 두 칸을 비우고 exact-in으로 되돌린다",
    async () => {
      const zeroxOptions: ZeroxLiquidityOptions = { sellAmount: 1_000n, maxSellAmount: 1_100n };
      const samples: {
        label: string;
        tokenIn: Address;
        tokenOut: Address;
        amount: string;
        state: string;
        allowance: AllowanceFn;
        batch: boolean;
      }[] = [
        {
          label: "① exact-out 스왑",
          tokenIn: USDC,
          tokenOut: DAI,
          amount: "1",
          state: "swap-ready",
          allowance: allowanceAlways(MAX_UINT256),
          batch: false,
        },
        {
          label: "② ETH→WETH wrap",
          tokenIn: ETH,
          tokenOut: WETH,
          amount: "0.5",
          state: "wrap-ready",
          allowance: allowanceAlways(0n),
          batch: false,
        },
        {
          label: "③ WETH→ETH unwrap",
          tokenIn: WETH,
          tokenOut: ETH,
          amount: "0.5",
          state: "unwrap-ready",
          allowance: allowanceAlways(0n),
          batch: false,
        },
        {
          label: "④ 같은 체인·계정의 배치",
          tokenIn: USDC,
          tokenOut: DAI,
          amount: "1",
          state: "batch-ready",
          allowance: allowanceAlways(0n),
          batch: true,
        },
      ];
      for (const [index, sample] of samples.entries()) {
        const { label } = sample;
        if (index > 0) resetSample();
        const s = await renderConnectedApp({
          zerox: zeroxReply.liquidity(zeroxOptions),
          allowance: sample.allowance,
          balances: { [USDC]: 10n ** 12n, [ETH]: 10n ** 20n, [WETH]: 10n ** 20n },
          batch: sample.batch,
        });
        await enterExactOut(sample.tokenIn, sample.tokenOut, sample.amount, sample.state);
        // 전제: 받는 칸 지정 상태에서 실행한다.
        expect(field("out").getAttribute("data-specified"), label).toBe("true");

        clickPrimary();
        if (sample.batch) {
          await waitUntil(
            () => expect(s.calls.sendCalls.ids(), label).toHaveLength(1),
            READY_TIMEOUT_MS,
          );
        } else {
          await waitUntil(() => expect(s.wallet.hashes(), label).toHaveLength(1), READY_TIMEOUT_MS);
        }
        await waitUntil(() => {
          expect(txStatus()?.getAttribute("data-status"), label).toBe("success");
          expectClearedToExactIn(label);
        }, READY_TIMEOUT_MS);
        await settlePendingWork();
        expectClearedToExactIn(label);
      }
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );

  /**
   * @spec AC-026
   * @ac AC-026
   * @given ETH→WETH, WETH→ETH exact-out
   * @when 주 버튼을 누른다
   * @then deposit value와 withdraw 인자가 지정 금액 raw다
   */
  it(
    "[AC-026] wrap·unwrap exact-out은 지정 금액으로 deposit·withdraw를 보낸다",
    async () => {
      const amount = "0.25";
      const amountRaw = 25n * 10n ** 16n;
      const samples = [
        { label: "ETH→WETH", tokenIn: ETH, tokenOut: WETH, state: "wrap-ready" },
        { label: "WETH→ETH", tokenIn: WETH, tokenOut: ETH, state: "unwrap-ready" },
      ];
      for (const [index, sample] of samples.entries()) {
        const { label } = sample;
        if (index > 0) resetSample();
        const s = await renderConnectedApp({
          balances: { [ETH]: 10n ** 20n, [WETH]: 10n ** 20n },
        });
        await enterExactOut(sample.tokenIn, sample.tokenOut, amount, sample.state);

        clickPrimary();
        await waitUntil(() => expect(s.wallet.sent, label).toHaveLength(1), READY_TIMEOUT_MS);
        const sent = s.wallet.sent[0]!;
        expectSameAddress(sent.to, WETH, `${label} to`);
        const decoded = decodeFunctionData({ abi: STUB_WETH_ABI, data: sent.data! });
        if (sample.tokenIn === ETH) {
          expect(decoded.functionName, label).toBe("deposit");
          expect(hexValue(sent.value), `${label} value`).toBe(amountRaw);
        } else {
          expect(decoded.functionName, label).toBe("withdraw");
          expect(decoded.args?.[0], `${label} wad`).toBe(amountRaw);
          expect(hexValue(sent.value), `${label} value`).toBe(0n);
        }
        await waitUntil(() => expect(s.probe().execution.phase).toBe("idle"), READY_TIMEOUT_MS);
      }
    },
    MULTI_SAMPLE_TIMEOUT_MS,
  );
});
