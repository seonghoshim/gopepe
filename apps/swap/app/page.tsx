import { ConnectModalProvider } from "@/components/connect-modal";
import { RoutePanel } from "@/components/route-panel";
import { SiteHeader } from "@/components/site-header";
import { SwapCard } from "@/components/swap-card";

export default function Home() {
  return (
    <ConnectModalProvider>
      <SiteHeader />
      <main className="flex flex-1 items-start justify-center px-4 py-8 sm:px-6 sm:py-12">
        {/* 넓은 화면은 패널이 없으면 카드만 가운데, 패널(스켈레톤 포함)이 있으면 카드 오른쪽 열이다. 좁은 화면은 카드 아래다(route-panel AC-002). */}
        <div className="grid w-full max-w-[560px] grid-cols-[minmax(0,1fr)] gap-6 lg:w-auto lg:max-w-none lg:grid-cols-[560px] lg:items-start lg:has-[>[data-testid=route-panel]]:grid-cols-[560px_minmax(0,400px)]">
          <SwapCard />
          <RoutePanel />
        </div>
      </main>
    </ConnectModalProvider>
  );
}
