import {
  type Address,
  type Hash,
  type Hex,
  createPublicClient,
  createWalletClient,
  erc20Abi,
  http,
  parseAbi,
  toHex,
} from "viem";
import { mainnet } from "viem/chains";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { CONTRACTS_BY_CHAIN } from "@/config/contracts";
import { FORK_TEST_ANVIL_PORT } from "@/config/e2e";
import { NATIVE_ETH_ADDRESS, TOKENS_BY_CHAIN } from "@/config/tokens";
import { FEE_TIERS, type FeeTier } from "@/config/uniswap-v3";
import { readExactOutputSwapQuote } from "@/lib/read-swap-quote";
import { handleRpcProxyRequest } from "@/lib/rpc-proxy";
import { DEFAULT_SLIPPAGE_BPS, getAmountInMaximum } from "@/lib/slippage";
import { type V3SwapQuote, planTradeQuote } from "@/lib/swap-quote";
import {
  buildApproveRequest,
  buildExactOutputSwapTransactionRequest,
  encodeApproveCalldata,
  encodeSwapTransactionCalldata,
  getSwapDeadline,
} from "@/lib/swap-transaction";
import { readTokenAllowance } from "@/lib/token-allowance";
import { readTokenBalance } from "@/lib/token-balances";

// global-setup.ts가 전용 포트(8547)에 띄운 Ethereum anvil 포크(FORK_BLOCK_NUMBER 고정)에서 검증한다.
// mock 없음. 준비 단계에서만 러너가 anvil 상태를 직접 바꾼다
// (`anvil_setBalance`, `anvil_dealERC20`, `anvil_setCode` 위임 코드 제거, `evm_snapshot`/`evm_revert`).
// 견적 읽기와 판정 읽기는 프록시 핸들러를 거치고, 요청은 제품 함수로 만든다.
// 기대값(같은 블록 QuoterV2 직접 호출)은 판정과 분리한 anvil 직접 읽기로 얻는다.
const ANVIL_URL = `http://127.0.0.1:${FORK_TEST_ANVIL_PORT}`;

// 같은 사이트 판정(Origin과 Host 일치)을 통과하는 요청 출처.
const SAME_SITE_HOST = "localhost:3000";
const SAME_SITE_ORIGIN = `http://${SAME_SITE_HOST}`;
const PROXY_URL = `${SAME_SITE_ORIGIN}/api/rpc/1`;

const ETHEREUM_SWAP_ROUTER_02 = CONTRACTS_BY_CHAIN[1].swapRouter02;

// Ethereum 주소(리터럴). 기대값 계산은 제품 config를 거치지 않는다.
const QUOTER_V2: Address = "0x61fFE014bA17989E743c5F6cB21bF9697530B21e";
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

// 전송 계정: anvil 기본 계정 0(잠금 해제). 포크 블록에서 EIP-7702 위임 코드가 있다(F7 T-1 (1)).
const ACCOUNT: Address = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const ACCOUNT_ETH_BALANCE = 100_000_000_000_000_000_000n;

// EIP-7702 위임 표식: `0xef0100` + 위임 대상 주소(20바이트).
const DELEGATION_DESIGNATOR_PATTERN = /^0xef0100[0-9a-f]{40}$/i;

// AC-008 표본: WETH→USDC 100,000 USDC 지정. 포크 블록에서 네 티어 중 500 티어의 amountIn이 가장 작다.
const QUOTE_AMOUNT_OUT = 100_000_000_000n;
const QUOTE_EXPECTED_FEE: FeeTier = 500;

// AC-021·022·EC-06 표본: 2,000 USDC 지정(WETH·ETH로 낸다).
const USDC_AMOUNT_OUT = 2_000_000_000n;
// AC-021·EC-06 준비 WETH 잔액(10 WETH). 최대 지불량을 넘는다.
const WETH_FUNDED = 10_000_000_000_000_000_000n;

// AC-023 표본: 0.5 ETH 지정(USDC로 낸다). 준비 USDC 잔액은 최대 지불량을 넘는 10,000 USDC다.
const ETH_AMOUNT_OUT = 500_000_000_000_000_000n;
const USDC_FUNDED = 10_000_000_000n;

const WARM_UP_TIMEOUT_MS = 120_000;
const WRITE_TEST_TIMEOUT_MS = 120_000;

// 출처: Uniswap v3-periphery `IQuoterV2.quoteExactOutputSingle`.
const directQuoterV2Abi = parseAbi([
  "struct QuoteExactOutputSingleParams { address tokenIn; address tokenOut; uint256 amount; uint24 fee; uint160 sqrtPriceLimitX96; }",
  "function quoteExactOutputSingle(QuoteExactOutputSingleParams params) returns (uint256 amountIn, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);

const anvilClient = createPublicClient({
  chain: mainnet,
  transport: http(ANVIL_URL, { timeout: WARM_UP_TIMEOUT_MS - 10_000, retryCount: 0 }),
});

const anvilWalletClient = createWalletClient({
  account: ACCOUNT,
  chain: mainnet,
  transport: http(ANVIL_URL, { timeout: 60_000, retryCount: 0 }),
});

type JsonRpcResponse = { result?: unknown; error?: { code?: number; message?: string } };

// anvil 전용 JSON-RPC. 준비 단계에서만 쓴다.
async function anvilRequest(method: string, params: unknown[]): Promise<unknown> {
  const response = await fetch(ANVIL_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = (await response.json()) as JsonRpcResponse;
  if (!response.ok || body.error) {
    throw new Error(`[anvil] ${method} 실패: ${response.status} ${JSON.stringify(body.error)}`);
  }
  return body.result;
}

type ProxiedCall = { methods: string[]; status: number; hasRpcError: boolean };

let proxiedCalls: ProxiedCall[] = [];

function headersToRecord(headers: HeadersInit | undefined): Record<string, string> {
  return Object.fromEntries(new Headers(headers).entries());
}

function rpcMethodsOf(body: string): string[] {
  const payload = JSON.parse(body) as { method?: unknown } | { method?: unknown }[];
  const items = Array.isArray(payload) ? payload : [payload];
  return items.map((item) => String(item.method));
}

function containsRpcError(body: unknown): boolean {
  const items = Array.isArray(body) ? body : [body];
  return items.some(
    (item) => typeof item !== "object" || item === null || "error" in item || !("result" in item),
  );
}

// viem의 모든 RPC 요청을 같은 사이트 `POST /api/rpc/1` 요청으로 만들어 프록시 핸들러에 넘긴다.
async function proxyFetch(_input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const body = typeof init?.body === "string" ? init.body : "";
  const request = new Request(PROXY_URL, {
    method: "POST",
    headers: { ...headersToRecord(init?.headers), host: SAME_SITE_HOST, origin: SAME_SITE_ORIGIN },
    body,
    signal: init?.signal,
  });
  const response = await handleRpcProxyRequest(request, "1");
  const hasRpcError = await response
    .clone()
    .json()
    .then(containsRpcError, () => true);
  proxiedCalls.push({ methods: rpcMethodsOf(body), status: response.status, hasRpcError });
  return response;
}

const proxiedClient = createPublicClient({
  chain: mainnet,
  transport: http(PROXY_URL, { fetchFn: proxyFetch, timeout: 25_000, retryCount: 0 }),
});

async function readBalanceViaProxy(token: Address, account: Address = ACCOUNT): Promise<bigint> {
  return await readTokenBalance(proxiedClient, { account, token: { address: token } });
}

async function readReceiptViaProxy(hash: Hash) {
  return await proxiedClient.getTransactionReceipt({ hash });
}

function expectProxiedCallsOk(): void {
  expect(proxiedCalls.length).toBeGreaterThan(0);
  for (const call of proxiedCalls) {
    expect(call.status, call.methods.join(",")).toBe(200);
    expect(call.hasRpcError, call.methods.join(",")).toBe(false);
  }
}

const RECEIPT_WAIT_TIMEOUT_MS = 60_000;
const RECEIPT_POLL_INTERVAL_MS = 100;

// anvil에 `eth_getTransactionReceipt`를 직접 폴링해 영수증이 나올 때까지 기다린다(F5 포크 관례).
async function waitForAnvilReceipt(hash: Hash): Promise<void> {
  const deadline = Date.now() + RECEIPT_WAIT_TIMEOUT_MS;
  for (;;) {
    const receipt = await anvilRequest("eth_getTransactionReceipt", [hash]);
    if (receipt !== null && receipt !== undefined) return;
    if (Date.now() >= deadline) {
      throw new Error(
        `[anvil] ${RECEIPT_WAIT_TIMEOUT_MS}ms 안에 ${hash}의 영수증이 나오지 않았습니다.`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, RECEIPT_POLL_INTERVAL_MS));
  }
}

async function sendFromAccount(
  to: Address,
  data: Hex,
  value: bigint | undefined,
  gas: bigint,
): Promise<Hash> {
  const hash = await anvilWalletClient.sendTransaction({ to, data, value, gas });
  await waitForAnvilReceipt(hash);
  return hash;
}

const GAS_ESTIMATE_MARGIN_NUMERATOR = 12n;
const GAS_ESTIMATE_MARGIN_DENOMINATOR = 10n;

// 지갑 역할의 전송: anvil `eth_estimateGas`에 여유분(×1.2)을 더한 gas 상한을 지정해 보낸다(native-eth 포크 관례).
async function sendFromAccountWithGasMargin(
  to: Address,
  data: Hex,
  value: bigint | undefined,
): Promise<Hash> {
  const estimated = await anvilClient.estimateGas({ account: ACCOUNT, to, data, value });
  const gas = (estimated * GAS_ESTIMATE_MARGIN_NUMERATOR) / GAS_ESTIMATE_MARGIN_DENOMINATOR;
  return await sendFromAccount(to, data, value, gas);
}

// revert 판정용 전송. 추정은 revert하므로 고정 gas 상한으로 보낸다.
const FIXED_GAS_LIMIT = 1_000_000n;

// 준비: snapshot 뒤 계정의 EIP-7702 위임 코드를 확인하고 지운다(계정이 ETH를 받는 경로를 EOA로 맞춘다).
async function clearDelegationCode(): Promise<void> {
  const code = await anvilClient.getCode({ address: ACCOUNT });
  expect(code, "지우기 전 계정 코드").toMatch(DELEGATION_DESIGNATOR_PATTERN);
  await anvilRequest("anvil_setCode", [ACCOUNT, "0x"]);
  expect(await anvilClient.getCode({ address: ACCOUNT }), "지운 뒤 계정 코드").toBeUndefined();
}

async function prepareAccountFunds(token?: Address, amount?: bigint): Promise<void> {
  await anvilRequest("anvil_setBalance", [ACCOUNT, toHex(ACCOUNT_ETH_BALANCE)]);
  if (token !== undefined && amount !== undefined) {
    await anvilRequest("anvil_dealERC20", [ACCOUNT, token, toHex(amount)]);
  }
}

// 준비: 제품 approve 인코딩으로 SwapRouter02 allowance를 `amount` 이상으로 만든다.
async function approveRouter(token: Address, amount: bigint): Promise<void> {
  const allowance = await readTokenAllowance(anvilClient, {
    owner: ACCOUNT,
    spender: ETHEREUM_SWAP_ROUTER_02,
    token,
  });
  const request = buildApproveRequest({ chainId: 1, token, allowance, amountInRaw: amount });
  const hash = await sendFromAccountWithGasMargin(
    request.to,
    encodeApproveCalldata(request),
    undefined,
  );
  const receipt = await anvilClient.getTransactionReceipt({ hash });
  expect(receipt.status, "준비 approve").toBe("success");
  const after = await readTokenAllowance(anvilClient, {
    owner: ACCOUNT,
    spender: ETHEREUM_SWAP_ROUTER_02,
    token,
  });
  expect(after >= amount, `allowance ${after}`).toBe(true);
}

// 기대값: 같은 블록에서 anvil에 QuoterV2 `quoteExactOutputSingle`을 직접 호출한 amountIn. revert면 null.
async function quoteExactOutputViaAnvil(
  tokenIn: Address,
  tokenOut: Address,
  amountOut: bigint,
  fee: FeeTier,
): Promise<bigint | null> {
  try {
    const { result } = await anvilClient.simulateContract({
      address: QUOTER_V2,
      abi: directQuoterV2Abi,
      functionName: "quoteExactOutputSingle",
      args: [{ tokenIn, tokenOut, amount: amountOut, fee, sqrtPriceLimitX96: 0n }],
    });
    return result[0];
  } catch {
    return null;
  }
}

function findToken(address: Address) {
  const token = TOKENS_BY_CHAIN[1].find(
    (candidate) => candidate.address.toLowerCase() === address.toLowerCase(),
  );
  if (token === undefined) throw new Error(`토큰 목록에 ${address}가 없습니다.`);
  return token;
}

// 앱 견적 함수(planTradeQuote → readExactOutputSwapQuote, 프록시 경유)로 exact-out V3 견적을 읽는다.
async function readAppExactOutputQuote(
  tokenIn: Address,
  tokenOut: Address,
  amountOut: bigint,
): Promise<V3SwapQuote & { amountIn: bigint }> {
  const plan = planTradeQuote({
    chainId: 1,
    tokenIn: findToken(tokenIn),
    tokenOut: findToken(tokenOut),
    tradeType: "exact-out",
    amountInRaw: null,
    amountOutRaw: amountOut,
  });
  if (plan.status !== "quote-exact-out") throw new Error(`견적 계획이 ${plan.status}입니다.`);
  const result = await readExactOutputSwapQuote(proxiedClient, plan.request);
  expect(result.status).toBe("success");
  if (result.status !== "success") throw new Error("견적이 success가 아닙니다.");
  const { quote } = result;
  expect(quote.amountIn, "exact-out 견적 amountIn").toBeDefined();
  return quote as V3SwapQuote & { amountIn: bigint };
}

function isolateWritesWithSnapshot(): void {
  let snapshotId: string | undefined;

  beforeEach(async () => {
    snapshotId = (await anvilRequest("evm_snapshot", [])) as string;
  });

  afterEach(async () => {
    if (snapshotId === undefined) return;
    const id = snapshotId;
    snapshotId = undefined;
    const reverted = await anvilRequest("evm_revert", [id]);
    expect(reverted, `evm_revert ${id}`).toBe(true);
  });
}

describe("받는 금액 지정 포크 실행 — 실제 Uniswap V3 컨트랙트에서 지정 금액을 받고 최대 지불량 안에서 낸다", () => {
  // cold 포크에서 프록시 상류 시간 제한을 넘지 않도록 판정이 읽는 상태를 anvil 직접 읽기로 미리 올린다.
  beforeAll(async () => {
    await anvilClient.getCode({ address: ACCOUNT });
    await anvilClient.getCode({ address: ETHEREUM_SWAP_ROUTER_02 });
    await anvilClient.getCode({ address: WETH });
    await anvilClient.getBalance({ address: ACCOUNT });
    await anvilClient.getBalance({ address: ETHEREUM_SWAP_ROUTER_02 });
    for (const fee of FEE_TIERS) {
      await quoteExactOutputViaAnvil(WETH, USDC, QUOTE_AMOUNT_OUT, fee);
      await quoteExactOutputViaAnvil(WETH, USDC, USDC_AMOUNT_OUT, fee);
      await quoteExactOutputViaAnvil(USDC, WETH, ETH_AMOUNT_OUT, fee);
    }
    for (const token of [USDC, WETH]) {
      for (const owner of [ACCOUNT, ETHEREUM_SWAP_ROUTER_02]) {
        await anvilClient.readContract({
          address: token,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [owner],
        });
      }
      await anvilClient.readContract({
        address: token,
        abi: erc20Abi,
        functionName: "allowance",
        args: [ACCOUNT, ETHEREUM_SWAP_ROUTER_02],
      });
    }
  }, WARM_UP_TIMEOUT_MS);

  beforeEach(() => {
    vi.stubEnv("ETH_MAINNET_RPC_URL", ANVIL_URL);
    proxiedCalls = [];
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  isolateWritesWithSnapshot();

  /**
   * @spec AC-008
   * @ac AC-008
   * @given Ethereum 포크, WETH→USDC 500 티어
   * @when 앱 견적 함수로 exact-out 견적을 읽는다
   * @then 선택 티어 amountIn이 0보다 크고 같은 블록 quoteExactOutputSingle 직접 호출 결과와 같다
   */
  it(
    "[AC-008] 포크 QuoterV2 quoteExactOutputSingle은 지정 받는 금액에 대한 amountIn을 준다",
    async () => {
      // 기대값: 같은 블록에서 네 티어를 직접 호출한다. 표본 전제는 500 티어가 가장 작은 amountIn이다.
      const direct = new Map<FeeTier, bigint | null>();
      for (const fee of FEE_TIERS) {
        direct.set(fee, await quoteExactOutputViaAnvil(WETH, USDC, QUOTE_AMOUNT_OUT, fee));
      }
      const direct500 = direct.get(QUOTE_EXPECTED_FEE) ?? null;
      expect(direct500, "500 티어 직접 호출").not.toBeNull();
      for (const [fee, amountIn] of direct) {
        if (fee === QUOTE_EXPECTED_FEE || amountIn === null) continue;
        expect(amountIn > (direct500 as bigint), `티어 ${fee} ${amountIn}`).toBe(true);
      }

      const quote = await readAppExactOutputQuote(WETH, USDC, QUOTE_AMOUNT_OUT);

      expect(quote.fee).toBe(QUOTE_EXPECTED_FEE);
      expect(quote.amountOut).toBe(QUOTE_AMOUNT_OUT);
      expect(quote.amountIn > 0n).toBe(true);
      expect(quote.amountIn).toBe(direct500);

      expectProxiedCallsOk();
    },
    WRITE_TEST_TIMEOUT_MS,
  );

  /**
   * @spec AC-021
   * @ac AC-021
   * @given WETH 보유·승인된 계정, WETH→USDC exact-out 요청
   * @when 앱이 만든 트랜잭션을 보낸다
   * @then USDC 잔액 증가량이 지정 금액과 같고 WETH 감소량이 최대 지불량 이하다
   */
  it(
    "[AC-021] ERC-20 exactOutputSingle은 지정 금액을 받고 최대 지불량 이하로 낸다",
    async () => {
      await prepareAccountFunds(WETH, WETH_FUNDED);
      await approveRouter(WETH, WETH_FUNDED);

      const quote = await readAppExactOutputQuote(WETH, USDC, USDC_AMOUNT_OUT);
      const amountInMaximum = getAmountInMaximum(quote.amountIn, DEFAULT_SLIPPAGE_BPS);

      const usdcBefore = await readBalanceViaProxy(USDC);
      const wethBefore = await readBalanceViaProxy(WETH);

      const request = buildExactOutputSwapTransactionRequest({
        chainId: 1,
        tokenIn: { address: WETH },
        tokenOut: { address: USDC },
        fee: quote.fee,
        account: ACCOUNT,
        amountOut: USDC_AMOUNT_OUT,
        amountInMaximum,
        deadline: getSwapDeadline(Date.now()),
      });
      expect(request.to).toBe(ETHEREUM_SWAP_ROUTER_02);
      expect(request.value ?? 0n).toBe(0n);
      const hash = await sendFromAccountWithGasMargin(
        request.to,
        encodeSwapTransactionCalldata(request),
        request.value,
      );

      const receipt = await readReceiptViaProxy(hash);
      expect(receipt.status).toBe("success");

      const usdcAfter = await readBalanceViaProxy(USDC);
      const wethAfter = await readBalanceViaProxy(WETH);
      expect(usdcAfter - usdcBefore).toBe(USDC_AMOUNT_OUT);
      const wethSpent = wethBefore - wethAfter;
      expect(wethSpent > 0n, `WETH 감소량 ${wethSpent}`).toBe(true);
      expect(wethSpent <= amountInMaximum, `WETH 감소량 ${wethSpent} > ${amountInMaximum}`).toBe(
        true,
      );

      expectProxiedCallsOk();
    },
    WRITE_TEST_TIMEOUT_MS,
  );

  /**
   * @spec AC-022
   * @ac AC-022
   * @given ETH→USDC exact-out, value = 최대 지불량
   * @when 앱이 만든 트랜잭션을 보낸다
   * @then USDC 증가량이 지정 금액이고, 계정 ETH 감소량 − 가스비가 같은 포크 블록에서 읽은 견적 amountIn과 같으며(최대 지불량보다 작음), 라우터 ETH 잔액이 0이다
   */
  it(
    "[AC-022] ETH 보내기는 refundETH로 남은 ETH를 돌려받는다",
    async () => {
      await clearDelegationCode();
      await prepareAccountFunds();

      // 같은 포크 블록에서 앱 견적 함수로 읽은 amountIn과 기대값(직접 호출)을 맞춰 둔다.
      const quote = await readAppExactOutputQuote(NATIVE_ETH_ADDRESS, USDC, USDC_AMOUNT_OUT);
      expect(quote.amountIn).toBe(
        await quoteExactOutputViaAnvil(WETH, USDC, USDC_AMOUNT_OUT, quote.fee),
      );
      const amountInMaximum = getAmountInMaximum(quote.amountIn, DEFAULT_SLIPPAGE_BPS);
      expect(quote.amountIn < amountInMaximum).toBe(true);

      const usdcBefore = await readBalanceViaProxy(USDC);
      const ethBefore = await readBalanceViaProxy(NATIVE_ETH_ADDRESS);

      const request = buildExactOutputSwapTransactionRequest({
        chainId: 1,
        tokenIn: { address: NATIVE_ETH_ADDRESS },
        tokenOut: { address: USDC },
        fee: quote.fee,
        account: ACCOUNT,
        amountOut: USDC_AMOUNT_OUT,
        amountInMaximum,
        deadline: getSwapDeadline(Date.now()),
      });
      expect(request.to).toBe(ETHEREUM_SWAP_ROUTER_02);
      expect(request.value).toBe(amountInMaximum);
      const hash = await sendFromAccountWithGasMargin(
        request.to,
        encodeSwapTransactionCalldata(request),
        request.value,
      );

      const receipt = await readReceiptViaProxy(hash);
      expect(receipt.status).toBe("success");

      const usdcAfter = await readBalanceViaProxy(USDC);
      const ethAfter = await readBalanceViaProxy(NATIVE_ETH_ADDRESS);
      expect(usdcAfter - usdcBefore).toBe(USDC_AMOUNT_OUT);

      const gasCost = receipt.gasUsed * receipt.effectiveGasPrice;
      const ethSpentOnSwap = ethBefore - ethAfter - gasCost;
      expect(ethSpentOnSwap).toBe(quote.amountIn);
      expect(ethSpentOnSwap < amountInMaximum).toBe(true);

      expect(await proxiedClient.getBalance({ address: ETHEREUM_SWAP_ROUTER_02 })).toBe(0n);

      expectProxiedCallsOk();
    },
    WRITE_TEST_TIMEOUT_MS,
  );

  /**
   * @spec AC-023
   * @ac AC-023
   * @given USDC→ETH exact-out
   * @when 앱이 만든 트랜잭션을 보낸다
   * @then 계정 ETH 증가량 + 가스비가 지정 금액과 같고 라우터 WETH 잔액이 0이다
   */
  it(
    "[AC-023] ETH 받기는 unwrapWETH9로 지정 금액의 ETH를 받는다",
    async () => {
      await clearDelegationCode();
      await prepareAccountFunds(USDC, USDC_FUNDED);
      await approveRouter(USDC, USDC_FUNDED);

      const quote = await readAppExactOutputQuote(USDC, NATIVE_ETH_ADDRESS, ETH_AMOUNT_OUT);
      const amountInMaximum = getAmountInMaximum(quote.amountIn, DEFAULT_SLIPPAGE_BPS);

      const ethBefore = await readBalanceViaProxy(NATIVE_ETH_ADDRESS);

      const request = buildExactOutputSwapTransactionRequest({
        chainId: 1,
        tokenIn: { address: USDC },
        tokenOut: { address: NATIVE_ETH_ADDRESS },
        fee: quote.fee,
        account: ACCOUNT,
        amountOut: ETH_AMOUNT_OUT,
        amountInMaximum,
        deadline: getSwapDeadline(Date.now()),
      });
      expect(request.to).toBe(ETHEREUM_SWAP_ROUTER_02);
      expect(request.value ?? 0n).toBe(0n);
      const hash = await sendFromAccountWithGasMargin(
        request.to,
        encodeSwapTransactionCalldata(request),
        request.value,
      );

      const receipt = await readReceiptViaProxy(hash);
      expect(receipt.status).toBe("success");

      const ethAfter = await readBalanceViaProxy(NATIVE_ETH_ADDRESS);
      const gasCost = receipt.gasUsed * receipt.effectiveGasPrice;
      expect(ethAfter - ethBefore + gasCost).toBe(ETH_AMOUNT_OUT);

      expect(await readBalanceViaProxy(WETH, ETHEREUM_SWAP_ROUTER_02)).toBe(0n);

      expectProxiedCallsOk();
    },
    WRITE_TEST_TIMEOUT_MS,
  );

  /**
   * @spec AC-021 AC-025 EC-06
   * @ac AC-021 AC-025
   * @given WETH→USDC exact-out, amountInMaximum을 견적 amountIn − 1로 낮춘 요청
   * @when 트랜잭션을 보낸다
   * @then 영수증 status가 reverted이고 두 토큰 잔액 변화가 없다(가스 제외)
   */
  it(
    "[AC-021][AC-025] 최대 지불량이 실제 필요량보다 작으면 revert된다",
    async () => {
      await prepareAccountFunds(WETH, WETH_FUNDED);
      await approveRouter(WETH, WETH_FUNDED);

      const quote = await readAppExactOutputQuote(WETH, USDC, USDC_AMOUNT_OUT);
      const loweredAmountInMaximum = quote.amountIn - 1n;

      const usdcBefore = await readBalanceViaProxy(USDC);
      const wethBefore = await readBalanceViaProxy(WETH);

      const request = buildExactOutputSwapTransactionRequest({
        chainId: 1,
        tokenIn: { address: WETH },
        tokenOut: { address: USDC },
        fee: quote.fee,
        account: ACCOUNT,
        amountOut: USDC_AMOUNT_OUT,
        amountInMaximum: loweredAmountInMaximum,
        deadline: getSwapDeadline(Date.now()),
      });
      const hash = await sendFromAccount(
        request.to,
        encodeSwapTransactionCalldata(request),
        request.value,
        FIXED_GAS_LIMIT,
      );

      const receipt = await readReceiptViaProxy(hash);
      expect(receipt.status).toBe("reverted");

      expect(await readBalanceViaProxy(USDC)).toBe(usdcBefore);
      expect(await readBalanceViaProxy(WETH)).toBe(wethBefore);

      expectProxiedCallsOk();
    },
    WRITE_TEST_TIMEOUT_MS,
  );
});
