import type { NextRequest } from "next/server";

import { handleZeroExProxyRequest } from "@/lib/zerox-proxy";

// 브라우저의 0x 견적 조회를 서버 전용 API 키를 붙여 0x AllowanceHolder `/quote`로 전달한다.
export async function GET(request: NextRequest, ctx: RouteContext<"/api/0x/[chainId]/quote">) {
  const { chainId } = await ctx.params;
  return handleZeroExProxyRequest(request, chainId, "quote");
}
