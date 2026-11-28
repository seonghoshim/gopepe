# gopepe

gopepe 앱을 모은 bun 워크스페이스 모노레포다. 앱은 `apps/`, 앱이 같이 쓰는 코드와 설정은 `packages/`에 둔다.

## 영역별 라우팅

작업하는 경로에 맞는 문서와 명령을 따른다.

| 영역 | 구현 방식 | 단위 테스트 | E2E |
| --- | --- | --- | --- |
| `apps/swap` | `apps/swap/CLAUDE.md`를 따른다 | `bun --filter gopepe-swap test` | `test:e2e`, `test:fork` (anvil 필요) |
| `apps/calc` | `apps/calc/CLAUDE.md`를 따른다 | `bun --filter gopepe-calc test` | `test:e2e` |
| `packages/ui` | shadcn과 `@base-ui/react`를 쓰고 의미 토큰(`bg-popover`, `border-input` 등)만 사용한다 | 두 앱의 테스트로 확인한다 | 두 앱의 E2E로 확인한다 |
| `packages/config` | 바꾸면 모든 앱에 영향이 간다 | 두 앱 모두 `lint`, `typecheck`, `test` | - |

## 환경

- 패키지 매니저는 bun(`packageManager: bun@1.4.2`, 루트 `package.json`)이고, Node 버전은 루트 `.nvmrc`를 따른다.
- 설치는 레포 루트에서 `bun install` 한 번으로 한다. lock은 루트 `bun.lock` 하나뿐이다.
- 앱 스크립트는 루트에서 `bun --filter <패키지 이름> <스크립트>`로 실행하거나, 앱 폴더에서 `bun run <스크립트>`로 실행한다. Turborepo는 쓰지 않는다.
- `bun test`는 Bun 내장 테스트 러너다. 테스트는 반드시 `bun run test`로 실행한다.
- Playwright 첫 실행 전에 `bunx playwright install chromium`을 실행한다. 시스템 라이브러리 오류가 나면 `bunx playwright install-deps chromium`을 실행한다.

## 의존성

- 두 앱 이상이 쓰는 의존성은 루트 `package.json`의 `workspaces.catalog`에 버전을 적고, 앱과 패키지에서는 `"catalog:"`로 참조한다. catalog에 있는 패키지는 앱에서 버전을 직접 적지 않는다.
- 한 앱만 쓰는 의존성(`wagmi`, `viem`, `recharts`, `pretendard` 등)은 그 앱의 `package.json`에 버전을 적는다.
- 워크스페이스 패키지는 `"workspace:*"`로 참조한다.

## 공용 패키지

- `packages/config`(`@gopepe/config`): `tsconfig.base.json`, `oxlint.json`, `oxfmt.json`, `vitest.ts`. 앱은 `tsconfig.json`의 `extends`, `.oxlintrc.json`의 `extends`, `oxfmt.config.mts`의 import, `vitest.config.mts`의 `mergeConfig`로 쓴다.
- `packages/ui`(`@gopepe/ui`): 두 앱 이상이 실제로 쓰는 UI 컴포넌트만 둔다(지금은 `select`). 한 앱만 쓰는 컴포넌트는 그 앱의 `components/ui`에 둔다.
  - TSX 소스 그대로 내보내므로 앱 `next.config.ts`의 `transpilePackages`에 `@gopepe/ui`를 넣는다.
  - 앱 `globals.css`의 `@source "../../../packages/ui/src";`가 있어야 Tailwind가 패키지 클래스를 생성한다.
- 새 공용 패키지는 두 앱 이상이 실제로 쓸 때 만든다.

## CI

- 앱마다 루트 워크플로가 하나씩 있다: `.github/workflows/ci-swap.yml`(`CI (swap)`), `.github/workflows/ci-calc.yml`(`CI (calc)`).
- `paths` 필터로 그 앱, `packages/`, 루트 `package.json`·`bun.lock`·`.nvmrc`, 워크플로 자신이 바뀔 때만 돈다.
- 설치는 루트에서 하고, 그 뒤 단계는 앱 폴더에서 실행한다.

## 브랜치와 머지

- `main`에 직접 커밋하지 않고 PR로 머지한다.
- 머지는 merge commit만 쓴다(레포 설정에서 squash와 rebase 머지를 껐다). 커밋 기록과 `Session` 트레일러를 보존하기 위해서다.
- 태그는 앱 이름을 앞에 붙인다(예: `swap-v1.0.0`).
- 레포 이전 계획과 경과는 `docs/monorepo-migration.md`에 있다.
