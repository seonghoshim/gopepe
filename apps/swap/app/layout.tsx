import type { Metadata } from "next";

import { Geist_Mono } from "next/font/google";
import localFont from "next/font/local";
import { cookies, headers } from "next/headers";

import { getWagmiInitialState } from "@/config/wagmi";
import { SELECTED_CHAIN_COOKIE, parseSelectedChainId } from "@/lib/selected-chain";
import { AppProviders } from "@/providers/app-providers";

import "./globals.css";

const Pretendard = localFont({
  src: "../node_modules/pretendard/dist/web/variable/woff2/PretendardVariable.woff2",
  variable: "--font-pretendard",
  weight: "45 920",
  display: "swap",
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "GOPEPE Swap",
  description: "이더리움·Base·Arbitrum의 Uniswap V3 단일 홉 스왑",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const cookieStore = await cookies();
  const initialChainId = parseSelectedChainId(cookieStore.get(SELECTED_CHAIN_COOKIE)?.value);
  const initialState = getWagmiInitialState((await headers()).get("cookie"));

  return (
    <html lang="ko" className={`${Pretendard.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        <AppProviders initialChainId={initialChainId} initialState={initialState}>
          {children}
        </AppProviders>
      </body>
    </html>
  );
}
