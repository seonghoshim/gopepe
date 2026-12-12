import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import {
  type Address,
  type Hex,
  decodeFunctionData,
  getAddress,
  multicall3Abi,
  parseAbi,
  parseUnits,
} from "viem";
import { base, mainnet } from "viem/chains";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateConnectorFn } from "wagmi";

import { PINNED_TOKENS_BY_CHAIN, type Token } from "@/config/tokens";
import { createWagmiConfig } from "@/config/wagmi";

import {
  type BalanceRpcStub,
  DEFAULT_SQRT_PRICE_X96_AFTER,
  balancesWith,
  bestStubExactOutputQuote,
  bestStubQuote,
  defaultQuoteRule,
  installBalanceRpcStub,
  liquidExactOutputQuoteRule,
  matchExactOutputQuote,
  matchQuote,
  sameAddress,
} from "../support/rpc-balance-stub";
import {
  advanceFakeTimeTo,
  chooseChainFromDropdown,
  clearCookies,
  createNoopWagmiStorage,
  mockConnector,
  renderApp,
  settlePendingWork,
  waitUntil,
} from "../support/wagmi-harness";
import { type ZeroxRequest, zeroxReply } from "../support/zerox-stub";

// 앱 전체(실제 wagmi·Provider·화면)를 렌더링하고 금액 칸(amount-input)의 값·selection과
// token-field[data-specified], amount-input[data-amount-in-raw|data-amount-out-raw]로 판정한다.
// mock 경계: RPC(잔액·견적)와 0x 프록시는 전역 fetch 스텁(rpc-balance-stub, zerox-stub)이 받는다. 실제 0x API는 호출하지 않는다.
// - V3 받는 금액 지정 견적(quoteExactOutputSingle aggregate3)은 스텁 기본 규칙(defaultExactOutputQuoteRule)에서 모든 티어가 revert(no-route)다.
//   그래서 대부분의 exact-out 견적 success는 0x 스텁(buyAmount 요청에 sellAmount 응답)으로 만들고,
//   받는 칸 포커스 case 하나는 liquidExactOutputQuoteRule로 V3 경로 success를 만든다.
// - 0x의 보내는 금액 지정(sellAmount) 요청은 기본 응답 503(키 없음)이라 exact-in 견적은 V3 스텁 결과로 정해진다.

const CASE_TIMEOUT_MS = 30_000;

let rpc: BalanceRpcStub;

beforeEach(() => {
  rpc = installBalanceRpcStub();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  clearCookies();
});

type Side = "in" | "out";

const ETHEREUM_PINNED = PINNED_TOKENS_BY_CHAIN[mainnet.id];
const ETH = ETHEREUM_PINNED[0];
const WETH = ETHEREUM_PINNED[1];
const USDC = ETHEREUM_PINNED[2];
const DAI = ETHEREUM_PINNED[4];

// Ethereum 공식 주소(리터럴). V3 견적은 ETH를 WETH로 바꿔 요청한다.
const ETHEREUM_WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const ETHEREUM_USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

// 0x 받는 금액 지정 응답의 예상 보낼 양(18 decimals 보내는 토큰 기준 1.5)
const QUOTED_SELL_AMOUNT_18 = 1_500_000_000_000_000_000n;
const QUOTED_SELL_DISPLAY_18 = "1.5";

// 테스트 쪽 QuoterV2 ABI 리터럴(제품 config를 쓰지 않는다)
const STUB_QUOTER_EXACT_OUTPUT_ABI = parseAbi([
  "function quoteExactOutputSingle((address tokenIn, address tokenOut, uint256 amount, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountIn, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);

// ─── 화면 ─────────────────────────────────────────────────────────

function field(side: Side): HTMLElement {
  const found = screen
    .getAllByTestId("token-field")
    .find((element) => element.getAttribute("data-side") === side);
  if (!found) throw new Error(`token-field[data-side="${side}"]가 없다`);
  return found;
}

function specified(side: Side): string | null {
  return field(side).getAttribute("data-specified");
}

function tokenAddress(side: Side): string | null {
  return within(field(side)).getByTestId("token-button").getAttribute("data-token-address");
}

function amountInput(side: Side): HTMLInputElement {
  return within(field(side)).getByTestId("amount-input") as HTMLInputElement;
}

function amountInRaw(): string | null {
  return amountInput("in").getAttribute("data-amount-in-raw");
}

function amountOutRaw(): string | null {
  return amountInput("out").getAttribute("data-amount-out-raw");
}

function maxButton(side: Side): HTMLButtonElement | null {
  return within(field(side)).queryByTestId("max-button") as HTMLButtonElement | null;
}

function tokenModal(): HTMLElement | null {
  return screen.queryByTestId("token-modal");
}

function optionRow(address: string): HTMLElement {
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

async function chooseToken(side: Side, token: Token) {
  fireEvent.click(within(field(side)).getByTestId("token-button"));
  await waitUntil(() => expect(tokenModal()?.getAttribute("data-side")).toBe(side));
  fireEvent.click(optionRow(token.address));
  await waitUntil(() => expect(tokenModal()).toBeNull());
}

function typeInto(input: HTMLInputElement, value: string) {
  fireEvent.change(input, { target: { value } });
}

async function typeAndWait(side: Side, value: string) {
  typeInto(amountInput(side), value);
  await waitUntil(() => expect(amountInput(side).value).toBe(value));
}

function moveCaretToEnd(input: HTMLInputElement) {
  input.setSelectionRange(input.value.length, input.value.length);
}

// ─── 스텁 ─────────────────────────────────────────────────────────

function isExactOutZeroxRequest(request: ZeroxRequest): boolean {
  return request.query.buyAmount !== undefined;
}

// 0x 받는 금액 지정(buyAmount) 요청에 유동성 있는 응답을 준다. 보내는 금액 지정 요청은 기본 503 그대로다.
function respondExactOutZerox(sellAmount: bigint) {
  rpc.zerox.respondWhen(isExactOutZeroxRequest, zeroxReply.liquidity({ sellAmount }));
}

type ExactOutputQuoteCall = {
  tokenIn: Address;
  tokenOut: Address;
  amount: bigint;
  fee: number;
};

// RPC 스텁이 받은 HTTP 본문에서 aggregate3 안의 quoteExactOutputSingle 하위 호출을 디코드한다(받은 순서).
function exactOutputQuoteCalls(): ExactOutputQuoteCall[] {
  const found: ExactOutputQuoteCall[] = [];
  for (const call of rpc.fetchStub.calls()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(call.body);
    } catch {
      continue;
    }
    const items = (Array.isArray(parsed) ? parsed : [parsed]) as {
      method?: string;
      params?: unknown[];
    }[];
    for (const item of items) {
      if (item?.method !== "eth_call") continue;
      const data = (item.params?.[0] as { data?: Hex; input?: Hex } | undefined)?.data;
      if (!data) continue;
      let subcalls: readonly { target: Address; callData: Hex }[];
      try {
        const decoded = decodeFunctionData({ abi: multicall3Abi, data });
        if (decoded.functionName !== "aggregate3") continue;
        subcalls = decoded.args[0];
      } catch {
        continue;
      }
      for (const subcall of subcalls) {
        try {
          const decoded = decodeFunctionData({
            abi: STUB_QUOTER_EXACT_OUTPUT_ABI,
            data: subcall.callData,
          });
          const params = decoded.args[0];
          found.push({
            tokenIn: getAddress(params.tokenIn),
            tokenOut: getAddress(params.tokenOut),
            amount: params.amount,
            fee: params.fee,
          });
        } catch {
          // quoteExactOutputSingle이 아닌 하위 호출(slot0 등)
        }
      }
    }
  }
  return found;
}

// ─── 렌더 ─────────────────────────────────────────────────────────

function appConfig(connector?: CreateConnectorFn) {
  return createWagmiConfig({
    connectors: connector ? [connector] : [],
    storage: createNoopWagmiStorage(),
    multiInjectedProviderDiscovery: false,
  });
}

// 저장된 연결이 없는 앱. 커넥터가 없어 복원 시도가 곧 끝나고 미연결이 된다.
async function renderDisconnectedApp() {
  const view = renderApp({ config: appConfig(), initialChainId: mainnet.id });
  await waitUntil(() =>
    expect(screen.getByTestId("primary-button").getAttribute("data-state")).toBe("disconnected"),
  );
  expect(tokenAddress("in")).toBe(ETH.address);
  return view;
}

// wagmi mock 커넥터로 Ethereum에 연결된 앱
async function renderMockConnectedApp() {
  const view = renderApp({
    config: appConfig(mockConnector({ defaultConnected: true, reconnect: true })),
    initialChainId: mainnet.id,
  });
  await waitUntil(() =>
    expect(screen.getByTestId("primary-button").getAttribute("data-state")).not.toBe(
      "disconnected",
    ),
  );
  await waitUntil(() => expect(within(field("in")).queryByTestId("balance")).not.toBeNull());
  return view;
}

// 미연결 앱, 보내는 ETH, 받는 USDC. 받는 칸에 `amountOut`을 입력해 exact-out 견적(0x) success로 보내는 칸이 채워지기를 기다린다.
async function renderExactOutQuoted(amountOut = "1") {
  respondExactOutZerox(QUOTED_SELL_AMOUNT_18);
  const view = await renderDisconnectedApp();
  await chooseToken("out", USDC);
  await typeAndWait("out", amountOut);
  await waitUntil(() => expect(amountInRaw()).toBe(QUOTED_SELL_AMOUNT_18.toString()));
  expect(amountInput("in").value).toBe(QUOTED_SELL_DISPLAY_18);
  expect(specified("out")).toBe("true");
  expect(specified("in")).toBe("false");
  return view;
}

function resetSample() {
  cleanup();
  vi.unstubAllGlobals();
  clearCookies();
  rpc = installBalanceRpcStub();
}

describe("받는 금액 입력 — 마지막에 입력한 칸이 지정 금액이 되고 반대 칸은 견적으로 채워진다", () => {
  /**
   * @spec AC-001
   * @ac AC-001
   * @given Ethereum, 받는 칸 USDC 선택
   * @when 받는 칸 amount-input에 '1', '1,5', '1.2.3', 'a'를 차례로 입력한다
   * @then readOnly가 아니고 값이 F2 DoD-27·28 규칙대로 '1', '1.5', 이전 값 유지, 이전 값 유지다
   */
  it(
    "[AC-001] 받는 칸 금액 칸은 보내는 칸과 같은 입력 규칙으로 입력을 받는다",
    async () => {
      await renderDisconnectedApp();
      await chooseToken("out", USDC);
      expect(amountInput("out").readOnly).toBe(false);

      const samples = [
        { input: "1", expected: "1" },
        { input: "1,5", expected: "1.5" },
        { input: "1.2.3", expected: "1.5" },
        { input: "a", expected: "1.5" },
      ];
      for (const sample of samples) {
        typeInto(amountInput("out"), sample.input);
        await settlePendingWork();
        await waitUntil(() => expect(amountInput("out").value, sample.input).toBe(sample.expected));
        expect(amountInput("out").readOnly, sample.input).toBe(false);
      }
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-002
   * @ac AC-002
   * @given 페이지를 처음 연다
   * @when 받는 칸에 입력한 뒤 다시 보내는 칸에 입력한다
   * @then 처음 in data-specified=true·out=false, 받는 칸 입력 뒤 in=false·out=true, 보내는 칸 입력 뒤 다시 in=true·out=false다
   */
  it(
    "[AC-002] 처음은 exact-in이고 마지막에 입력한 칸이 지정 칸이 된다",
    async () => {
      await renderDisconnectedApp();
      expect(specified("in")).toBe("true");
      expect(specified("out")).toBe("false");

      await chooseToken("out", USDC);
      await typeAndWait("out", "1");
      expect(specified("in")).toBe("false");
      expect(specified("out")).toBe("true");

      await typeAndWait("in", "2");
      expect(specified("in")).toBe("true");
      expect(specified("out")).toBe("false");
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-004
   * @ac AC-004
   * @given exact-out으로 받는 칸 금액을 지정한 상태
   * @when ① 뒤집기를 누른다 ② 다시 지정한 뒤 받는 칸 토큰을 보내는 칸과 같은 토큰으로 골라 맞바꾼다
   * @then 각 경우 두 amount-input 값이 ''이고 in data-specified=true다
   */
  it(
    "[AC-004] 뒤집기와 맞바꿈 뒤에는 두 칸이 비고 exact-in이다",
    async () => {
      await renderDisconnectedApp();
      await chooseToken("out", USDC);
      await typeAndWait("out", "1");
      expect(specified("out")).toBe("true");

      // ① 뒤집기
      fireEvent.click(screen.getByTestId("flip-button"));
      await waitUntil(() => expect(tokenAddress("in")).toBe(USDC.address));
      expect(tokenAddress("out")).toBe(ETH.address);
      await waitUntil(() => expect(specified("in")).toBe("true"));
      expect(amountInput("in").value).toBe("");
      expect(amountInput("out").value).toBe("");

      // ② 다시 지정한 뒤 받는 칸에서 보내는 칸 토큰(USDC)을 골라 맞바꾼다
      await typeAndWait("out", "1");
      expect(specified("out")).toBe("true");
      await chooseToken("out", USDC);
      await waitUntil(() => expect(tokenAddress("in")).toBe(ETH.address));
      expect(tokenAddress("out")).toBe(USDC.address);
      await waitUntil(() => expect(specified("in")).toBe("true"));
      expect(amountInput("in").value).toBe("");
      expect(amountInput("out").value).toBe("");
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-005
   * @ac AC-005
   * @given exact-out, 받는 칸 WETH, 지정 금액 '1.1234567'
   * @when 받는 칸 토큰을 USDC(6 decimals)로 바꾼다
   * @then 받는 칸 값이 '1.123456'이고 out data-specified=true다
   */
  it(
    "[AC-005] 지정한 칸 토큰을 바꾸면 지정 금액을 유지하고 새 decimals를 넘는 자리를 자른다",
    async () => {
      expect(WETH.decimals).toBe(18);
      expect(USDC.decimals).toBe(6);
      await renderDisconnectedApp();
      await chooseToken("out", WETH);
      await typeAndWait("out", "1.1234567");
      expect(specified("out")).toBe("true");

      await chooseToken("out", USDC);

      expect(tokenAddress("out")).toBe(USDC.address);
      await waitUntil(() => expect(amountInput("out").value).toBe("1.123456"));
      expect(specified("out")).toBe("true");
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-005
   * @ac AC-005
   * @given exact-out 견적 success, 보내는 칸 WETH, 받는 칸 USDC
   * @when 보내는 칸 토큰을 DAI(받는 칸 토큰이 아닌 토큰)로 바꾼다
   * @then 받는 칸 값과 out data-specified=true가 그대로이고 새 토큰으로 quoteExactOutputSingle 요청이 나간다
   */
  it(
    "[AC-005] 지정하지 않은 칸 토큰을 바꾸면 지정 금액과 방향을 유지하고 견적을 다시 받는다",
    async () => {
      respondExactOutZerox(QUOTED_SELL_AMOUNT_18);
      await renderDisconnectedApp();
      await chooseToken("in", WETH);
      await chooseToken("out", USDC);
      await typeAndWait("out", "1");
      await waitUntil(() => expect(amountInRaw()).toBe(QUOTED_SELL_AMOUNT_18.toString()));
      const amountOut = parseUnits("1", USDC.decimals);
      expect(
        exactOutputQuoteCalls().some(
          (call) =>
            sameAddress(call.tokenIn, WETH.address) &&
            sameAddress(call.tokenOut, USDC.address) &&
            call.amount === amountOut,
        ),
      ).toBe(true);

      await chooseToken("in", DAI);

      expect(tokenAddress("in")).toBe(DAI.address);
      await waitUntil(() =>
        expect(
          exactOutputQuoteCalls().filter(
            (call) =>
              sameAddress(call.tokenIn, DAI.address) &&
              sameAddress(call.tokenOut, USDC.address) &&
              call.amount === amountOut,
          ).length,
        ).toBe(4),
      );
      expect(amountInput("out").value).toBe("1");
      expect(specified("out")).toBe("true");
      expect(specified("in")).toBe("false");
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-006
   * @ac AC-006
   * @given 연결 상태, exact-out 견적 success
   * @when 보내는 칸의 최대 버튼을 누른다
   * @then 받는 칸 token-field 안에 최대 버튼이 없고, 누른 뒤 보내는 칸 값이 F2 DoD-30~32 값이며 in data-specified=true다
   */
  it(
    "[AC-006] exact-out에서 보내는 칸 최대를 누르면 exact-in이 되고 받는 칸에는 최대 버튼이 없다",
    async () => {
      // 보내는 USDC 잔액 1,234.5 USDC. F2 DoD-30·32: ERC-20은 잔액 전체, 쉼표 없음, 끝의 0을 지운 문자열
      const USDC_BALANCE = 1_234_500_000n;
      const EXPECTED_MAX = "1234.5";
      const QUOTED_SELL_USDC = 1_100_000n;
      rpc.setBalances(balancesWith({ [USDC.address]: USDC_BALANCE }));
      respondExactOutZerox(QUOTED_SELL_USDC);
      await renderMockConnectedApp();
      await chooseToken("in", USDC);
      await chooseToken("out", DAI);
      await waitUntil(() =>
        expect(within(field("in")).getByTestId("balance").getAttribute("data-balance-raw")).toBe(
          USDC_BALANCE.toString(),
        ),
      );
      await typeAndWait("out", "1");
      await waitUntil(() => expect(amountInRaw()).toBe(QUOTED_SELL_USDC.toString()));
      expect(specified("out")).toBe("true");

      expect(maxButton("out")).toBeNull();
      const max = maxButton("in");
      expect(max).not.toBeNull();
      await waitUntil(() => expect(max!.disabled).toBe(false));

      fireEvent.click(max!);

      await waitUntil(() => expect(amountInput("in").value).toBe(EXPECTED_MAX));
      expect(specified("in")).toBe("true");
      expect(specified("out")).toBe("false");
      expect(maxButton("out")).toBeNull();
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-007
   * @ac AC-007
   * @given exact-out 지정 상태
   * @when 선택 체인을 Base로 바꾼다
   * @then 두 amount-input 값이 ''이고 in data-specified=true다
   */
  it(
    "[AC-007] 체인 변경 초기화는 두 칸을 비우고 exact-in으로 되돌린다",
    async () => {
      await renderDisconnectedApp();
      await chooseToken("out", USDC);
      await typeAndWait("out", "1");
      expect(specified("out")).toBe("true");

      await chooseChainFromDropdown(base);

      await waitUntil(() => expect(specified("in")).toBe("true"));
      expect(specified("out")).toBe("false");
      expect(amountInput("in").value).toBe("");
      expect(amountInput("out").value).toBe("");
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-031
   * @ac AC-031
   * @given exact-out 견적 success로 보내는 칸이 채워짐
   * @when 보내는 칸 amount-input에 포커스한다
   * @then selectionStart가 0이고 selectionEnd가 값 길이다
   */
  it(
    "[AC-031] 견적으로 채운 칸에 포커스하면 값 전체가 선택된다",
    async () => {
      await renderExactOutQuoted();
      const input = amountInput("in");
      moveCaretToEnd(input);
      expect(input.value.length).toBeGreaterThan(0);

      input.focus();

      expect(document.activeElement).toBe(input);
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(input.value.length);
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-031
   * @ac AC-031
   * @given 보내는 칸이 견적으로 채워지고 포커스로 전체 선택됨
   * @when '2'를 입력한다
   * @then 보내는 칸 값이 '2'이고 in data-specified=true, out data-specified=false이며, 보내는 칸 data-amount-in-raw가 없고, 새 exact-in 견적 뒤 받는 칸 data-amount-out-raw가 보내는 금액 2(raw)로 요청한 quoteExactInputSingle 결과다
   */
  it(
    "[AC-031] 전체 선택 상태에서 규칙에 맞는 입력은 값을 바꾸고 그 칸을 지정 칸으로 만든다",
    async () => {
      await renderExactOutQuoted();
      const input = amountInput("in");
      input.focus();
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(input.value.length);

      typeInto(input, "2");

      await waitUntil(() => expect(amountInput("in").value).toBe("2"));
      expect(specified("in")).toBe("true");
      expect(specified("out")).toBe("false");
      expect(amountInRaw()).toBeNull();

      const amountIn = parseUnits("2", ETH.decimals);
      const expected = bestStubQuote(rpc.quoteRule(), {
        chainId: mainnet.id,
        tokenIn: ETHEREUM_WETH,
        tokenOut: ETHEREUM_USDC,
        amountIn,
      });
      if (!expected) throw new Error("스텁 견적 규칙에 성공 티어가 없다");
      await waitUntil(() =>
        expect(rpc.requests(matchQuote.input({ amountIn })).length).toBeGreaterThan(0),
      );
      await waitUntil(() => expect(amountOutRaw()).toBe(expected.amountOut.toString()));
      expect(amountInRaw()).toBeNull();
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-031
   * @ac AC-031
   * @given 보내는 칸에 입력한 exact-in 견적 success로 받는 칸이 채워짐
   * @when 받는 칸 amount-input에 포커스하고 '2'를 입력한다
   * @then 포커스 직후 받는 칸 selectionStart가 0, selectionEnd가 값 길이이고, 입력 뒤 받는 칸 값이 '2', out data-specified=true, in data-specified=false이며 exact-out 견적 뒤 보내는 칸에 data-amount-in-raw가 생긴다
   */
  it(
    "[AC-031] exact-in 견적으로 채운 받는 칸도 포커스하면 전체 선택되고 입력하면 지정 칸이 된다",
    async () => {
      // 이 case의 exact-out 견적은 V3 경로다(0x는 기본 503). 네 티어 모두 성공하는 받는 금액 지정 규칙을 쓴다.
      rpc.setExactOutputQuoteRule(liquidExactOutputQuoteRule);
      await renderDisconnectedApp();
      await chooseToken("out", USDC);
      await typeAndWait("in", "1");
      await waitUntil(() => expect(amountOutRaw()).not.toBeNull());
      const output = amountInput("out");
      expect(output.value.length).toBeGreaterThan(0);
      moveCaretToEnd(output);

      output.focus();

      expect(output.selectionStart).toBe(0);
      expect(output.selectionEnd).toBe(output.value.length);

      typeInto(output, "2");

      await waitUntil(() => expect(amountInput("out").value).toBe("2"));
      expect(specified("out")).toBe("true");
      expect(specified("in")).toBe("false");
      const amount = parseUnits("2", USDC.decimals);
      const expected = bestStubExactOutputQuote(rpc.exactOutputQuoteRule(), {
        chainId: mainnet.id,
        tokenIn: ETHEREUM_WETH,
        tokenOut: ETHEREUM_USDC,
        amount,
      });
      if (!expected) throw new Error("스텁 받는 금액 지정 견적 규칙에 성공 티어가 없다");
      await waitUntil(() =>
        expect(rpc.requests(matchExactOutputQuote.input({ amount })).length).toBeGreaterThan(0),
      );
      await waitUntil(() => expect(amountInRaw()).toBe(expected.amountIn.toString()));
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-031
   * @ac AC-031
   * @given exact-in 견적 success로 받는 칸 표시값이 천 단위 쉼표가 있는 '1,234.5'다
   * @when 받는 칸에 포커스한 뒤 커서를 끝으로 옮겨 ① ','를 덧붙인다 ② (①의 결과 상태에서) '6'을 덧붙인다
   * @then 포커스 직후 받는 칸 값이 '1234.5'다. ① 고친 문자열 '1234.5,'는 쉼표가 소수점으로 바뀌어 소수점이 둘이 되므로 거절되고, 받는 칸 값 '1234.5', data-amount-out-raw 1234500000, in data-specified=true, out data-specified=false가 그대로다 ② 고친 문자열 '1234.56'이 반영돼 받는 칸 값이 '1234.56', 받는 칸 data-amount-out-raw가 1234560000, out data-specified=true, in data-specified=false다
   */
  it(
    "[AC-031] 천 단위 쉼표가 있는 견적 값을 일부 고치면 쉼표를 뺀 값 기준으로 반영된다",
    async () => {
      // 모든 티어가 1,234.5 USDC(6 decimals)를 돌려준다.
      const FIXED_AMOUNT_OUT = 1_234_500_000n;
      rpc.setQuoteRule({
        quote: () => ({
          status: "ok",
          amountOut: FIXED_AMOUNT_OUT,
          sqrtPriceX96After: DEFAULT_SQRT_PRICE_X96_AFTER,
        }),
        slot0: defaultQuoteRule.slot0,
      });
      await renderDisconnectedApp();
      await chooseToken("out", USDC);
      await typeAndWait("in", "1");
      await waitUntil(() => expect(amountOutRaw()).toBe(FIXED_AMOUNT_OUT.toString()));
      const output = amountInput("out");
      expect(output.value).toBe("1,234.5");

      output.focus();
      expect(document.activeElement).toBe(output);
      expect(output.value).toBe("1234.5");
      moveCaretToEnd(output);
      expect(output.selectionStart).toBe(output.value.length);

      // ① ','를 덧붙인다: '1234.5,'는 쉼표가 소수점으로 바뀌어 소수점이 둘이 되므로 거절된다.
      typeInto(output, "1234.5,");
      await settlePendingWork();

      expect(amountInput("out").value).toBe("1234.5");
      expect(amountOutRaw()).toBe(FIXED_AMOUNT_OUT.toString());
      expect(specified("in")).toBe("true");
      expect(specified("out")).toBe("false");

      // ② '6'을 덧붙인다: '1234.56'이 반영되고 받는 칸이 지정 칸이 된다.
      moveCaretToEnd(amountInput("out"));
      typeInto(amountInput("out"), "1234.56");

      await waitUntil(() => expect(amountInput("out").value).toBe("1234.56"));
      expect(amountOutRaw()).toBe(parseUnits("1234.56", USDC.decimals).toString());
      expect(amountOutRaw()).toBe("1234560000");
      expect(specified("out")).toBe("true");
      expect(specified("in")).toBe("false");
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-031
   * @ac AC-031
   * @given exact-in 견적 success로 받는 칸 표시값이 '2,500'(모든 티어 2,500 USDC)이다
   * @when ① 받는 칸에 포커스한다 ② 포커스를 둔 채 견적 규칙을 3,500 USDC로 바꾸고 15초 갱신을 진행한다 ③ 입력 없이 blur한다
   * @then ① 값이 '2500'이고 selectionStart=0, selectionEnd=4이며 data-amount-out-raw는 2500000000 그대로 ② 값이 '3500'(쉼표 없음)이고 data-amount-out-raw가 3500000000 ③ 값이 '3,500'이고 data-amount-out-raw가 3500000000 그대로다. 세 시점 모두 in data-specified=true, out data-specified=false다
   */
  it(
    "[AC-031] 견적으로 채운 칸은 포커스 중 천 단위 쉼표 없이 표시되고 갱신에도 유지되며 blur하면 돌아온다",
    async () => {
      // 15초 주기 갱신을 진행하려고 주기 타이머와 시계만 가짜로 둔다(exact-output-quote.test.tsx와 같은 방식).
      const REFETCH_MS = 15_000;
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
      const fixedQuoteRule = (amountOut: bigint) => ({
        quote: () => ({
          status: "ok" as const,
          amountOut,
          sqrtPriceX96After: DEFAULT_SQRT_PRICE_X96_AFTER,
        }),
        slot0: defaultQuoteRule.slot0,
      });
      const FIRST_AMOUNT_OUT = 2_500_000_000n;
      const REFRESHED_AMOUNT_OUT = 3_500_000_000n;
      rpc.setQuoteRule(fixedQuoteRule(FIRST_AMOUNT_OUT));
      await renderDisconnectedApp();
      await chooseToken("out", USDC);
      await typeAndWait("in", "1");
      await waitUntil(() => expect(amountOutRaw()).toBe(FIRST_AMOUNT_OUT.toString()));
      const output = amountInput("out");
      expect(output.value).toBe("2,500");
      moveCaretToEnd(output);

      // ① 포커스
      output.focus();

      expect(document.activeElement).toBe(output);
      expect(output.value).toBe("2500");
      expect(output.selectionStart).toBe(0);
      expect(output.selectionEnd).toBe(4);
      expect(amountOutRaw()).toBe(FIRST_AMOUNT_OUT.toString());
      expect(specified("in")).toBe("true");
      expect(specified("out")).toBe("false");

      // ② 포커스를 둔 채 견적 규칙을 바꾸고 15초 갱신을 진행한다.
      const amountIn = parseUnits("1", ETH.decimals);
      const lastQuote = rpc.requests(matchQuote.input({ amountIn })).at(-1);
      if (!lastQuote) throw new Error("exact-in 견적 요청이 없다");
      rpc.setQuoteRule(fixedQuoteRule(REFRESHED_AMOUNT_OUT));
      await advanceFakeTimeTo(lastQuote.at + REFETCH_MS);

      await waitUntil(() => expect(amountOutRaw()).toBe(REFRESHED_AMOUNT_OUT.toString()));
      expect(document.activeElement).toBe(amountInput("out"));
      expect(amountInput("out").value).toBe("3500");
      expect(specified("in")).toBe("true");
      expect(specified("out")).toBe("false");

      // ③ 입력 없이 blur
      amountInput("out").blur();
      await settlePendingWork();

      expect(document.activeElement).not.toBe(amountInput("out"));
      expect(amountInput("out").value).toBe("3,500");
      expect(amountOutRaw()).toBe(REFRESHED_AMOUNT_OUT.toString());
      expect(specified("in")).toBe("true");
      expect(specified("out")).toBe("false");
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-031
   * @ac AC-031
   * @given 보내는 칸 견적 값 '1.5'에 포커스한 뒤 커서를 끝으로 옮김
   * @when '3'을 덧붙인다
   * @then 보내는 칸 값이 '1.53'이고 in data-specified=true다
   */
  it(
    "[AC-031] 선택을 풀고 일부를 고치면 고친 문자열 전체에 입력 규칙을 적용한다",
    async () => {
      await renderExactOutQuoted();
      const input = amountInput("in");
      expect(input.value).toBe("1.5");
      input.focus();
      moveCaretToEnd(input);
      expect(input.selectionStart).toBe(input.value.length);

      typeInto(input, "1.53");

      await waitUntil(() => expect(amountInput("in").value).toBe("1.53"));
      expect(specified("in")).toBe("true");
      expect(specified("out")).toBe("false");
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-031
   * @ac AC-031
   * @given 보내는 칸이 견적으로 채워지고 전체 선택됨
   * @when 'a'를 입력하고, 선택을 풀어 소수점 하나를 더 넣는다
   * @then 두 경우 모두 보내는 칸 값이 견적 값 그대로이고 out data-specified=true다
   */
  it(
    "[AC-031] 규칙상 반영되지 않는 입력이면 값과 지정 방향이 그대로다",
    async () => {
      for (const sample of ["a", "second-decimal-point"]) {
        await renderExactOutQuoted();
        const input = amountInput("in");
        input.focus();
        expect(input.selectionStart, sample).toBe(0);
        expect(input.selectionEnd, sample).toBe(input.value.length);

        if (sample === "a") {
          typeInto(input, "a");
        } else {
          moveCaretToEnd(input);
          typeInto(input, `${QUOTED_SELL_DISPLAY_18}.`);
        }
        await settlePendingWork();

        expect(amountInput("in").value, sample).toBe(QUOTED_SELL_DISPLAY_18);
        expect(amountInRaw(), sample).toBe(QUOTED_SELL_AMOUNT_18.toString());
        expect(specified("out"), sample).toBe("true");
        expect(specified("in"), sample).toBe("false");
        expect(amountInput("out").value, sample).toBe("1");
        resetSample();
      }
    },
    CASE_TIMEOUT_MS,
  );

  /**
   * @spec AC-031
   * @ac AC-031
   * @given exact-out으로 받는 칸 값 '1.5'를 입력한 뒤 포커스를 뺌
   * @when 받는 칸 amount-input에 다시 포커스한다
   * @then selectionStart와 selectionEnd가 같다
   */
  it(
    "[AC-031] 지정한 칸에 포커스하면 값을 선택하지 않는다",
    async () => {
      await renderDisconnectedApp();
      await chooseToken("out", USDC);
      const output = amountInput("out");
      output.focus();
      await typeAndWait("out", "1.5");
      expect(specified("out")).toBe("true");
      output.blur();
      expect(document.activeElement).not.toBe(output);

      output.focus();

      expect(document.activeElement).toBe(output);
      expect(output.selectionStart).toBe(output.selectionEnd);
    },
    CASE_TIMEOUT_MS,
  );
});
