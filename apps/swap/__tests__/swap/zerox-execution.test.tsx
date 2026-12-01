import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { type Address, type Hex, hexToBigInt } from "viem";
import { arbitrum, base, mainnet } from "viem/chains";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getConnection } from "wagmi/actions";

import { createWagmiConfig } from "@/config/wagmi";
import { useSwapExecution } from "@/providers/swap-execution-provider";
import { useSwapQuote } from "@/providers/swap-quote-provider";

import {
  type AllowanceFn,
  type BalanceRpcStub,
  type QuoteRule,
  DEFAULT_SQRT_PRICE_X96_AFTER,
  STUB_Q96,
  allowanceAlways,
  allowanceWhen,
  defaultQuoteRule,
  installBalanceRpcStub,
  makeReceiptRule,
  matchNetworkFee,
  matchReceipt,
  sameAddress,
  stubRevertQuote,
} from "../support/rpc-balance-stub";
import {
  RPC_INVALID_INPUT_CODE,
  SEND_TRANSACTION_METHODS,
  type StubEip1193,
  USER_REJECTED_CODE,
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
  requestsSince,
  settlePendingWork,
  stubConnector,
  waitUntil,
} from "../support/wagmi-harness";
import {
  type ZeroxLiquidityOptions,
  type ZeroxRequest,
  type ZeroxTransaction,
  STUB_ALLOWANCE_HOLDER,
  STUB_ZEROX_OUTSIDE_ADDRESS,
  matchZerox,
  zeroxLiquidityBody,
  zeroxReply,
} from "../support/zerox-stub";

// T-14(zerox-quote) 통합 테스트: 실행 스냅샷·수수료·검증 실패 차단.
// 앱 전체(실제 wagmi·Provider·화면)를 스텁 EIP-1193 지갑으로 Ethereum에 연결해 렌더링하고,
// 판정은 스텁 지갑의 요청 기록(`eth_sendTransaction` params, `wallet_sendCalls` 유무), RPC 스텁의 `eth_estimateGas` 기록,
// testid·data 속성(quote-route[data-source], primary-button[data-state], tx-status[data-status·data-kind], tx-link[href],
// network-fee[data-state·data-fee-wei])으로 한다. 문구는 판정하지 않는다.
// mock 경계(계획 §1, T-12에 더해): 스텁 EIP-1193 전송(해시 응답·오류·붙잡기), F10 수수료 스텁, 영수증 성공·revert·붙잡기 스텁,
// 0x 프록시 응답 스텁(프록시 라우트는 거치지 않는다), window `focus` 이벤트. vi.mock은 쓰지 않는다. 실제 체결은 증명하지 못한다(E2E 몫).
// 데이터 격리: 테스트(표본)마다 config·RPC 스텁(0x 스텁 포함)·지갑 스텁·QueryClient를 새로 만들고 clearCookies를 부른다.
// 기대 주소는 제품 config를 쓰지 않고 리터럴로 적는다. 기대 0x transaction은 스텁이 받은 요청과 응답 옵션으로
// 지원 파일의 `zeroxLiquidityBody`가 만드는 본문(스텁이 실제로 응답한 값)에서 꺼낸다.

const CASE_TIMEOUT_MS = 90_000;
const MULTI_SAMPLE_TIMEOUT_MS = 300_000;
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
// allowance 0 초기화 대상(F5 EC-12)
const USDT: Address = "0xdAC17F958D2ee523a2206206994597C13D831ec7";
// 스펙 §4.1(F5) Ethereum SwapRouter02
const ROUTER: Address = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";
const ETHERSCAN_TX = "https://etherscan.io/tx/";

const MAX_UINT256 = 2n ** 256n - 1n;
const ONE_ETH = 10n ** 18n;

// ─── V3 견적 규칙(테스트 쪽) ─────────────────────────────────────────

// V3 견적: 500 티어만 성공하고 수령량은 보내는 금액의 2배, slot0 가격은 1이다(가격 영향이 음수라 `normal`).
const V3_RULE: QuoteRule = {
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

// 0x 수령량(받는 토큰 raw). 표본의 V3 수령량보다 훨씬 크고, 스텁 단가로 받는 USD가 보내는 USD보다 커서
// 0x 가격 영향이 음수(`normal`)다. 실행 판정이 가격 영향 등급에 막히지 않게 한다.
const ZEROX_BUY = 10n ** 36n;

// 네 티어 모두 revert(V3 `no-route`). 0x만 성공하면 0x가 선택된다(DoD-3).
const NO_ROUTE_V3_RULE: QuoteRule = { quote: stubRevertQuote, slot0: defaultQuoteRule.slot0 };

// 0x 기본 응답 옵션
const ZEROX_OPTIONS: ZeroxLiquidityOptions = { buyAmount: ZEROX_BUY };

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

function primaryButton(): HTMLButtonElement {
  return screen.getByTestId("primary-button") as HTMLButtonElement;
}

function primaryState(): string | null {
  return primaryButton().getAttribute("data-state");
}

function clickPrimary() {
  fireEvent.click(primaryButton());
}

function routeSource(): string | null {
  return screen.getByTestId("quote-route").getAttribute("data-source");
}

function txStatus(): HTMLElement {
  return screen.getByTestId("tx-status");
}

function txLinkHref(): string | null {
  return screen.queryByTestId("tx-link")?.getAttribute("href") ?? null;
}

function networkFee(): HTMLElement | null {
  return screen.queryByTestId("network-fee");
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

function focusWindow() {
  act(() => {
    window.dispatchEvent(new FocusEvent("focus"));
  });
}

function expectSameAddress(actual: string | undefined, expected: Address, label?: string) {
  expect(actual?.toLowerCase(), label).toBe(expected.toLowerCase());
}

// ─── 렌더 ─────────────────────────────────────────────────────────

function useProbe() {
  return { execution: useSwapExecution(), quote: useSwapQuote() };
}

type Scenario = {
  stub: StubEip1193;
  wallet: WalletTransactionControl;
  probe: () => ReturnType<typeof useProbe>;
};

type AppSetup = {
  quoteRule: QuoteRule;
  zerox: ReturnType<typeof zeroxReply.liquidity>;
  allowance?: AllowanceFn;
};

// 스텁 EIP-1193 지갑으로 Ethereum에 연결된 앱을 렌더링한다. `eth_sendTransaction`은 해시로 응답한다.
async function renderConnectedApp({ quoteRule, zerox, allowance }: AppSetup): Promise<Scenario> {
  rpc.setQuoteRule(quoteRule);
  rpc.zerox.setDefault(zerox);
  if (allowance) rpc.setAllowances(allowance);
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
  return { stub, wallet, probe: () => view.result.current };
}

// 페어와 금액을 입력하고 주 버튼이 `state`가 될 때까지 기다린다(보내는 칸 기본값은 ETH).
async function enterPair(tokenIn: Address, tokenOut: Address, amount: string, state: string) {
  if (!sameAddress(tokenIn, ETH)) await chooseToken("in", tokenIn);
  await chooseToken("out", tokenOut);
  await typeAmount(amount);
  await waitUntil(() => expect(primaryState()).toBe(state), READY_TIMEOUT_MS);
  await settlePendingWork();
  expect(primaryState()).toBe(state);
}

function sendCount(stub: StubEip1193): number {
  return requestsSince(stub, 0, SEND_TRANSACTION_METHODS).length;
}

function sendCallsCount(stub: StubEip1193): number {
  return requestsSince(stub, 0, ["wallet_sendCalls"]).length;
}

// 응답에 성공한 마지막 0x `/quote` 요청
function lastOkQuoteRequest(): ZeroxRequest {
  const requests = rpc.zerox
    .requests(matchZerox.endpoint("quote"))
    .filter((request) => request.status === "ok");
  const last = requests.at(-1);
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
  expect(sent.value === undefined ? 0n : hexToBigInt(sent.value), `${label} value`).toBe(
    BigInt(expected.value),
  );
}

// 영수증 응답(`eth_getTransactionReceipt` 성공 응답)이 n건 이상 끝나기를 기다린다.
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

describe("0x 경로 실행 — 클릭 시점 0x 견적 그대로 안전하게 스왑한다", () => {
  describe("스왑 수수료 추정", () => {
    /**
     * @spec DoD-22
     * @given 선택 경로가 0x인 견적이고 0x 응답의 gas 표본: 서로 다른 두 값
     * @when F10 스왑 수수료를 추정한다
     * @then eth_estimateGas 요청의 to·data·value가 0x 응답 transaction의 to·data·value와 같다
     * @then eth_estimateGas의 from은 연결 계정이다
     * @then 응답 gas 표본이 달라도 eth_estimateGas 요청과 추정 결과가 같다
     */
    it(
      "[DoD-22] 0x 경로 수수료는 transaction에 대한 eth_estimateGas로 추정하고 응답 gas를 쓰지 않는다",
      async () => {
        const samples = [
          { label: "응답 gas 200000", gas: "200000" },
          { label: "응답 gas 987654321", gas: "987654321" },
        ];
        const observed: {
          to: string | undefined;
          data: string | undefined;
          value: bigint | undefined;
          from: string | undefined;
          feeWei: string | null | undefined;
        }[] = [];
        for (const [index, sample] of samples.entries()) {
          const { label } = sample;
          if (index > 0) resetSample();
          // 응답 최상위 gas와 transaction.gas를 표본 값으로 둔다. 그 밖의 응답은 같다.
          const options: ZeroxLiquidityOptions = {
            ...ZEROX_OPTIONS,
            gas: sample.gas,
            transaction: { gas: sample.gas },
          };
          // V3 no-route → 0x 선택. 보내는 ETH라 승인 없이 swap-ready다.
          await renderConnectedApp({
            quoteRule: NO_ROUTE_V3_RULE,
            zerox: zeroxReply.liquidity(options),
          });
          await enterPair(ETH, USDC, "1", "swap-ready");
          await waitUntil(
            () => expect(networkFee()?.getAttribute("data-state"), label).toBe("success"),
            READY_TIMEOUT_MS,
          );
          await settlePendingWork();
          // 전제: 0x가 선택됐다.
          expect(routeSource(), label).toBe("0x");

          const expected = respondedTransaction(lastOkQuoteRequest(), options);
          const estimates = rpc.requests(matchNetworkFee.estimateGas());
          expect(estimates.length, label).toBeGreaterThan(0);
          for (const request of estimates) {
            const call = request.estimateGas!;
            expect(call.to?.toLowerCase(), `${label} to`).toBe(expected.to.toLowerCase());
            expect(call.data?.toLowerCase(), `${label} data`).toBe(expected.data.toLowerCase());
            expect(call.value ?? 0n, `${label} value`).toBe(BigInt(expected.value));
            expectSameAddress(call.from, TEST_ACCOUNT, `${label} from`);
          }
          const last = estimates.at(-1)!.estimateGas!;
          observed.push({
            to: last.to?.toLowerCase(),
            data: last.data?.toLowerCase(),
            value: last.value,
            from: last.from?.toLowerCase(),
            feeWei: networkFee()?.getAttribute("data-fee-wei"),
          });
        }

        // 응답 gas 표본이 달라도 추정 요청과 추정 결과(data-fee-wei)가 같다.
        expect(observed[0]!.feeWei).not.toBeNull();
        expect(observed[1]).toEqual(observed[0]);
        expect(observed[0]!.value).toBe(ONE_ETH);
      },
      MULTI_SAMPLE_TIMEOUT_MS,
    );
  });

  describe("0x 대상 승인", () => {
    /**
     * @spec DoD-18
     * @given 선택 경로가 0x이고 보내는 토큰이 allowance 0 초기화 대상이며 allowanceTarget에 대한 allowance가 0보다 크고 보내는 금액보다 작다. SwapRouter02 대상 allowance는 allowanceTarget 대상 allowance와 다른 값(예: 0 또는 보내는 금액 이상)이다. 0x 수령량이 V3보다 10bps를 넘게 많아 0x가 선택된다
     * @when 승인 버튼을 누르고, approve(0) 영수증이 성공한 뒤 주 버튼이 다시 approve-required가 되면 다시 누른다
     * @then 첫 클릭의 지갑 요청은 allowanceTarget 대상 approve(0)이다
     * @then 다음 클릭의 지갑 요청은 allowanceTarget 대상 approve(maxUint256)이다(기존 0 초기화 규칙과 같은 순서)
     */
    it(
      "[DoD-18] 0 초기화 대상 토큰은 allowanceTarget에 approve(0) 다음 approve(maxUint256)을 보낸다",
      async () => {
        // 보내는 USDT 10(amountInRaw 10_000_000), 받는 DAI. AllowanceHolder 대상 allowance 1_000_000(0 < a < 금액),
        // SwapRouter02 대상 allowance 0. V3 성공(보내는 금액의 2배), 0x는 ZEROX_BUY로 10bps를 넘게 많다 → 0x 선택.
        const s = await renderConnectedApp({
          quoteRule: V3_RULE,
          zerox: zeroxReply.liquidity({ buyAmount: ZEROX_BUY }),
          allowance: allowanceWhen({ token: USDT, spender: STUB_ALLOWANCE_HOLDER }, 1_000_000n),
        });
        await enterPair(USDT, DAI, "10", "approve-required");
        // 전제: 0x가 선택됐다.
        expect(routeSource()).toBe("0x");

        const sendGate = s.wallet.hold();
        clickPrimary();
        await waitUntil(() => expect(sendGate.heldCount).toBe(1), READY_TIMEOUT_MS);

        // 첫 클릭: USDT에 approve(allowanceTarget, 0)
        expect(s.wallet.sent).toHaveLength(1);
        expectSameAddress(s.wallet.sent[0]!.to, USDT, "첫 클릭 to");
        const first = decodeApproveCalldata(s.wallet.sent[0]!.data!);
        expectSameAddress(first.spender, STUB_ALLOWANCE_HOLDER, "첫 클릭 spender");
        expect(first.amount).toBe(0n);

        // approve(0)이 체결되면 allowanceTarget 대상 allowance는 0이다.
        rpc.setAllowances(allowanceWhen({ token: USDT, spender: STUB_ALLOWANCE_HOLDER }, 0n));
        const receiptsBefore = rpc.requests(
          matchReceipt.method("eth_getTransactionReceipt"),
        ).length;
        sendGate.release();
        await waitForReceiptResponses(receiptsBefore);
        await waitUntil(() => {
          expect(s.probe().execution.phase).toBe("idle");
          expect(primaryState()).toBe("approve-required");
        }, READY_TIMEOUT_MS);
        await settlePendingWork(10);
        expect(primaryState()).toBe("approve-required");
        expect(routeSource()).toBe("0x");
        expect(sendCount(s.stub)).toBe(1);

        // 다음 클릭: USDT에 approve(allowanceTarget, maxUint256)
        clickPrimary();
        await waitUntil(() => expect(s.wallet.sent).toHaveLength(2), READY_TIMEOUT_MS);
        expectSameAddress(s.wallet.sent[1]!.to, USDT, "다음 클릭 to");
        const second = decodeApproveCalldata(s.wallet.sent[1]!.data!);
        expectSameAddress(second.spender, STUB_ALLOWANCE_HOLDER, "다음 클릭 spender");
        expect(second.amount).toBe(MAX_UINT256);
        await waitUntil(() => expect(s.probe().execution.phase).toBe("idle"), READY_TIMEOUT_MS);
      },
      CASE_TIMEOUT_MS,
    );
  });

  describe("트랜잭션 상태", () => {
    /**
     * @spec DoD-23
     * @given 선택 경로가 0x이고 표본: allowanceTarget approve 전송, 0x transaction 스왑 전송. 영수증을 붙잡는다
     * @when 전송이 pending이다
     * @then tx-status[data-status]는 pending이고 data-kind는 표본의 종류(approve, swap)다
     * @then tx-link의 href는 tx 체인 탐색기의 /tx/{전송 해시}다
     */
    it(
      "[DoD-23] 0x 경로의 approve·swap pending에 기존 tx-status 규칙을 적용한다",
      async () => {
        const samples = [
          { kind: "approve", tokenIn: WETH, state: "approve-required" },
          { kind: "swap", tokenIn: ETH, state: "swap-ready" },
        ] as const;
        for (const [index, sample] of samples.entries()) {
          const label = sample.kind;
          if (index > 0) resetSample();
          // V3 no-route → 0x 선택. allowance는 기본 0이다.
          const s = await renderConnectedApp({
            quoteRule: NO_ROUTE_V3_RULE,
            zerox: zeroxReply.liquidity(ZEROX_OPTIONS),
          });
          await enterPair(sample.tokenIn, USDC, "1", sample.state);
          expect(routeSource(), label).toBe("0x");
          const receiptGate = rpc.holdReceipt();

          clickPrimary();
          await waitUntil(() => expect(s.wallet.hashes(), label).toHaveLength(1), READY_TIMEOUT_MS);
          await waitUntil(
            () => expect(txStatus().getAttribute("data-status"), label).toBe("pending"),
            READY_TIMEOUT_MS,
          );
          await settlePendingWork();
          // 전제: 표본의 전송이 0x 대상이다(approve는 allowanceTarget, swap은 transaction.to).
          if (sample.kind === "approve") {
            expectSameAddress(s.wallet.sent[0]!.to, WETH, `${label} to`);
            expectSameAddress(
              decodeApproveCalldata(s.wallet.sent[0]!.data!).spender,
              STUB_ALLOWANCE_HOLDER,
              `${label} spender`,
            );
          } else {
            expectSameAddress(s.wallet.sent[0]!.to, STUB_ALLOWANCE_HOLDER, `${label} to`);
          }

          expect(txStatus().getAttribute("data-status"), label).toBe("pending");
          expect(txStatus().getAttribute("data-kind"), label).toBe(sample.kind);
          expect(txLinkHref(), label).toBe(`${ETHERSCAN_TX}${s.wallet.hashes()[0]}`);
          receiptGate.release();
        }
      },
      MULTI_SAMPLE_TIMEOUT_MS,
    );

    /**
     * @spec DoD-23
     * @given 선택 경로가 0x이고 표본: allowanceTarget approve 성공 영수증, 0x transaction 스왑 성공 영수증
     * @when 영수증이 도착한다
     * @then tx-status[data-status]는 success이고 data-kind는 표본의 종류(approve, swap)다
     */
    it(
      "[DoD-23] 0x 경로의 approve·swap 성공에 기존 tx-status 규칙을 적용한다",
      async () => {
        const samples = [
          { kind: "approve", tokenIn: WETH, state: "approve-required" },
          { kind: "swap", tokenIn: ETH, state: "swap-ready" },
        ] as const;
        for (const [index, sample] of samples.entries()) {
          const label = sample.kind;
          if (index > 0) resetSample();
          // V3 no-route → 0x 선택. 영수증은 기본 규칙(success)이 응답한다.
          const s = await renderConnectedApp({
            quoteRule: NO_ROUTE_V3_RULE,
            zerox: zeroxReply.liquidity(ZEROX_OPTIONS),
          });
          await enterPair(sample.tokenIn, USDC, "1", sample.state);
          expect(routeSource(), label).toBe("0x");

          clickPrimary();
          await waitUntil(() => expect(s.wallet.hashes(), label).toHaveLength(1), READY_TIMEOUT_MS);
          await waitUntil(
            () => expect(txStatus().getAttribute("data-status"), label).toBe("success"),
            READY_TIMEOUT_MS,
          );
          await settlePendingWork();
          // 전제: 표본의 전송이 0x 대상이다.
          expectSameAddress(
            s.wallet.sent[0]!.to,
            sample.kind === "approve" ? WETH : STUB_ALLOWANCE_HOLDER,
            `${label} to`,
          );

          expect(txStatus().getAttribute("data-status"), label).toBe("success");
          expect(txStatus().getAttribute("data-kind"), label).toBe(sample.kind);
        }
      },
      MULTI_SAMPLE_TIMEOUT_MS,
    );

    /**
     * @spec DoD-23
     * @given 선택 경로가 0x인 스왑의 실패 표본: 서명 거부(4001), 그 밖의 전송 오류, reverted 영수증
     * @when 스왑을 실행한다
     * @then tx-status[data-status]는 표본별로 rejected, send-failed, reverted다
     */
    it(
      "[DoD-23] 0x 경로 스왑 실패에 기존 tx-status 결과 규칙을 적용한다",
      async () => {
        const samples = [
          {
            label: "서명 거부(4001)",
            setup: (s: Scenario) => s.wallet.reply({ type: "error", code: USER_REJECTED_CODE }),
            expected: "rejected",
          },
          {
            label: "그 밖의 전송 오류(-32000)",
            setup: (s: Scenario) => s.wallet.reply({ type: "error", code: RPC_INVALID_INPUT_CODE }),
            expected: "send-failed",
          },
          {
            label: "reverted 영수증",
            setup: () => rpc.setReceiptRule(makeReceiptRule("reverted")),
            expected: "reverted",
          },
        ];
        for (const [index, sample] of samples.entries()) {
          const { label } = sample;
          if (index > 0) resetSample();
          // V3 no-route → 0x 선택. 보내는 ETH라 swap-ready다.
          const s = await renderConnectedApp({
            quoteRule: NO_ROUTE_V3_RULE,
            zerox: zeroxReply.liquidity(ZEROX_OPTIONS),
          });
          await enterPair(ETH, USDC, "1", "swap-ready");
          expect(routeSource(), label).toBe("0x");
          sample.setup(s);

          clickPrimary();
          await waitUntil(
            () => expect(s.wallet.sent.length, label).toBeGreaterThan(0),
            READY_TIMEOUT_MS,
          );
          await waitUntil(
            () => expect(txStatus().getAttribute("data-status"), label).toBe(sample.expected),
            READY_TIMEOUT_MS,
          );
          await settlePendingWork();
          // 전제: 0x transaction 전송이었다.
          expectSameAddress(s.wallet.sent[0]!.to, STUB_ALLOWANCE_HOLDER, `${label} to`);

          expect(txStatus().getAttribute("data-status"), label).toBe(sample.expected);
        }
      },
      MULTI_SAMPLE_TIMEOUT_MS,
    );
  });

  describe("진행 중에 갱신 견적이 도착한 경우", () => {
    /**
     * @spec EC-4
     * @given 선택 경로가 0x인 견적에서 스왑을 눌러 서명 대기 중이다
     * @when 서명 대기 중 transaction·경로가 다른 갱신 견적이 도착한 뒤 서명이 진행된다
     * @then 지갑으로 보낸 트랜잭션의 to·data·value는 클릭 시점 견적의 transaction 값이다
     */
    it(
      "[EC-4] 서명 대기 중 도착한 갱신 견적은 전송할 경로와 transaction을 바꾸지 않는다",
      async () => {
        // 갱신 전(1)·갱신 뒤(2) 응답. 갱신 뒤는 수령량과 경유 토큰이 달라 transaction.data와 경로가 다르다.
        let version: 1 | 2 = 1;
        const optionsOf = (v: 1 | 2): ZeroxLiquidityOptions =>
          v === 1
            ? ZEROX_OPTIONS
            : { buyAmount: ZEROX_BUY + 777n, via: [{ address: DAI, symbol: "DAI" }] };
        const s = await renderConnectedApp({
          quoteRule: NO_ROUTE_V3_RULE,
          zerox: zeroxReply.liquidity(() => optionsOf(version)),
        });
        await enterPair(ETH, USDC, "1", "swap-ready");
        expect(routeSource()).toBe("0x");
        const clickTime = respondedTransaction(lastOkQuoteRequest(), optionsOf(1));

        const sendGate = s.wallet.hold();
        clickPrimary();
        await waitUntil(() => expect(sendGate.heldCount).toBe(1), READY_TIMEOUT_MS);
        // 전제: 서명 대기 중이다.
        expect(s.probe().execution.phase).toBe("awaiting-signature");

        // 서명 대기 중 갱신 견적을 받게 한다(창 포커스 복귀 → 0x 다시 요청).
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
        // 전제: 갱신 견적의 transaction은 클릭 시점과 다르다.
        const refreshed = respondedTransaction(lastOkQuoteRequest(), optionsOf(2));
        expect(refreshed.data).not.toBe(clickTime.data);

        sendGate.release();
        await waitUntil(() => expect(s.wallet.hashes()).toHaveLength(1), READY_TIMEOUT_MS);
        await waitUntil(() => expect(s.probe().execution.phase).toBe("idle"), READY_TIMEOUT_MS);
        await settlePendingWork();

        expect(sendCount(s.stub)).toBe(1);
        expect(s.wallet.sent).toHaveLength(1);
        expectSentEquals(s.wallet.sent[0]!, clickTime, "서명 대기 중 갱신");
      },
      CASE_TIMEOUT_MS,
    );

    /**
     * @spec EC-4
     * @given 선택 경로가 0x인 스왑이 pending이다
     * @when pending 중 transaction·경로가 다른 갱신 견적이 도착한다
     * @then 진행 중인 전송의 경로와 transaction이 바뀌지 않는다(추가 전송 없음, tx-status의 해시 유지)
     */
    it(
      "[EC-4] pending 중 도착한 갱신 견적은 진행 중인 전송의 경로와 transaction을 바꾸지 않는다",
      async () => {
        let version: 1 | 2 = 1;
        const optionsOf = (v: 1 | 2): ZeroxLiquidityOptions =>
          v === 1
            ? ZEROX_OPTIONS
            : { buyAmount: ZEROX_BUY + 777n, via: [{ address: DAI, symbol: "DAI" }] };
        const s = await renderConnectedApp({
          quoteRule: NO_ROUTE_V3_RULE,
          zerox: zeroxReply.liquidity(() => optionsOf(version)),
        });
        await enterPair(ETH, USDC, "1", "swap-ready");
        expect(routeSource()).toBe("0x");
        const clickTime = respondedTransaction(lastOkQuoteRequest(), optionsOf(1));
        const receiptGate = rpc.holdReceipt();

        clickPrimary();
        await waitUntil(() => expect(s.wallet.hashes()).toHaveLength(1), READY_TIMEOUT_MS);
        await waitUntil(
          () => expect(txStatus().getAttribute("data-status")).toBe("pending"),
          READY_TIMEOUT_MS,
        );
        const hash = s.wallet.hashes()[0]!;

        // pending 중 갱신 견적을 받게 한다(창 포커스 복귀 → 0x 다시 요청).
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
        // 전제: 갱신 견적의 transaction은 클릭 시점과 다르다.
        expect(respondedTransaction(lastOkQuoteRequest(), optionsOf(2)).data).not.toBe(
          clickTime.data,
        );

        // 진행 중인 전송: 추가 전송 없음, 같은 transaction, tx-status는 같은 해시로 pending
        expect(sendCount(s.stub)).toBe(1);
        expect(sendCallsCount(s.stub)).toBe(0);
        expectSentEquals(s.wallet.sent[0]!, clickTime, "pending 중 갱신");
        expect(txStatus().getAttribute("data-status")).toBe("pending");
        expect(txStatus().getAttribute("data-kind")).toBe("swap");
        expect(txLinkHref()).toBe(`${ETHERSCAN_TX}${hash}`);

        receiptGate.release();
        await waitUntil(
          () => expect(txStatus().getAttribute("data-status")).toBe("success"),
          READY_TIMEOUT_MS,
        );
        expect(txLinkHref()).toBe(`${ETHERSCAN_TX}${hash}`);
        expect(sendCount(s.stub)).toBe(1);
      },
      CASE_TIMEOUT_MS,
    );
  });

  describe("0x 응답 주소가 허용 목록 밖인 경우", () => {
    /**
     * @spec EC-7
     * @given V3 견적이 성공하고, 검증을 통과했다면 0x가 선택될 수령량(0x buyAmount > V3 amountOut)이며, 0x 응답이 허용 목록 밖인 표본: ERC-20 입력에서 allowanceTarget이 밖, ERC-20 입력에서 transaction.to가 밖, ETH 입력에서 transaction.to가 밖
     * @when 사용자가 승인·스왑을 진행한다
     * @then quote-route[data-source]는 v3다
     * @then 0x 응답의 transaction.to·allowanceTarget으로 가는 전송·approve·wallet_sendCalls가 0건이다
     * @then 승인·스왑 요청은 V3 대상(SwapRouter02)으로만 간다
     */
    it(
      "[EC-7] 허용 목록 밖 주소를 담은 0x 응답으로는 승인·전송하지 않는다",
      async () => {
        const samples = [
          { label: "ERC-20 입력 allowanceTarget 밖", tokenIn: WETH, field: "allowanceTarget" },
          { label: "ERC-20 입력 transaction.to 밖", tokenIn: WETH, field: "transaction.to" },
          { label: "ETH 입력 transaction.to 밖", tokenIn: ETH, field: "transaction.to" },
        ] as const;
        for (const [index, sample] of samples.entries()) {
          const { label } = sample;
          if (index > 0) resetSample();
          // V3 성공(보내는 금액의 2배), 0x는 검증을 통과했다면 선택될 수령량(ZEROX_BUY)이지만 표본 필드가 허용 목록 밖이다.
          const s = await renderConnectedApp({
            quoteRule: V3_RULE,
            zerox: zeroxReply.outsideAllowlist(sample.field, { buyAmount: ZEROX_BUY }),
          });
          const erc20 = !sameAddress(sample.tokenIn, ETH);
          await enterPair(sample.tokenIn, USDC, "1", erc20 ? "approve-required" : "swap-ready");
          await waitUntil(
            () =>
              expect(
                rpc.zerox
                  .requests(matchZerox.endpoint("quote"))
                  .some((request) => request.status === "ok"),
                label,
              ).toBe(true),
            READY_TIMEOUT_MS,
          );
          await settlePendingWork();

          expect(routeSource(), label).toBe("v3");

          if (erc20) {
            // 승인: 응답을 붙잡은 동안 SwapRouter02 대상 allowance를 충분하게 바꾸고 체결시킨다.
            const sendGate = s.wallet.hold();
            clickPrimary();
            await waitUntil(() => expect(sendGate.heldCount, label).toBe(1), READY_TIMEOUT_MS);
            rpc.setAllowances(allowanceAlways(MAX_UINT256));
            sendGate.release();
            await waitUntil(() => {
              expect(s.probe().execution.phase, label).toBe("idle");
              expect(primaryState(), label).toBe("swap-ready");
            }, READY_TIMEOUT_MS);
            await settlePendingWork();
            expect(routeSource(), label).toBe("v3");
          }

          // 스왑
          const sentBefore = s.wallet.sent.length;
          clickPrimary();
          await waitUntil(
            () => expect(s.wallet.sent.length, label).toBe(sentBefore + 1),
            READY_TIMEOUT_MS,
          );
          await waitUntil(
            () => expect(s.probe().execution.phase, label).toBe("idle"),
            READY_TIMEOUT_MS,
          );
          await settlePendingWork();

          // 0x 응답의 transaction.to·allowanceTarget으로 가는 전송·approve·wallet_sendCalls가 없다.
          const zeroxTargets: Address[] = [STUB_ZEROX_OUTSIDE_ADDRESS, STUB_ALLOWANCE_HOLDER];
          expect(sendCallsCount(s.stub), label).toBe(0);
          expect(sendCount(s.stub), label).toBe(s.wallet.sent.length);
          for (const [sentIndex, sent] of s.wallet.sent.entries()) {
            const where = `${label} #${sentIndex}`;
            for (const target of zeroxTargets) {
              expect(sameAddress(sent.to, target), `${where} to`).toBe(false);
            }
            if (erc20 && sentIndex === 0) {
              // 승인 요청은 보내는 토큰에 approve(SwapRouter02, …)다.
              expectSameAddress(sent.to, sample.tokenIn, `${where} approve to`);
              expectSameAddress(
                decodeApproveCalldata(sent.data!).spender,
                ROUTER,
                `${where} approve spender`,
              );
            } else {
              // 스왑 요청은 SwapRouter02로 간다.
              expectSameAddress(sent.to, ROUTER, `${where} swap to`);
            }
          }
          expect(s.wallet.sent, label).toHaveLength(erc20 ? 2 : 1);
        }
      },
      MULTI_SAMPLE_TIMEOUT_MS,
    );
  });
});
