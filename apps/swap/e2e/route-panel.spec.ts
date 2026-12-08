import { type Locator, type Page, expect, test } from "@playwright/test";
import { type Address, formatUnits } from "viem";

import { NATIVE_ETH_ADDRESS } from "../config/tokens";
import { QUOTE_WARM_UP_TIMEOUT_MS, warmUpSwapQuote } from "./support/anvil";
import { openApp, primaryButton } from "./support/app";
import { quoteDetails } from "./support/quote";
import { amountInput, selectToken, tokenAddressPattern, tokenButton } from "./support/swap-form";
import { resetZeroExStub } from "./support/zerox";

// route-panel E2E(Plan Phase 3, AC-002 배치).
// 경계: mock 커넥터 빌드 앱 + anvil Ethereum 포크 + E2E 빌드 0x 상류 스텁(규칙 없음 → 유동성 없음). 미연결로 연다.
// 판정은 실제 브라우저 레이아웃의 경계 상자(카드: role region "스왑", 패널: testid route-panel)로만 한다.
// 미검증: 그 밖의 뷰포트 폭과 실제 0x 응답은 증명하지 않는다.

// Ethereum 메인넷 토큰 주소(리터럴). 기대값 계산은 제품 config를 거치지 않는다.
const ETH = NATIVE_ETH_ADDRESS;
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const DECIMALS_18 = 18;

// 보내는 금액 1 ETH(F3 E2E와 같은 크기)
const ETH_IN = 1_000_000_000_000_000_000n;

// 스펙 AC-002의 두 뷰포트
const WIDE_VIEWPORT = { width: 1280, height: 800 };
const NARROW_VIEWPORT = { width: 390, height: 844 };

// 예열 뒤 견적 요청은 수 ms 안에 끝난다(F3 T-1). 입력 반영 대기와 브라우저·프록시 왕복, 0x 스텁 응답을 넉넉하게 덮는다.
const QUOTE_SETTLE_TIMEOUT_MS = 15_000;
// 뷰포트 변경 뒤 레이아웃이 다시 잡히기를 기다리는 상한
const LAYOUT_SETTLE_TIMEOUT_MS = 5_000;

type Box = { left: number; right: number; top: number; bottom: number };

function swapCard(page: Page): Locator {
  return page.getByRole("region", { name: "스왑" });
}

function routePanel(page: Page): Locator {
  return page.getByTestId("route-panel");
}

async function readBox(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("요소의 경계 상자가 없다(화면에 보이지 않음)");
  return { left: box.x, right: box.x + box.width, top: box.y, bottom: box.y + box.height };
}

// 같은 시점에 카드와 패널의 경계 상자를 읽는다.
async function readBoxes(page: Page): Promise<{ card: Box; panel: Box }> {
  const [card, panel] = await Promise.all([readBox(swapCard(page)), readBox(routePanel(page))]);
  return { card, panel };
}

test.describe("경로 패널 배치 — 넓은 화면은 카드 옆, 좁은 화면은 카드 아래", () => {
  // 러너가 포크를 미리 데운다(판정에 쓰지 않음). 견적 경로(풀 상태)를 올려 두어 앱의 견적 요청이 프록시 상류 시간 제한 안에 끝나게 한다.
  test.beforeAll(async () => {
    test.setTimeout(QUOTE_WARM_UP_TIMEOUT_MS);
    await warmUpSwapQuote(WETH, USDC, ETH_IN);
  });

  // 다른 spec이 남긴 0x 스텁 규칙을 지워 기본값(유동성 없음)으로 둔다.
  test.beforeEach(async () => {
    await resetZeroExStub();
  });

  /**
   * @spec AC-002
   * @ac AC-002
   * @given 미연결로 앱을 열고 ETH→USDC 금액을 입력해 0x 스텁 기본값(유동성 없음) 아래에서 V3 견적으로 route-panel[data-state=ready]가 됐다
   * @when 뷰포트를 1280×800으로 두고 확인한 뒤 390×844로 바꾼다
   * @then 1280×800에서 패널 왼쪽 끝 ≥ 스왑 카드(region "스왑") 오른쪽 끝이고 두 요소의 세로 범위가 겹치며, 390×844에서 패널 위쪽 끝 ≥ 카드 아래쪽 끝이다
   */
  test("[AC-002] 넓은 화면에서는 패널이 카드 오른쪽, 좁은 화면에서는 카드 아래에 놓인다", async ({
    page,
  }) => {
    // given: 1280×800에서 미연결로 앱을 연다
    await page.setViewportSize(WIDE_VIEWPORT);
    await openApp(page);
    await expect(primaryButton(page)).toHaveAttribute("data-state", "disconnected");

    // given: 보내는 칸 ETH(기본), 받는 칸 USDC, 금액 1 ETH
    await selectToken(page, "out", USDC);
    await expect(tokenButton(page, "in")).toHaveAttribute(
      "data-token-address",
      tokenAddressPattern(ETH),
    );
    await expect(tokenButton(page, "out")).toHaveAttribute(
      "data-token-address",
      tokenAddressPattern(USDC),
    );
    const amount = formatUnits(ETH_IN, DECIMALS_18);
    await amountInput(page, "in").fill(amount);
    await expect(amountInput(page, "in")).toHaveValue(amount);

    // given: 0x 유동성 없음이라 V3 견적으로 패널이 ready다
    await expect(routePanel(page)).toHaveAttribute("data-state", "ready", {
      timeout: QUOTE_SETTLE_TIMEOUT_MS,
    });
    await expect(quoteDetails(page).getByTestId("quote-route")).toHaveAttribute(
      "data-source",
      "v3",
    );
    await expect(swapCard(page)).toBeVisible();
    await expect(routePanel(page)).toBeVisible();

    // then: 1280×800에서 패널은 카드 오른쪽이고 세로 범위가 겹친다
    const wide = await readBoxes(page);
    expect(wide.panel.left, "넓은 화면: 패널 왼쪽 끝 ≥ 카드 오른쪽 끝").toBeGreaterThanOrEqual(
      wide.card.right,
    );
    expect(
      wide.panel.top < wide.card.bottom && wide.card.top < wide.panel.bottom,
      `넓은 화면: 세로 범위 겹침(card ${wide.card.top}~${wide.card.bottom}, panel ${wide.panel.top}~${wide.panel.bottom})`,
    ).toBe(true);

    // when: 390×844로 바꾼다
    await page.setViewportSize(NARROW_VIEWPORT);
    await expect(routePanel(page)).toHaveAttribute("data-state", "ready");

    // then: 390×844에서 패널 위쪽 끝 ≥ 카드 아래쪽 끝(레이아웃이 다시 잡힐 때까지 다시 읽는다)
    await expect
      .poll(
        async () => {
          const narrow = await readBoxes(page);
          return narrow.panel.top >= narrow.card.bottom;
        },
        {
          message: "좁은 화면: 패널 위쪽 끝 ≥ 카드 아래쪽 끝",
          timeout: LAYOUT_SETTLE_TIMEOUT_MS,
        },
      )
      .toBe(true);
  });
});
