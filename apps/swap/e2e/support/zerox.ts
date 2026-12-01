import type { Address, Hex } from "viem";

import { type Locator, type Page, expect } from "@playwright/test";
import { encodeFunctionData, erc20Abi, formatUnits, maxUint256, parseAbi } from "viem";
import { mainnet } from "viem/chains";

import { E2E_ZEROX_STUB_PORT } from "../../config/e2e";
import type { ZeroExStubRequest, ZeroExStubRule } from "./zerox-stub-server";

import { readAccountCode, setAccountCode, setErc20Balance } from "./anvil";
import { chainSelect, connectWithMock, openApp } from "./app";
import {
  amountInput,
  openTokenModal,
  selectToken,
  tokenAddressPattern,
  tokenButton,
  tokenModal,
  tokenOption,
} from "./swap-form";

// zerox-quote E2E 보조(T-17).
// 경계: E2E 빌드 전용 0x 상류 스텁(서버 쪽, `zerox-stub-server.ts`) + 러너→anvil 준비(AllowanceHolder 주소 가짜 실행기, 조달).
// 브라우저 요청은 가로채지 않는다.

// 0x AllowanceHolder(Ethereum·Base·Arbitrum 동일, 계획 T-1 (a)). 기대값은 제품 config를 거치지 않는 리터럴이다.
export const ZEROX_ALLOWANCE_HOLDER: Address = "0x0000000000001fF3684f28c67538d4D072C22734";

// ─── 가짜 실행기 ───────────────────────────────────────────────────
//
// 출처: 계획 T-1 (b) `FakeZeroExExecutor`(저장소 밖 scratch에서 컴파일).
// forge 1.8.1, solc 0.8.28, evm cancun, optimizer 200, bytecode_hash none, cbor_metadata false.
// selector `fakeSwap(address,uint256,address,uint256)` = 0xdf57da0e. 런타임 1020 bytes.
//
// ```solidity
// // SPDX-License-Identifier: MIT
// pragma solidity 0.8.28;
//
// /// E2E 전용 가짜 0x 실행기. anvil_setCode로 AllowanceHolder 주소에 심는다(생성자 없음, 저장소 없음).
// /// fakeSwap(sellToken, sellAmount, buyToken, buyAmount):
// ///  - sellToken이 0xEeee…면 msg.value == sellAmount, 아니면 msg.value == 0이고 caller로부터 transferFrom(caller, this, sellAmount)
// ///  - buyToken이 0xEeee…면 caller에게 ETH buyAmount 송금, 아니면 transfer(caller, buyAmount)
// ///  USDT처럼 반환값이 없는 ERC-20도 처리한다.
// contract FakeZeroExExecutor {
//     address private constant NATIVE = 0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE;
//
//     function fakeSwap(address sellToken, uint256 sellAmount, address buyToken, uint256 buyAmount) external payable {
//         if (sellToken == NATIVE) {
//             require(msg.value == sellAmount, "FAKE0X: value");
//         } else {
//             require(msg.value == 0, "FAKE0X: value");
//             _call(sellToken, abi.encodeWithSelector(0x23b872dd, msg.sender, address(this), sellAmount), "FAKE0X: transferFrom");
//         }
//         if (buyToken == NATIVE) {
//             (bool ok, ) = msg.sender.call{value: buyAmount}("");
//             require(ok, "FAKE0X: eth");
//         } else {
//             _call(buyToken, abi.encodeWithSelector(0xa9059cbb, msg.sender, buyAmount), "FAKE0X: transfer");
//         }
//     }
//
//     function _call(address token, bytes memory data, string memory err) private {
//         (bool ok, bytes memory ret) = token.call(data);
//         require(ok && (ret.length == 0 || abi.decode(ret, (bool))), err);
//     }
//
//     receive() external payable {}
// }
// ```
export const FAKE_ZEROX_EXECUTOR_RUNTIME_CODE: Hex =
  "0x608060405260043610610020575f3560e01c8063df57da0e1461002b575f5ffd5b3661002757005b5f5ffd5b61003e61003936600461034a565b610040565b005b73eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeed196001600160a01b038516016100ae578234146100a95760405162461bcd60e51b815260206004820152600d60248201526c46414b4530583a2076616c756560981b60448201526064015b60405180910390fd5b610164565b34156100ec5760405162461bcd60e51b815260206004820152600d60248201526c46414b4530583a2076616c756560981b60448201526064016100a0565b6040805133602482015230604482015260648082018690528251808303909101815260849091018252602080820180516001600160e01b03166323b872dd60e01b1790528251808401909352601483527346414b4530583a207472616e7366657246726f6d60601b9083015261016491869190610286565b73eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeed196001600160a01b03831601610212576040515f90339083908381818185875af1925050503d805f81146101c8576040519150601f19603f3d011682016040523d82523d5f602084013e6101cd565b606091505b505090508061020c5760405162461bcd60e51b815260206004820152600b60248201526a08c82968a60b07440cae8d60ab1b60448201526064016100a0565b50610280565b6040805133602482015260448082018490528251808303909101815260649091018252602080820180516001600160e01b031663a9059cbb60e01b1790528251808401909352601083526f2320a5a2982c1d103a3930b739b332b960811b9083015261028091849190610286565b50505050565b5f5f846001600160a01b0316846040516102a0919061038b565b5f604051808303815f865af19150503d805f81146102d9576040519150601f19603f3d011682016040523d82523d5f602084013e6102de565b606091505b509150915081801561030857508051158061030857508080602001905181019061030891906103a1565b83906103275760405162461bcd60e51b81526004016100a091906103c7565b505050505050565b80356001600160a01b0381168114610345575f5ffd5b919050565b5f5f5f5f6080858703121561035d575f5ffd5b6103668561032f565b93506020850135925061037b6040860161032f565b9396929550929360600135925050565b5f82518060208501845e5f920191825250919050565b5f602082840312156103b1575f5ffd5b815180151581146103c0575f5ffd5b9392505050565b602081525f82518060208401528060208501604085015e5f604082850101526040601f19601f8301168401019150509291505056";

const fakeSwapAbi = parseAbi([
  "function fakeSwap(address sellToken,uint256 sellAmount,address buyToken,uint256 buyAmount) payable",
]);

// 준비: snapshot을 잡은 뒤 AllowanceHolder 주소에 가짜 실행기를 심고, 러너가 anvil에서 다시 읽은 코드가 그 코드인지 단정한다.
// 받는 토큰은 실행기 주소에 `anvil_dealERC20`으로 조달한다. 둘 다 snapshot revert로 원복된다(계획 T-1 (b)).
export async function installFakeZeroExExecutor(fund: {
  token: Address;
  amount: bigint;
}): Promise<void> {
  await setAccountCode(ZEROX_ALLOWANCE_HOLDER, FAKE_ZEROX_EXECUTOR_RUNTIME_CODE);
  expect(
    (await readAccountCode(ZEROX_ALLOWANCE_HOLDER))?.toLowerCase(),
    "AllowanceHolder 주소 코드(가짜 실행기)",
  ).toBe(FAKE_ZEROX_EXECUTOR_RUNTIME_CODE.toLowerCase());
  await setErc20Balance(ZEROX_ALLOWANCE_HOLDER, fund.token, fund.amount);
}

// ─── 기대값 ────────────────────────────────────────────────────────

export type ExpectedTransaction = { to: Address; data: Hex; value: bigint };

// 스텁 규칙이 `/quote` 응답에 싣는 `transaction`을 러너 쪽에서 독립적으로 계산한다(ERC-20 입력: value 0).
export function expectedZeroExTransaction(params: {
  sellToken: Address;
  sellAmount: bigint;
  buyToken: Address;
  buyAmount: bigint;
}): ExpectedTransaction {
  return {
    to: ZEROX_ALLOWANCE_HOLDER,
    data: encodeFunctionData({
      abi: fakeSwapAbi,
      functionName: "fakeSwap",
      args: [params.sellToken, params.sellAmount, params.buyToken, params.buyAmount],
    }),
    value: 0n,
  };
}

// `approve(ZEROX_ALLOWANCE_HOLDER, maxUint256)` calldata.
export function maxApproveToAllowanceHolderData(): Hex {
  return encodeFunctionData({
    abi: erc20Abi,
    functionName: "approve",
    args: [ZEROX_ALLOWANCE_HOLDER, maxUint256],
  });
}

// ─── 상류 스텁 제어 ────────────────────────────────────────────────

const STUB_URL = `http://127.0.0.1:${E2E_ZEROX_STUB_PORT}`;

async function stubControl(path: string, init: RequestInit): Promise<Response> {
  const response = await fetch(`${STUB_URL}${path}`, init);
  if (!response.ok)
    throw new Error(`[e2e] 0x 스텁 ${init.method ?? "GET"} ${path} HTTP ${response.status}`);
  return response;
}

// 스텁 규칙을 교체한다. 규칙에 맞는 sellToken·buyToken 요청만 성공 응답을 받는다.
export async function setZeroExStubRules(rules: ZeroExStubRule[]): Promise<void> {
  await stubControl("/__control/rules", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(rules),
  });
}

// 스텁 규칙·기록을 비워 기본 응답(유동성 없음)으로 되돌린다. 테스트마다 afterEach에서 부른다.
export async function resetZeroExStub(): Promise<void> {
  await stubControl("/__control", { method: "DELETE" });
}

// 스텁이 받은 상류 요청 기록.
export async function readZeroExStubRequests(): Promise<ZeroExStubRequest[]> {
  const response = await stubControl("/__control/requests", { method: "GET" });
  return (await response.json()) as ZeroExStubRequest[];
}

// ─── 화면 ──────────────────────────────────────────────────────────

// 경로 행(zerox-quote 스펙 §4.4).
export function quoteRoute(page: Page): Locator {
  return page.getByTestId("quote-route");
}

// 0x 견적 도착까지. 입력 반영 대기(300ms), 앱→프록시→스텁 왕복, V3 견적(no-route)을 넉넉히 덮는다.
export const ZEROX_QUOTE_SETTLE_TIMEOUT_MS = 20_000;

// 앱을 열고 mock 커넥터로 연결한 뒤 보내는 칸은 목록에서, 받는 칸은 검색어로 토큰을 고르고 금액을 입력한다. 선택 체인은 Ethereum이다.
export async function enterZeroExPair(
  page: Page,
  params: {
    tokenIn: Address;
    tokenOut: Address;
    tokenOutSearchQuery: string;
    amountInRaw: bigint;
    decimalsIn: number;
  },
): Promise<void> {
  await openApp(page);
  await connectWithMock(page);
  await expect(chainSelect(page)).toHaveAttribute("data-selected-chain-id", String(mainnet.id));

  await selectToken(page, "in", params.tokenIn);
  await openTokenModal(page, "out");
  await tokenModal(page, "out").getByTestId("token-search").fill(params.tokenOutSearchQuery);
  await tokenOption(page, "out", params.tokenOut).click();
  await expect(tokenModal(page, "out")).toBeHidden();
  await expect(tokenButton(page, "out")).toHaveAttribute(
    "data-token-address",
    tokenAddressPattern(params.tokenOut),
  );

  const amount = formatUnits(params.amountInRaw, params.decimalsIn);
  await amountInput(page, "in").fill(amount);
  await expect(amountInput(page, "in")).toHaveValue(amount);
}

// ─── 지갑 요청 기록 ────────────────────────────────────────────────

export type RecordedWalletRequest = { method: string; params?: unknown };

// `from`번째 이후 mock 커넥터가 받은 지갑 요청(메서드·params). 앱이 보낸 요청만 기록된다(`config/e2e-mock.ts`).
export async function readWalletRequestsSince(
  page: Page,
  from: number,
): Promise<RecordedWalletRequest[]> {
  return page.evaluate(
    (start) =>
      (window.__GOPEPE_E2E__?.walletRequests ?? [])
        .slice(start)
        .map((request) => ({ method: request.method, params: request.params })),
    from,
  );
}

type RpcCallLike = { to?: string; data?: string; value?: string };

// 지갑 전송 params의 호출 하나를 비교 가능한 형태로 바꾼다. value가 없으면 0이다(지갑 기본값).
export function normalizeCall(call: RpcCallLike | undefined): {
  to: string | undefined;
  data: string | undefined;
  value: bigint;
} {
  return {
    to: call?.to?.toLowerCase(),
    data: call?.data?.toLowerCase(),
    value: BigInt(call?.value ?? "0x0"),
  };
}

export function normalizeExpected(expected: ExpectedTransaction): {
  to: string;
  data: string;
  value: bigint;
} {
  return {
    to: expected.to.toLowerCase(),
    data: expected.data.toLowerCase(),
    value: expected.value,
  };
}
