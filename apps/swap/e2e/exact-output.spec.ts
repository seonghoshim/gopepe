import type { Address } from "viem";

import { expect, test } from "@playwright/test";
import { mainnet } from "viem/chains";

import { E2E_MOCK_ACCOUNT } from "../config/e2e-mock";
import { NATIVE_ETH_ADDRESS, TOKENS_BY_CHAIN } from "../config/tokens";
import {
  ANVIL_WARM_UP_TIMEOUT_MS,
  QUOTE_WARM_UP_TIMEOUT_MS,
  readErc20Balance,
  readEthBalance,
  revertAnvilSnapshot,
  takeAnvilSnapshot,
  warmUpTokenBalances,
} from "./support/anvil";
import { primaryButton } from "./support/app";
import { ALLOWANCE_SETTLE_TIMEOUT_MS, TX_SETTLE_TIMEOUT_MS } from "./support/approve-swap";
import { readWalletRequestCount } from "./support/batch-calls";
import {
  enterExactOutputSwap,
  expectedExactOutputZeroExTransaction,
  quoteExactOutputEachTierDirectly,
  readAmountInputSelection,
  readMinimumExactOutputAmountIn,
} from "./support/exact-output";
import { expectEnabledNativeEthPrimaryState } from "./support/native-eth";
import { amountInput, tokenField } from "./support/swap-form";
import { expectTxStatus } from "./support/tx-status";
import {
  ZEROX_QUOTE_SETTLE_TIMEOUT_MS,
  installFakeZeroExExecutor,
  normalizeCall,
  normalizeExpected,
  quoteRoute,
  readWalletRequestsSince,
  readZeroExStubRequests,
  resetZeroExStub,
  setZeroExStubRules,
} from "./support/zerox";

// exact-output E2E(Phase 5).
// 판정: 화면은 `token-field[data-specified]`, 금액 칸 `data-amount-in-raw`, 경로 행 `data-source`, 주 버튼 `data-state`,
// `tx-status`의 `data-status`·`data-kind`로, 잔액은 러너가 anvil에서 직접 읽은 값으로 판정한다. 문구는 판정에 쓰지 않는다.
// 경계: mock 커넥터 + anvil 포크(V3는 실제 풀·SwapRouter02로 체결) + E2E 빌드 전용 0x 상류 스텁 + 러너→anvil 준비
// (AllowanceHolder 주소 가짜 실행기·조달, snapshot/revert). `page.route`는 쓰지 않는다.
// 미검증: 실제 0x API·실제 AllowanceHolder·Base·Arbitrum.
// 격리: 테스트별 브라우저 컨텍스트, 테스트마다 snapshot을 잡고 끝에 revert, `workers: 1`. Ethereum만.

// Ethereum 메인넷 토큰 주소(리터럴). 기대값 계산은 제품 config를 거치지 않는다.
const ETH = NATIVE_ETH_ADDRESS;
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const USDC_DECIMALS = 6;

// 지정 받는 금액: 100 USDC. mock 계정 ETH 잔액으로 충분히 낼 수 있는 크기다.
const AMOUNT_OUT_RAW = 100_000_000n;
// 0x 가짜 실행기에 조달하는 USDC: 10000 USDC.
const EXECUTOR_USDC_RAW = 10_000_000_000n;

const SEND_TRANSACTION_METHODS = ["eth_sendTransaction", "wallet_sendTransaction"];

const SNAPSHOT_ERC20_ADDRESSES = TOKENS_BY_CHAIN[mainnet.id]
  .map((token) => token.address)
  .filter((address) => address.toLowerCase() !== NATIVE_ETH_ADDRESS.toLowerCase());

const RAW_INTEGER_PATTERN = /^[1-9]\d*$/;

test.describe("받는 금액 지정 E2E — 받을 양을 입력하고 그 양을 정확히 받는다", () => {
  // 러너가 포크를 미리 데운다(판정에 쓰지 않음). 모달의 토큰 잔액 일괄 읽기와 WETH→USDC 받는 금액 지정 견적 경로를
  // 올려 두어 앱 요청이 프록시 상류 시간 제한(5초) 안에 끝나게 한다.
  test.beforeAll(async () => {
    test.setTimeout(ANVIL_WARM_UP_TIMEOUT_MS + 2 * QUOTE_WARM_UP_TIMEOUT_MS);
    await warmUpTokenBalances(E2E_MOCK_ACCOUNT, SNAPSHOT_ERC20_ADDRESSES);
    await quoteExactOutputEachTierDirectly(WETH, USDC, AMOUNT_OUT_RAW);
  });

  // 테스트마다 anvil 상태를 새로 잡고 끝에 되돌린다(revert 결과 `true` 단정). 0x 스텁 규칙·기록도 비운다.
  let snapshotId: string | null = null;

  test.beforeEach(async () => {
    await resetZeroExStub();
    snapshotId = await takeAnvilSnapshot();
  });

  test.afterEach(async () => {
    await resetZeroExStub();
    const id = snapshotId;
    snapshotId = null;
    expect(id, "beforeEach에서 잡은 snapshot id").not.toBeNull();
    if (id === null) return;
    expect(await revertAnvilSnapshot(id), "evm_revert 결과").toBe(true);
  });

  /**
   * @spec AC-001 AC-002 AC-003 AC-021
   * @ac AC-001 AC-002 AC-003 AC-021
   * @given mock 커넥터 연결, anvil 포크, ETH→USDC, 0x 스텁은 no-route
   * @when 받는 칸에 금액을 입력하고 견적 뒤 스왑한다
   * @then out data-specified=true, 보내는 칸 data-amount-in-raw가 있고, 성공 뒤 USDC 잔액 증가량이 지정 금액과 같다
   */
  test("[AC-001][AC-002][AC-003][AC-021] 받는 칸에 금액을 넣어 V3로 스왑하면 받는 토큰이 그 금액만큼 늘어난다", async ({
    page,
  }) => {
    // given: 0x 스텁 규칙 없음(no-route, beforeEach에서 비움), 러너가 읽은 ETH 잔액이 있다
    expect(await readEthBalance(E2E_MOCK_ACCOUNT), "mock 계정 ETH 잔액").toBeGreaterThan(0n);

    // when: 연결 뒤 ETH→USDC를 고르고 받는 칸에 금액을 입력한다(AC-001: 받는 칸이 입력을 받는다)
    await enterExactOutputSwap(page, {
      tokenIn: ETH,
      tokenOut: USDC,
      amountOutRaw: AMOUNT_OUT_RAW,
      decimalsOut: USDC_DECIMALS,
    });

    // then(AC-002): 받는 칸이 지정 칸이고 보내는 칸은 아니다
    await expect(tokenField(page, "out")).toHaveAttribute("data-specified", "true");
    await expect(tokenField(page, "in")).toHaveAttribute("data-specified", "false");
    await expect(amountInput(page, "out")).toHaveAttribute(
      "data-amount-out-raw",
      AMOUNT_OUT_RAW.toString(),
    );

    // then(AC-003): 견적 뒤 보내는 칸에 예상 보낼 양 raw가 있고, 선택 경로는 V3다
    await expect(amountInput(page, "in")).toHaveAttribute(
      "data-amount-in-raw",
      RAW_INTEGER_PATTERN,
      { timeout: ZEROX_QUOTE_SETTLE_TIMEOUT_MS },
    );
    await expect(amountInput(page, "in")).not.toHaveValue("");
    await expect(quoteRoute(page)).toHaveAttribute("data-source", "v3");

    // when: swap-ready 주 버튼을 누른다
    await expectEnabledNativeEthPrimaryState(page, "swap-ready", ALLOWANCE_SETTLE_TIMEOUT_MS);
    const usdcBefore = await readErc20Balance(E2E_MOCK_ACCOUNT, USDC);
    await primaryButton(page).click();
    await expectTxStatus(page, { status: "success", kind: "swap" }, TX_SETTLE_TIMEOUT_MS);

    // then(AC-021): 러너가 anvil에서 읽은 USDC 잔액 증가량이 지정 받는 금액과 같다
    const usdcAfter = await readErc20Balance(E2E_MOCK_ACCOUNT, USDC);
    expect(usdcAfter - usdcBefore, `USDC 잔액 증가량 (전 ${usdcBefore}, 후 ${usdcAfter})`).toBe(
      AMOUNT_OUT_RAW,
    );
  });

  /**
   * @spec AC-009 AC-024
   * @ac AC-009 AC-024
   * @given 0x 프록시 업스트림 스텁(buyAmount 응답, V3보다 덜 보냄)
   * @when 받는 칸에 금액을 입력하고 스왑한다
   * @then 업스트림 요청 쿼리에 buyAmount가 있고 sellAmount가 없으며 보낸 트랜잭션 to·data·value가 스텁 transaction과 같다
   */
  test("[AC-009][AC-024] 0x가 선택되면 buyAmount로 견적을 받고 /quote transaction을 그대로 보낸다", async ({
    page,
  }) => {
    // given: 러너가 직접 읽은 V3 최소 필요 입력량보다 1% 적게 보내는 0x 스텁 규칙(ETH→USDC)과 가짜 실행기·USDC 조달
    const v3AmountIn = await readMinimumExactOutputAmountIn(WETH, USDC, AMOUNT_OUT_RAW);
    const zeroExSellAmount = (v3AmountIn * 99n) / 100n;
    expect(zeroExSellAmount > 0n && zeroExSellAmount < v3AmountIn, "0x 보낼 양 < V3").toBe(true);
    await setZeroExStubRules([
      {
        sellToken: ETH,
        buyToken: USDC,
        // exact-in 응답용 필드(이 테스트는 buyAmount 요청만 쓴다)
        buyAmount: AMOUNT_OUT_RAW.toString(),
        minBuyAmount: AMOUNT_OUT_RAW.toString(),
        sellAmount: zeroExSellAmount.toString(),
      },
    ]);
    await installFakeZeroExExecutor({ token: USDC, amount: EXECUTOR_USDC_RAW });
    const expectedTransaction = expectedExactOutputZeroExTransaction({
      sellToken: ETH,
      sellAmount: zeroExSellAmount,
      buyToken: USDC,
      buyAmount: AMOUNT_OUT_RAW,
      nativeIn: true,
    });

    // when(1): 받는 칸에 금액을 입력한다. 선택 경로가 0x이고 주 버튼이 swap-ready가 된다
    await enterExactOutputSwap(page, {
      tokenIn: ETH,
      tokenOut: USDC,
      amountOutRaw: AMOUNT_OUT_RAW,
      decimalsOut: USDC_DECIMALS,
    });
    await expect(tokenField(page, "out")).toHaveAttribute("data-specified", "true");
    await expect(quoteRoute(page)).toHaveAttribute("data-source", "0x", {
      timeout: ZEROX_QUOTE_SETTLE_TIMEOUT_MS,
    });
    await expect(amountInput(page, "in")).toHaveAttribute(
      "data-amount-in-raw",
      zeroExSellAmount.toString(),
    );
    await expectEnabledNativeEthPrimaryState(page, "swap-ready", ALLOWANCE_SETTLE_TIMEOUT_MS);

    // when(2): 클릭 직전 지갑 요청 기록 길이를 잡고 스왑을 보낸다
    const requestCountBeforeSwap = await readWalletRequestCount(page);
    await primaryButton(page).click();
    await expectTxStatus(page, { status: "success", kind: "swap" }, TX_SETTLE_TIMEOUT_MS);

    // then(AC-009): 스텁이 받은 상류 요청은 모두 buyAmount = 지정 금액이고 sellAmount가 없다. 연결 상태라 /quote가 있다
    const upstream = await readZeroExStubRequests();
    expect(upstream.length, "0x 상류 요청 수").toBeGreaterThan(0);
    for (const request of upstream) {
      expect(request.query.buyAmount, `${request.path} buyAmount`).toBe(AMOUNT_OUT_RAW.toString());
      expect(request.query, `${request.path} 쿼리에 sellAmount 없음`).not.toHaveProperty(
        "sellAmount",
      );
    }
    expect(
      upstream.some((request) => request.path.endsWith("/quote")),
      "연결 상태의 /quote 요청",
    ).toBe(true);

    // then(AC-024): 클릭 뒤 지갑 전송 요청의 to·data·value가 스텁 /quote transaction과 같다
    const sendRequests = (await readWalletRequestsSince(page, requestCountBeforeSwap)).filter(
      (request) => SEND_TRANSACTION_METHODS.includes(request.method),
    );
    expect(sendRequests.length, "스왑 클릭 뒤 지갑 전송 요청 수").toBeGreaterThan(0);
    for (const request of sendRequests) {
      const [call] = request.params as [{ to?: string; data?: string; value?: string }];
      expect(normalizeCall(call), "지갑 전송 to·data·value").toEqual(
        normalizeExpected(expectedTransaction),
      );
    }
  });

  /**
   * @spec AC-031
   * @ac AC-031
   * @given 받는 칸 지정으로 보내는 칸이 견적으로 채워짐
   * @when 보내는 칸을 클릭하고 '1'을 입력한다
   * @then 클릭 직후 선택 범위가 값 전체이고 입력 뒤 보내는 칸 값이 '1', in data-specified=true다
   */
  test("[AC-031] 견적으로 채운 칸을 클릭하면 값 전체가 선택되고 입력하면 바뀐다", async ({
    page,
  }) => {
    // given: 받는 칸을 지정해 보내는 칸이 견적(V3)으로 채워진다
    await enterExactOutputSwap(page, {
      tokenIn: ETH,
      tokenOut: USDC,
      amountOutRaw: AMOUNT_OUT_RAW,
      decimalsOut: USDC_DECIMALS,
    });
    await expect(amountInput(page, "in")).toHaveAttribute(
      "data-amount-in-raw",
      RAW_INTEGER_PATTERN,
      { timeout: ZEROX_QUOTE_SETTLE_TIMEOUT_MS },
    );
    await expect(amountInput(page, "in")).not.toHaveValue("");
    await expect(tokenField(page, "in")).toHaveAttribute("data-specified", "false");

    // when(1): 보내는 칸을 클릭한다
    await amountInput(page, "in").click();

    // then: 클릭 직후 선택 범위가 값 전체다
    const selection = await readAmountInputSelection(page, "in");
    expect(selection.length, "보내는 칸 값 길이").toBeGreaterThan(0);
    expect(selection, "클릭 직후 선택 범위").toEqual({
      start: 0,
      end: selection.length,
      length: selection.length,
    });

    // when(2): '1'을 입력한다
    await page.keyboard.type("1");

    // then: 보내는 칸 값이 '1'이고 보내는 칸이 지정 칸이 된다
    await expect(amountInput(page, "in")).toHaveValue("1");
    await expect(tokenField(page, "in")).toHaveAttribute("data-specified", "true");
    await expect(tokenField(page, "out")).toHaveAttribute("data-specified", "false");
  });
});
