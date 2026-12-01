import type { Address } from "viem";

import { expect, test } from "@playwright/test";
import { maxUint256 } from "viem";
import { mainnet } from "viem/chains";

import { E2E_MOCK_ACCOUNT } from "../config/e2e-mock";
import { NATIVE_ETH_ADDRESS, TOKENS_BY_CHAIN } from "../config/tokens";
import {
  ANVIL_WARM_UP_TIMEOUT_MS,
  QUOTE_WARM_UP_TIMEOUT_MS,
  approveWarmUpRequest,
  readErc20Allowance,
  readErc20Balance,
  revertAnvilSnapshot,
  setErc20Balance,
  takeAnvilSnapshot,
  warmUpEstimateGas,
  warmUpSwapQuote,
  warmUpTokenBalances,
} from "./support/anvil";
import { primaryButton } from "./support/app";
import {
  ALLOWANCE_SETTLE_TIMEOUT_MS,
  TX_SETTLE_TIMEOUT_MS,
  expectEnabledPrimaryState,
} from "./support/approve-swap";
import {
  enableAtomicBatch,
  expectEnabledBatchReady,
  readWalletRequestCount,
  setBatchDelegation,
} from "./support/batch-calls";
import { expectTxStatus, txStatus } from "./support/tx-status";
import {
  ZEROX_ALLOWANCE_HOLDER,
  ZEROX_QUOTE_SETTLE_TIMEOUT_MS,
  enterZeroExPair,
  expectedZeroExTransaction,
  installFakeZeroExExecutor,
  maxApproveToAllowanceHolderData,
  normalizeCall,
  normalizeExpected,
  quoteRoute,
  readWalletRequestsSince,
  resetZeroExStub,
  setZeroExStubRules,
} from "./support/zerox";

// zerox-quote E2E(T-17).
// 경계: mock 커넥터 + E2E 빌드 전용 0x 상류 스텁(서버 쪽 고정 응답) + 러너→anvil 준비
// (AllowanceHolder 주소 가짜 실행기, 조달, 잔액, Simple7702 위임 표식, snapshot/revert). `page.route`는 쓰지 않는다.
// 미검증: 실제 0x API·실제 AllowanceHolder·Base·Arbitrum은 증명하지 못한다.
// 격리: 테스트별 브라우저 컨텍스트, 테스트마다 snapshot을 잡고 끝에 revert, `workers: 1`. Ethereum만.

// Ethereum 메인넷 토큰 주소(리터럴). 기대값 계산은 제품 config를 거치지 않는다.
// V3 no-route 표본: 포크 블록에서 네 티어 모두 풀이 없는 DAI→PENDLE(`e2e/quote.spec.ts` EC-4 표본, 계획 T-1 (b)).
const DAI: Address = "0x6B175474E89094C44Da98b954EedeAC495271d0F";
const PENDLE: Address = "0x808507121B80c02388fAd14726482e061B8da827";
const PENDLE_SEARCH_QUERY = "PENDLE";
const DAI_DECIMALS = 18;

// 보내는 금액 1 DAI, 주입 DAI 잔액 1000 DAI(잔액 부족이 앞서지 않는다).
const AMOUNT_IN_RAW = 1_000_000_000_000_000_000n;
const DAI_BALANCE_RAW = 1_000_000_000_000_000_000_000n;
// 스텁 고정 응답의 수령량 100 PENDLE, 최소 수령량 99.5 PENDLE(0.5%). 가짜 실행기에 1000 PENDLE을 조달한다.
// 수령량을 보내는 금액의 USD보다 크게 두어 가격 영향이 `price-impact-too-high`로 막지 않게 한다(DoD-17은 이 파일의 판정 밖).
const BUY_AMOUNT_RAW = 100_000_000_000_000_000_000n;
const MIN_BUY_AMOUNT_RAW = 99_500_000_000_000_000_000n;
const EXECUTOR_PENDLE_RAW = 1_000_000_000_000_000_000_000n;

const ZEROX_RULE = {
  sellToken: DAI,
  buyToken: PENDLE,
  buyAmount: BUY_AMOUNT_RAW.toString(),
  minBuyAmount: MIN_BUY_AMOUNT_RAW.toString(),
};

const EXPECTED_TRANSACTION = expectedZeroExTransaction({
  sellToken: DAI,
  sellAmount: AMOUNT_IN_RAW,
  buyToken: PENDLE,
  buyAmount: BUY_AMOUNT_RAW,
});

const SEND_TRANSACTION_METHODS = ["eth_sendTransaction", "wallet_sendTransaction"];

// 배치 전송이 끝난 상태(pending을 벗어난 상태). 판정이 아니라 클릭 뒤 지갑 요청이 모두 나올 때까지의 대기에 쓴다.
const SETTLED_TX_STATUS =
  /^(success|rejected|chain-switch-failed|send-failed|reverted|receipt-failed|replaced)$/;

const SNAPSHOT_ERC20_ADDRESSES = TOKENS_BY_CHAIN[mainnet.id]
  .map((token) => token.address)
  .filter((address) => address.toLowerCase() !== NATIVE_ETH_ADDRESS.toLowerCase());

// 준비: 0x 스텁 규칙(DAI→PENDLE 성공), AllowanceHolder 주소 가짜 실행기·PENDLE 조달, mock 계정 DAI 잔액.
// AllowanceHolder 대상 allowance가 보내는 금액보다 작아 승인이 필요한지 확인한다.
async function prepareZeroExPair(): Promise<void> {
  await setZeroExStubRules([ZEROX_RULE]);
  await installFakeZeroExExecutor({ token: PENDLE, amount: EXECUTOR_PENDLE_RAW });
  await setErc20Balance(E2E_MOCK_ACCOUNT, DAI, DAI_BALANCE_RAW);
  expect(await readErc20Balance(E2E_MOCK_ACCOUNT, DAI), "주입한 DAI 잔액").toBe(DAI_BALANCE_RAW);
  const allowance = await readErc20Allowance(E2E_MOCK_ACCOUNT, DAI, ZEROX_ALLOWANCE_HOLDER);
  expect(allowance < AMOUNT_IN_RAW, "AllowanceHolder allowance < amountInRaw").toBe(true);
}

test.describe("0x 경로 스왑 — 직접 풀이 없는 페어도 0x 견적으로 승인하고 스왑할 수 있다", () => {
  // 러너가 포크를 미리 데운다(판정에 쓰지 않음). 모달의 토큰 잔액 일괄 읽기, DAI→PENDLE V3 견적 경로(no-route),
  // AllowanceHolder 대상 approve 추정 경로를 올려 두어 앱 요청이 프록시 상류 시간 제한(5초) 안에 끝나게 한다.
  test.beforeAll(async () => {
    test.setTimeout(ANVIL_WARM_UP_TIMEOUT_MS + 2 * QUOTE_WARM_UP_TIMEOUT_MS);
    await warmUpTokenBalances(E2E_MOCK_ACCOUNT, SNAPSHOT_ERC20_ADDRESSES);
    await warmUpSwapQuote(DAI, PENDLE, AMOUNT_IN_RAW);
    await warmUpEstimateGas(
      E2E_MOCK_ACCOUNT,
      approveWarmUpRequest(DAI, ZEROX_ALLOWANCE_HOLDER, AMOUNT_IN_RAW),
    );
  });

  // 테스트마다 anvil 상태를 새로 잡고 끝에 되돌린다. revert로 가짜 실행기 코드·조달, 잔액, allowance,
  // 위임 표식이 원복되므로 revert 결과(`true`)를 단정한다. 0x 스텁 규칙·기록도 비운다.
  let snapshotId: string | null = null;

  test.beforeEach(async () => {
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

  test.describe("승인과 스왑을 따로 보내는 지갑", () => {
    /**
     * @spec DoD-3 DoD-18 DoD-19 DoD-20
     * @given 지갑이 연결되어 있고, V3 견적이 no-route이고 0x 견적이 성공하는 ERC-20 페어에 보내는 금액을 입력했으며, 보내는 토큰의 allowanceTarget 승인이 필요하다
     * @when 승인을 보내 확정된 뒤 스왑을 보낸다
     * @then 승인으로 연결 계정의 응답 allowanceTarget에 대한 allowance가 maxUint256이 된다
     * @then 스왑 전송의 to·data·value가 클릭 시점 0x 견적의 transaction to·data·value와 같다
     * @then 스왑이 성공하면 보내는 토큰과 받는 토큰의 잔액이 바뀐다
     */
    test("[DoD-3][DoD-18][DoD-19][DoD-20] V3 no-route 페어를 0x 경로로 승인한 뒤 스왑한다", async ({
      page,
    }) => {
      // given: 스텁 규칙·가짜 실행기·DAI 잔액을 준비하고 승인이 필요한지 확인한다
      await prepareZeroExPair();

      // given: 앱을 열고 mock 커넥터로 연결해 DAI→PENDLE 금액을 입력한다
      await enterZeroExPair(page, {
        tokenIn: DAI,
        tokenOut: PENDLE,
        tokenOutSearchQuery: PENDLE_SEARCH_QUERY,
        amountInRaw: AMOUNT_IN_RAW,
        decimalsIn: DAI_DECIMALS,
      });

      // given: 선택 경로가 0x이고, 다른 경로(V3) 견적이 없어 `data-advantage-raw`가 없다(§4.4)
      await expect(quoteRoute(page)).toHaveAttribute("data-source", "0x", {
        timeout: ZEROX_QUOTE_SETTLE_TIMEOUT_MS,
      });
      await expect(quoteRoute(page)).not.toHaveAttribute("data-advantage-raw");
      await expectEnabledPrimaryState(page, "approve-required", ALLOWANCE_SETTLE_TIMEOUT_MS);

      // when(1): 승인을 보내고 확정을 기다린다
      await primaryButton(page).click();
      await expectTxStatus(page, { kind: "approve", status: "success" }, TX_SETTLE_TIMEOUT_MS);

      // then(DoD-18): 스왑 전에 러너가 anvil에서 직접 읽은 allowance(account, allowanceTarget)가 maxUint256이다
      //               (스왑 뒤에는 max allowance도 차감하는 토큰이 있어 스왑 전에 읽는다)
      expect(
        await readErc20Allowance(E2E_MOCK_ACCOUNT, DAI, ZEROX_ALLOWANCE_HOLDER),
        "AllowanceHolder 대상 DAI allowance",
      ).toBe(maxUint256);

      // when(2): 주 버튼이 swap-ready가 되면 클릭 전 잔액과 지갑 요청 기록 길이를 잡고 스왑을 보낸다
      await expectEnabledPrimaryState(page, "swap-ready", ALLOWANCE_SETTLE_TIMEOUT_MS);
      await expect(quoteRoute(page)).toHaveAttribute("data-source", "0x");
      const [daiBefore, pendleBefore] = await Promise.all([
        readErc20Balance(E2E_MOCK_ACCOUNT, DAI),
        readErc20Balance(E2E_MOCK_ACCOUNT, PENDLE),
      ]);
      const requestCountBeforeSwap = await readWalletRequestCount(page);
      await primaryButton(page).click();
      await expectTxStatus(page, { kind: "swap", status: "success" }, TX_SETTLE_TIMEOUT_MS);

      // then(DoD-19·DoD-3): 클릭 뒤 지갑 전송 요청의 to·data·value가 스텁 `/quote` 응답의 transaction과 같다
      const sendRequests = (await readWalletRequestsSince(page, requestCountBeforeSwap)).filter(
        (request) => SEND_TRANSACTION_METHODS.includes(request.method),
      );
      expect(sendRequests.length, "스왑 클릭 뒤 지갑 전송 요청 수").toBeGreaterThan(0);
      for (const request of sendRequests) {
        const [call] = request.params as [{ to?: string; data?: string; value?: string }];
        expect(normalizeCall(call), "지갑 전송 to·data·value").toEqual(
          normalizeExpected(EXPECTED_TRANSACTION),
        );
      }

      // then(DoD-20·DoD-3): 러너가 anvil에서 직접 다시 읽은 DAI 잔액은 줄고 PENDLE 잔액은 늘었다
      const [daiAfter, pendleAfter] = await Promise.all([
        readErc20Balance(E2E_MOCK_ACCOUNT, DAI),
        readErc20Balance(E2E_MOCK_ACCOUNT, PENDLE),
      ]);
      expect(daiAfter < daiBefore, `DAI 잔액 감소 (전 ${daiBefore}, 후 ${daiAfter})`).toBe(true);
      expect(
        pendleAfter > pendleBefore,
        `PENDLE 잔액 증가 (전 ${pendleBefore}, 후 ${pendleAfter})`,
      ).toBe(true);

      // 정리: afterEach가 스텁을 비우고 snapshot으로 revert한다
    });
  });

  test.describe("원자 배치를 쓸 수 있는 지갑", () => {
    /**
     * @spec DoD-21
     * @given 원자 배치를 쓸 수 있는 지갑이 연결되어 있고, 선택 경로가 0x이며 보내는 토큰의 allowanceTarget 승인이 필요하다
     * @when 주 버튼으로 승인과 스왑을 보낸다
     * @then wallet_sendCalls 요청이 한 번만 간다
     * @then 그 calls가 [approve(allowanceTarget), 0x transaction] 순서로 구성된다
     */
    test("[DoD-21] 0x 경로의 승인과 스왑을 wallet_sendCalls 한 번으로 보낸다", async ({ page }) => {
      // given: mock 계정에 Simple7702Account 위임 표식을 두고(배치 실행), 스텁 규칙·가짜 실행기·DAI 잔액을 준비한다
      await setBatchDelegation(E2E_MOCK_ACCOUNT);
      await prepareZeroExPair();

      // given: 앱 로드(연결) 전에 mock 지갑의 배치 opt-in을 켠다
      await enableAtomicBatch(page);

      // given: 연결하고 DAI→PENDLE 금액을 입력한다. 선택 경로가 0x이고 주 버튼이 batch-ready다
      await enterZeroExPair(page, {
        tokenIn: DAI,
        tokenOut: PENDLE,
        tokenOutSearchQuery: PENDLE_SEARCH_QUERY,
        amountInRaw: AMOUNT_IN_RAW,
        decimalsIn: DAI_DECIMALS,
      });
      await expect(quoteRoute(page)).toHaveAttribute("data-source", "0x", {
        timeout: ZEROX_QUOTE_SETTLE_TIMEOUT_MS,
      });
      await expectEnabledBatchReady(page, ALLOWANCE_SETTLE_TIMEOUT_MS);

      // when: 클릭 직전 지갑 요청 기록 길이를 잡고 batch-ready 주 버튼을 한 번 누른다. 배치가 끝날 때까지 기다린다
      const requestCountBeforeClick = await readWalletRequestCount(page);
      await primaryButton(page).click();
      await expect(txStatus(page)).toHaveAttribute("data-kind", "batch", {
        timeout: TX_SETTLE_TIMEOUT_MS,
      });
      await expect(txStatus(page)).toHaveAttribute("data-status", SETTLED_TX_STATUS, {
        timeout: TX_SETTLE_TIMEOUT_MS,
      });

      // then: 클릭 뒤 wallet_sendCalls 요청이 1건이다
      const sendCalls = (await readWalletRequestsSince(page, requestCountBeforeClick)).filter(
        (request) => request.method === "wallet_sendCalls",
      );
      expect(sendCalls, "클릭 뒤 wallet_sendCalls 요청").toHaveLength(1);

      // then: 그 calls가 [approve(allowanceTarget, maxUint256), 0x transaction] 순서다
      const [batch] = (sendCalls[0]?.params ?? []) as [
        { calls?: { to?: string; data?: string; value?: string }[] }?,
      ];
      expect((batch?.calls ?? []).map(normalizeCall), "wallet_sendCalls calls").toEqual([
        normalizeExpected({ to: DAI, data: maxApproveToAllowanceHolderData(), value: 0n }),
        normalizeExpected(EXPECTED_TRANSACTION),
      ]);

      // 정리: afterEach가 스텁을 비우고 snapshot으로 revert한다
    });
  });
});
