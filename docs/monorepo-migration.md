# gopepe 모노레포 이전 계획

> 상태: 완료 (2026-11-28). 1~6단계(PR #1), 7단계(PR #3), 8단계(Vercel `gopepe-calc`). 완료 확인 항목 모두 통과

## 1. 목표와 결정 사항

공개 레포 `gopepe-swap`과 `gopepe-calc`를 공개 모노레포 [`tlatjdgh3778/gopepe`](https://github.com/tlatjdgh3778/gopepe) 하나로 합친다. 앞으로 만들 앱(`perps`: 하이퍼리퀴드, `portfolio`: 멀티체인 트래커)도 이 레포에서 개발한다.

| # | 항목 | 결정 |
| --- | --- | --- |
| 1 | 운영 방식 | 공개 레포 하나로 운영한다. 비공개 원본과 공개 미러를 따로 두지 않는다 |
| 2 | 레포 | `tlatjdgh3778/gopepe`. 2026-11-28에 만들었고, `/root/study/gopepe`에 빈 상태로 clone해 두었다 |
| 3 | 버전 통일 | calc 쪽 최신 버전에 맞춘다 (TS 7, Next 16.4, React 19.3 등) |
| 4 | Tailwind | `@tailwindcss/turbopack` 하나로 맞춘다. swap의 PostCSS 방식은 없앤다 |
| 5 | 옮기지 않는 브랜치 | 옛 레포에 그대로 둔다. 새 레포에는 `main`만 옮긴다 |
| 6 | swap `AGENTS.md` | 일단 `apps/swap/` 안에 그대로 둔다 |
| 7 | `packages/ui` | 이번 범위에 넣는다 |
| 8 | `packages/config` | tsconfig, oxlint, oxfmt, vitest 설정을 넣는다 |
| 9 | swap `docs/overview.md` | 볼트 노트 관련 문구를 바꾸지 않는다 |
| 10 | calc 배포 | Vercel에 배포한다. 통합 작업이 끝난 뒤에 한다 |
| 11 | CI 시크릿 | `ETH_MAINNET_RPC_URL`은 요청하면 사용자가 직접 등록한다 |
| 12 | 옛 레포 | 지우지 않는다. README에 새 레포 링크를 먼저 넣고 그다음 archive한다 |
| 13 | 빌드 도구 | Turborepo는 쓰지 않는다. `bun --filter <앱> <스크립트>`로 실행한다 |
| 14 | 공용 패키지 기준 | 두 앱 이상이 실제로 쓰는 것만 패키지로 뺀다. `packages/web3`는 perps를 시작할 때 만든다 |
| 15 | 디자인 토큰 | 색, 폰트, radius 값을 `packages/ui`의 공용 테마 하나로 통일한다 |
| 16 | 공용 테마 기준 | calc 팔레트(shadcn 기본 이름)를 기준으로 한다 |
| 17 | 공용 폰트 | Pretendard. mono 폰트는 Geist Mono |
| 18 | 앱 전용 토큰 | calc의 `--profit`, `--loss`, swap의 `--error`, `--warning`, `--space-*`도 모두 공용 테마에 넣는다 |
| 19 | 테마 통일 시점 | 이전(1~6단계)을 마치고 검증한 뒤 별도 단계(7단계)로 한다 |
| 20 | 작업 브랜치 | `main`에는 이 문서만 담은 첫 커밋을 둔다. 이전 작업(1~6단계)은 `chore/monorepo-migration` 브랜치에서 하고 PR로 `main`에 합친다 |
| 21 | PR 머지 방식 | merge commit만 쓴다. squash와 rebase 머지는 옮겨 온 커밋 기록을 뭉개므로 레포 설정에서 끈다 |

## 2. 현재 상태 (2026-11-28 확인)

|  | gopepe-swap | gopepe-calc |
| --- | --- | --- |
| 로컬 경로 | `/root/study/gopepe-swap` | `/root/study/gopepe-calc` |
| 공개 여부 | PUBLIC | PUBLIC |
| 상태 | v1과 F9~F11 완료. PR #14까지 머지 | v1(F-6 포함) 완료. F-6은 PR #8로 머지 |
| 커밋 수 / 마지막 커밋 | 34 / 2026-11-27 | 30 / 2026-11-28 |
| 로컬과 원격 | 같음 | 같음 |
| 태그 | `v1.0.0` | 없음 |
| 배포 | Vercel `https://gopepe-swap.vercel.app` | 없음 (통합 후 배포) |
| `CLAUDE.md` | 66줄 | 75줄 |
| 원격 브랜치 (main 외) | `practice/v1`, `feat/*` 7개 | `feat/F-6-pyramid-terminal` |
| CI | `.github/workflows/ci.yml` (`check`, `e2e`) | `.github/workflows/ci.yml` (`check`, `e2e`) |

### git에 없어서 직접 복사해야 하는 파일

| 원본 | 대상 |
| --- | --- |
| `gopepe-swap/.env.local` | `apps/swap/.env.local` |
| `gopepe-swap/CLAUDE.local.md` | `apps/swap/CLAUDE.local.md` |
| `gopepe-swap/docs/overview.md` | `apps/swap/docs/overview.md` |

`CLAUDE.local.md`와 `docs/overview.md`는 swap에서 `.git/info/exclude`로 제외하던 파일이다. 새 레포의 `.git/info/exclude`에도 `apps/swap/` 경로로 같은 항목을 넣는다. `.env.local`은 E2E에 필요하므로 4단계 검증 전에 복사한다.

### 의존성 차이 (calc 쪽으로 통일)

| 패키지 | swap | calc |
| --- | --- | --- |
| next (`@next/env`) | 16.3.4 | ^16.4.6 |
| react / react-dom | 19.2.8 | ^19.3.1 |
| typescript | ^5 | ^7.0.2 |
| oxlint / oxfmt | ^1.82 / ^0.67 | ^1.94 / ^0.79 |
| vitest / @playwright/test | ^5.0.5 / ^1.64.1 | ^5.1.1 / ^1.65.1 |
| @types/node | ^20 | ^26.6.6 |
| jsdom | ^30 | ^31 |
| Tailwind 연결 | `@tailwindcss/postcss`와 `postcss.config.mjs` | `@tailwindcss/turbopack` (`next.config.ts`의 `turbopack.rules`) |
| tailwindcss | ^4 | ^4.3.5 |
| shadcn 위치 | devDependencies | dependencies |

- swap에만 있는 것: `wagmi`, `viem`, `@tanstack/react-query`, `@next/env`, `test:fork`, `check:build`
- calc에만 있는 것: `recharts`(3.8.0 고정), `pretendard`, `vite`, `@testing-library/user-event`, `.oxlintrc.json`, `.oxfmtrc.json`
- `format` 스크립트: swap은 `oxfmt .`, calc는 `oxfmt`
- Node는 두 앱 모두 `.nvmrc` v24.21.0이고, bun은 1.4.2다.

### 포트

| 앱 | dev | E2E 앱 | 기타 |
| --- | --- | --- | --- |
| swap | 3000 (기본값, 명시 안 됨) | 3100 (`config/e2e.ts`) | anvil 8546 (E2E), 8547 (fork 테스트) |
| calc | `DEV_PORT:-3200` | `E2E_PORT:-3201` | - |

### UI와 디자인 토큰

- shadcn 컴포넌트: swap은 button, dialog, dropdown-menu, popover, select를 쓰고, calc는 card, input, label, select, tabs, toggle, toggle-group을 쓴다. 공통은 `select` 하나다.
- 두 앱의 `select.tsx`는 각자 고쳐져 있다. swap은 크기 클래스를 `className`으로 덮어쓸 수 있게 바꿨고, calc는 애니메이션에 `motion-safe:`를 붙였다. 합칠 때 두 변경을 모두 살린다.
- 디자인 토큰은 많이 다르다.
  - swap: 자체 팔레트(`--bg`, `--surface`, `--raised` 등), `--space-*` 간격 단위, px 단위 radius, Geist 폰트
  - calc: shadcn 기본 이름(`--background`, `--primary` 등), `--profit`, `--loss`, `--warning-*`, `--radius` 기반 계산식, Pretendard 폰트
  - 공통점은 두 앱 모두 shadcn 의미 토큰(`--background`, `--primary`, `--border`, `--ring` 등)을 정의한다는 것이다. swap은 자체 팔레트를 이 이름에 연결해 둔다.

### 확인한 것

- swap `check:build`는 `scripts/..`를 기준으로 `.next`와 `.next-e2e`를 찾는다. 앱 폴더가 `apps/swap`으로 옮겨져도 경로가 그대로 맞는다.
- swap `next.config.ts`는 E2E 빌드에 `distDir: ".next-e2e"`를 쓴다. Tailwind를 turbopack으로 바꿀 때 이 분기와 `turbopack.rules`를 같이 넣어야 한다.

## 3. 목표 구조

```
gopepe/
├── apps/
│   ├── swap/              # 기존 gopepe-swap (docs/, AGENTS.md, CLAUDE.md 유지)
│   └── calc/              # 기존 gopepe-calc (docs/, CLAUDE.md 유지)
├── packages/
│   ├── config/            # @gopepe/config
│   └── ui/                # @gopepe/ui
├── docs/
│   └── monorepo-migration.md
├── .github/workflows/
│   ├── ci-swap.yml
│   └── ci-calc.yml
├── .gitignore
├── .nvmrc                 # v24.21.0
├── CLAUDE.md              # 공통 규칙 + 영역별 라우팅 표
├── package.json
└── bun.lock               # 레포 전체에 하나
```

### 루트 `package.json`

```jsonc
{
  "name": "gopepe",
  "private": true,
  "packageManager": "bun@1.4.2",
  "workspaces": {
    "packages": ["apps/*", "packages/*"],
    "catalog": {
      "next": "^16.4.6",
      "@next/env": "^16.4.6",
      "react": "^19.3.1",
      "react-dom": "^19.3.1",
      "typescript": "^7.0.2",
      "@types/node": "^26.6.6",
      "@types/react": "^19.3.0",
      "@types/react-dom": "^19.3.0",
      "tailwindcss": "^4.3.5",
      "@tailwindcss/turbopack": "^4.3.5",
      "oxlint": "^1.94.0",
      "oxfmt": "^0.79.0",
      "vitest": "^5.1.1",
      "vite": "^8.3.8",
      "@vitejs/plugin-react": "^6.3.0",
      "jsdom": "^31.0.1",
      "@playwright/test": "^1.65.1",
      "@testing-library/dom": "^10.4.2",
      "@testing-library/react": "^16.3.3"
      // @base-ui/react, class-variance-authority, cn, lucide-react, tw-animate-css, shadcn도 여기에 둔다
    }
  },
  "ignoreScripts": ["sharp", "unrs-resolver"],
  "trustedDependencies": ["sharp", "unrs-resolver"]
}
```

- 앱과 패키지에서는 `"next": "catalog:"`처럼 참조한다. catalog에 있는 패키지는 버전을 직접 적지 않는다.
- `packageManager`, `ignoreScripts`, `trustedDependencies`는 루트에만 둔다. 앱 쪽에서는 지운다.
- 한 앱만 쓰는 패키지(`wagmi`, `viem`, `recharts`, `pretendard` 등)는 catalog에 넣지 않고 그 앱의 `package.json`에 버전을 적는다.

### `packages/config` (@gopepe/config)

| 파일 | 내용 | 출발점 |
| --- | --- | --- |
| `tsconfig.base.json` | 공통 compilerOptions. 앱은 `extends`하고 `paths`, `include`만 둔다 | calc의 tsconfig |
| `oxlint.json` | 공통 린트 규칙 | calc의 `.oxlintrc.json` |
| `oxfmt.json` | 공통 포맷 설정 | calc의 `.oxfmtrc.json` |
| `vitest.ts` | jsdom 환경과 React 플러그인 같은 기본 설정. 앱은 `mergeConfig`로 확장한다 | 두 앱의 `vitest.config.mts` 공통 부분 |

swap에는 oxlint/oxfmt 설정 파일이 없었다. 공통 설정을 처음 적용하면 린트와 포맷 결과가 바뀔 수 있다.

5단계에서 실제로 적용한 방식:

- `tsconfig.base.json`의 `target`은 `ES2020`이다. calc는 `ES2017`이었지만 swap이 BigInt 리터럴(viem)을 쓰므로 높은 쪽에 맞췄다. 앱은 `"extends": "@gopepe/config/tsconfig.base.json"`으로 상속한다.
- oxlint: 앱의 `.oxlintrc.json`이 `"extends": ["../../packages/config/oxlint.json"]`로 상속하고, `ignorePatterns`는 앱 기준 경로라 앱에 둔다. Vitest는 `expect(값, 메시지)`를 허용하므로 공용 설정에서 `vitest/valid-expect`의 `maxArgs`를 2로 둔다.
- oxfmt는 `extends`가 없어서 앱의 `oxfmt.config.mts`가 `@gopepe/config/oxfmt.json`을 import해 그대로 내보낸다.
- vitest: 앱의 `vitest.config.mts`가 `baseVitestConfig`에 `mergeConfig`로 include·exclude 등을 더한다. `vitest.setup.ts`는 Testing Library 인스턴스가 앱과 같아야 하므로 각 앱에 둔다. swap의 `vitest.fork.config.mts`는 node 환경 전용이라 공용 설정을 쓰지 않는다.
- 공용 린트 규칙 중 swap 기존 코드에서 걸리는 규칙은 처음에 swap `.oxlintrc.json`에서 껐다가, 이전 뒤 줄 단위 예외로 좁혔다(7장).

### `packages/ui` (@gopepe/ui)

- 처음에는 공통 컴포넌트인 `select`만 옮긴다. 앱 하나만 쓰는 컴포넌트는 각 앱의 `components/ui`에 둔다.
- 컴포넌트는 shadcn 의미 토큰(`bg-popover`, `border-input`, `ring-ring` 등)만 쓴다. 두 앱 모두 이 이름을 정의하므로, 5단계에서는 토큰을 아직 합치지 않아도 각 앱에서 동작한다.
- Tailwind가 패키지 소스를 스캔하도록 각 앱 `globals.css`에 `@source "../../../packages/ui/src";`를 추가한다. 경로는 앱 위치에 맞게 조정한다.
- 7단계에서 공용 테마 `packages/ui/src/theme.css`를 추가한다. 이 파일은 calc 팔레트를 기준으로 색, radius, 간격(`--space-*`), 손익색과 경고색을 정의하고, 폰트 변수(`--font-sans`는 Pretendard, `--font-mono`는 Geist Mono)도 담는다. 각 앱 `globals.css`는 이 파일을 import하고, 앱에만 필요한 스타일만 남긴다.
- 폰트 파일 로딩(`next/font`)은 앱의 `layout.tsx`에서 하지만, 변수 이름은 공용 테마와 똑같이 맞춘다.

### 루트 `CLAUDE.md` 라우팅 표

| 영역 | 구현 방식 | 단위 테스트 | E2E |
| --- | --- | --- | --- |
| `apps/swap` | `apps/swap/CLAUDE.md`를 따른다 | `bun --filter gopepe-swap test` | `test:e2e`, `test:fork` (anvil 필요) |
| `apps/calc` | `apps/calc/CLAUDE.md`를 따른다 | `bun --filter gopepe-calc test` | `test:e2e` |
| `packages/ui` | shadcn과 `@base-ui/react`를 쓰고 의미 토큰만 사용한다 | 두 앱의 테스트로 확인한다 | 두 앱의 E2E로 확인한다 |
| `packages/config` | 바꾸면 모든 앱에 영향이 간다 | 두 앱 모두 `lint`, `typecheck`, `test` | - |

앱별 `CLAUDE.md`에는 그 앱에만 해당하는 내용만 남긴다. 공통 규칙은 루트로 올린다.

## 4. 이전 절차

명령은 사용자가 직접 실행한다. 커밋 단위는 각 단계에 적었다.

### 0. 준비

```bash
apt install git-filter-repo   # 또는 pip install git-filter-repo
```

### 1. 원본을 새로 clone한다

작업 중인 로컬 레포에서 하면 안 된다. 새로 clone하면 로컬 브랜치는 `main` 하나뿐이고, 결정 5에 따라 다른 브랜치는 옮기지 않는다.

```bash
cd /tmp && git clone https://github.com/tlatjdgh3778/gopepe-swap.git swap \
        && git clone https://github.com/tlatjdgh3778/gopepe-calc.git calc
```

### 2. 경로, 태그, PR 참조를 다시 쓴다

```bash
printf '%s\n' 'regex:(?<![\w/])#(\d+)==>tlatjdgh3778/gopepe-swap#\1' > /tmp/pr-refs-swap.txt
printf '%s\n' 'regex:(?<![\w/])#(\d+)==>tlatjdgh3778/gopepe-calc#\1' > /tmp/pr-refs-calc.txt

cd /tmp/swap && git filter-repo --to-subdirectory-filter apps/swap \
  --tag-rename ':swap-' --replace-message /tmp/pr-refs-swap.txt
cd /tmp/calc && git filter-repo --to-subdirectory-filter apps/calc \
  --tag-rename ':calc-' --replace-message /tmp/pr-refs-calc.txt
```

- PR 참조를 바꾸는 이유: 커밋 메시지의 `#14` 같은 번호가 새 레포의 이슈로 잘못 링크되는 것을 막는다.
- 태그 이름을 바꾸는 이유: `v1.0.0`을 `swap-v1.0.0`으로 바꿔 다른 앱 태그와 겹치지 않게 한다.

### 3. 병합한다

`/root/study/gopepe`는 이미 clone해 둔 빈 레포다. `git init`은 하지 않는다. 첫 커밋은 이 문서로 `main`에 하고, `main`을 push해 PR의 기준 브랜치로 만든다(결정 20).

```bash
cd /root/study/gopepe
# main 첫 커밋: docs/monorepo-migration.md → push
git switch -c chore/monorepo-migration

git remote add swap /tmp/swap && git fetch swap --tags
git merge --allow-unrelated-histories swap/main -m "gopepe-swap을 apps/swap으로 가져오기"
git remote remove swap

git remote add calc /tmp/calc && git fetch calc --tags
git merge --allow-unrelated-histories calc/main -m "gopepe-calc를 apps/calc로 가져오기"
git remote remove calc
```

두 레포가 서로 다른 폴더로 들어가므로 충돌은 없다. 이 단계에서는 파일 내용을 고치지 않는다.

4~6단계 커밋도 이 브랜치에 쌓는다. 6단계까지 마치면 PR을 열고 merge commit으로 `main`에 합친다(결정 21).

### 4. 워크스페이스로 전환한다

커밋을 아래 세 개로 나눈다.

1. **워크스페이스 구성**: 루트에 `package.json`(3장), `.gitignore`(`node_modules`, `.next`, `.next-e2e`, `test-results`, `*.tsbuildinfo`, `.env*.local`, `.claude/worktrees/`), `.nvmrc`를 만든다. 앱의 `packageManager`, `ignoreScripts`, `trustedDependencies`와 앱별 `bun.lock`을 지우고 루트에서 `bun install`을 실행한다. 이 커밋에서는 버전을 바꾸지 않는다.
2. **버전 통일**: 앱 의존성을 `catalog:` 참조로 바꾼다. 이때 swap이 TS 7, Next 16.4, React 19.3으로 올라간다. swap의 `lint`, `typecheck`, `test`, `test:e2e`, `test:fork`, `check:build`가 통과해야 한다.
3. **swap Tailwind 전환**: `@tailwindcss/postcss`와 `postcss.config.mjs`를 지우고 `next.config.ts`에 `turbopack.rules`를 넣는다. 기존 E2E `distDir` 분기는 그대로 유지한다. 화면이 전과 같은지 E2E와 눈으로 확인한다.

이 단계에서 swap dev 포트를 `next dev -p ${DEV_PORT:-3000}`으로 명시한다.

Next가 워크스페이스 루트를 잘못 잡는다는 경고를 내면 `next.config.ts`에 `turbopack.root`(필요하면 `outputFileTracingRoot`도)를 레포 루트로 지정한다.

### 5. 공용 패키지를 빼낸다

1. **`packages/config`**: 설정 파일을 옮기고, 두 앱이 이 설정을 `extends`하거나 `mergeConfig`로 쓰게 바꾼다.
2. **포맷 변경만 담은 커밋**: 공통 oxfmt 설정으로 `format`을 실행한 결과만 따로 커밋한다. 리뷰할 때 실제 변경과 섞이지 않게 하려는 것이다.
3. **`packages/ui`**: 두 앱의 수정을 합친 `select`를 옮긴다. 두 앱이 `@gopepe/ui`에서 import하도록 바꾸고, `globals.css`에 `@source`를 추가한다.

### 6. 레포 밖 설정을 정리한다

**CI**
- 두 앱의 `ci.yml`을 루트 `.github/workflows/ci-swap.yml`과 `ci-calc.yml`로 옮긴다. 옮긴 뒤 `apps/*/.github`는 지운다.
- 워크플로 이름은 `CI (swap)`, `CI (calc)`로 정한다. 잡 이름에도 앱 이름을 붙여 required check가 겹치지 않게 한다.
- `paths` 필터에는 `apps/<앱>/**`, `packages/**`, `bun.lock`, `package.json`, 워크플로 파일 자신을 넣는다.
- `bun install --frozen-lockfile`은 루트에서 실행한다. 그 뒤 단계에만 `working-directory: apps/<앱>`을 준다.
- `node-version-file: .nvmrc`와 `bun-version-file: package.json`은 루트 파일을 가리키게 한다.
- swap e2e를 CI에서 처음 돌리기 전에 새 레포에 `ETH_MAINNET_RPC_URL` 시크릿을 등록한다. 등록은 사용자가 한다.

**git에 없는 파일**: 2장의 목록대로 복사한다(4단계에서 먼저 복사했다면 넘어간다).

**`CLAUDE.md`**: 루트 `CLAUDE.md`에 3장의 라우팅 표와 공통 규칙(환경, 의존성, 공용 패키지, CI, 머지 방식)을 둔다. 앱 `CLAUDE.md`에서는 루트와 겹치는 내용을 빼고, 옮긴 파일 경로(CI, oxfmt 설정, `select`)를 고친다.

**swap Vercel**
- 이전 PR을 `main`에 머지한 뒤에 바꾼다. 그 전의 `main`에는 `apps/swap`이 없어서 프로덕션 빌드가 실패한다.
- 기존 프로젝트의 Git 연결을 `gopepe`로 바꾸고 Root Directory를 `apps/swap`으로 지정한다. 프로젝트 이름은 그대로 둔다(배포 주소 유지).
- "Include files outside the root directory"가 켜져 있는지 확인한다. `packages/*`와 루트 `bun.lock`을 써야 하기 때문이다.
- 관련 없는 변경으로 빌드되지 않도록 "Skip deployments when there are no changes" 같은 설정을 켠다.
- 환경변수는 프로젝트에 붙어 있으므로 다시 넣을 필요가 없다.

**옛 레포**
1. 두 레포 README 맨 위에 새 레포 링크를 넣고 push한다.
2. 그다음 archive한다. archive하면 읽기 전용이 되므로 순서를 바꾸면 안 된다.
3. `v1.0.0`에 GitHub Release가 있다면 새 레포에서 `swap-v1.0.0`으로 다시 만든다.

### 7. 테마를 통일한다

1~6단계를 마치고 5장 완료 확인의 이전 항목이 통과한 뒤에 시작한다. 화면이 바뀌는 단계이므로 이전 작업과 커밋, PR을 따로 둔다.

1. **공용 테마 추가**: calc `globals.css`의 토큰을 `packages/ui/src/theme.css`로 옮긴다. swap 전용 토큰(`--error`, `--warning`, `--space-*`)을 calc 팔레트에 맞는 값으로 추가한다. calc가 이 테마를 import하게 바꾼다. calc 화면은 거의 바뀌지 않아야 한다.
2. **swap 토큰 이름 정리**: swap 코드의 자체 토큰 클래스를 shadcn 이름으로 바꾼다. swap `globals.css`에 연결 관계가 정의돼 있다(`--surface`는 `--card`/`--popover`, `--raised`는 `--secondary`, `--accent-ink`는 `--primary-foreground`, `--error`는 `--destructive` 등). 바꾸는 범위는 이 작업을 시작할 때 `grep`으로 센다.
3. **swap에 공용 테마 적용**: swap `globals.css`의 자체 팔레트를 지우고 공용 테마를 import한다. 폰트를 Geist에서 Pretendard로 바꾸고 mono는 Geist Mono를 유지한다. swap의 radius가 px 단위에서 `--radius` 계산식으로 바뀌므로 모서리 크기를 눈으로 확인한다.
4. **확인**: 두 앱의 `test:e2e`가 통과하고, 주요 화면을 눈으로 확인한다. 색 대비가 떨어지는 곳이 없는지 본다(특히 swap의 오류색과 경고색).

swap은 Vercel 연결이 바뀐 상태라서 이 단계의 `main` 머지가 곧 프로덕션 화면 변경이 된다. 머지 전에 Preview 배포로 확인한다.

### 8. calc를 Vercel에 배포한다

7단계까지 마친 뒤에 한다. 테마가 정해진 상태로 처음 배포해야 배포 직후 화면이 다시 바뀌는 일이 없다. 새 Vercel 프로젝트를 만들고 Root Directory를 `apps/calc`로 지정한다. 프로젝트 이름은 배포할 때 정한다.

## 5. 완료 확인

- [x] `git log -- apps/swap/<파일>`에서 통합 이전 커밋까지 보인다. calc도 같다.
- [x] 태그 `swap-v1.0.0`이 있다.
- [x] 루트에서 `bun install` 한 번으로 설치되고, `bun.lock`은 루트에 하나만 있다.
- [x] 두 앱 모두 `format:check`, `lint`, `typecheck`, `test`, `test:e2e`, `build`가 통과한다. swap은 `test:fork`와 `check:build`도 통과한다.
- [x] catalog에 있는 패키지는 어느 앱에서도 버전을 직접 적지 않는다.
- [x] 두 앱이 `select`를 `@gopepe/ui`에서 가져오고, 화면이 전과 같다 (6단계까지 기준). swap select 팝업은 동작 줄이기 설정에서 확대·슬라이드하지 않는다(calc 수정 반영).
- [x] 두 앱이 `@gopepe/config`의 tsconfig, oxlint, oxfmt, vitest 설정을 쓴다.
- [x] GitHub Actions에서 `CI (swap)`과 `CI (calc)`가 통과한다. swap e2e는 새로 등록한 시크릿으로 돈다.
- [x] 한쪽 앱만 바꾼 PR에서는 그 앱의 워크플로만 돈다. calc만 바꾼 PR #5는 `CI (calc)`만, swap만 바꾼 PR #6은 `CI (swap)`만 돌았다. Vercel도 영향받지 않은 프로젝트는 "Skipped - Not affected"로 건너뛰었다.
- [x] 두 앱의 dev 서버를 동시에 띄워도 포트가 겹치지 않는다 (3000, 3200).
- [x] `https://gopepe-swap.vercel.app`이 새 레포 기준 배포로 정상 응답한다.
- [x] 루트에서 `git status`가 깨끗하다 (빌드 결과물이나 `.env.local`이 잡히지 않는다).
- [x] 옛 레포 두 개의 README에 새 레포 링크가 있고, 두 레포가 archive돼 있다.
- [x] 두 앱의 `globals.css`가 `@gopepe/ui` 공용 테마를 import하고, 자체 색 팔레트를 정의하지 않는다 (7단계).
- [x] swap 코드에 자체 토큰 클래스(`bg-surface`, `text-faint` 등)가 남아 있지 않다 (7단계).
- [x] 두 앱 모두 Pretendard로 표시된다 (7단계).
- [x] calc가 Vercel에 배포돼 정상 응답한다 (`https://gopepe-calc.vercel.app`).

## 6. 실행 전에 확인받을 작업

외부에 영향이 있거나 되돌리기 어려운 작업이다.

| 작업 | 시점 |
| --- | --- |
| `main` 첫 커밋 push | 3단계 시작 전 |
| 레포 머지 설정 변경 (squash와 rebase 끄기) | 이전 PR을 열기 전 |
| `chore/monorepo-migration` push | 3단계 이후 매 단계 |
| 이전 PR 머지 (merge commit) | 6단계, swap Vercel 연결 변경 전 |
| `ETH_MAINNET_RPC_URL` 시크릿 등록 (사용자가 직접) | 6단계, swap e2e를 CI에서 처음 돌리기 전 |
| swap Vercel Git 연결 변경 | 6단계 |
| 옛 레포 README 수정과 archive | 6단계 마지막 |
| 테마 통일 PR 머지 (swap 프로덕션 화면이 바뀜) | 7단계 |
| calc Vercel 프로젝트 생성과 배포 | 8단계 |

## 7. 미결 항목

작업 중에 새로 생기면 여기에 적는다.

| 항목 | 내용 | 처리 시점 |
| --- | --- | --- |
| ~~swap 린트 예외~~ (해결) | 규칙 6개를 다시 켰다. 제품 코드 8곳은 `<img>`(외부 토큰 로고, 지갑 data URI 아이콘), 글자 기호의 `role="img"`, 블록 요소를 담는 `role="status"`, 실행 초기화 effect, React Compiler 미사용 `useMemo`라 그 줄에만 이유를 적은 `oxlint-disable-next-line`을 둔다. `vitest/expect-expect`는 `assertFunctionNames`에 검증 헬퍼(`expect*` 등)를 등록했고, mock 타입 인자를 붙였다. `vitest/no-conditional-expect`는 표본을 `if/else`로 나누는 swap 테스트 스타일이라 `__tests__/**`에서만 끈다 | 2026-11-28 |
