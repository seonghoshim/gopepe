# gopepe

암호화폐 거래를 돕는 작은 웹 앱 모음입니다. 앱마다 따로 배포하고, 코드는 이 모노레포 하나에서 관리합니다.

## 앱

| 앱                       | 설명                                            | 주소                                                     |
| ------------------------ | ----------------------------------------------- | -------------------------------------------------------- |
| [GOPEPE Swap](apps/swap) | Ethereum, Base, Arbitrum을 위한 Uniswap V3 스왑 | [gopepe-swap.vercel.app](https://gopepe-swap.vercel.app) |
| [GOPEPE Calc](apps/calc) | USDT 무기한 선물 피라미딩 계산기                | [gopepe-calc.vercel.app](https://gopepe-calc.vercel.app) |

## 구조

```
gopepe/
├── apps/
│   ├── swap/          # GOPEPE Swap
│   └── calc/          # GOPEPE Calc
├── packages/
│   ├── config/        # @gopepe/config: tsconfig, oxlint, oxfmt, vitest 공통 설정
│   └── ui/            # @gopepe/ui: 공용 테마와 UI 컴포넌트
└── docs/              # 레포 공통 문서
```

- 두 앱이 같이 쓰는 설정과 UI는 `packages/`에 두고, 한 앱만 쓰는 코드는 그 앱 안에 둡니다.
- 두 앱 모두 공용 테마(`@gopepe/ui/theme.css`)를 써서 색, 모서리, 폰트(Pretendard, Geist Mono)가 같습니다.

## 기술 스택

- bun 1.4 워크스페이스와 catalog(공통 의존성 버전 관리)
- Next.js 16, React 19, TypeScript 7
- Tailwind CSS 4, shadcn/ui, Base UI
- Vitest, Playwright, oxlint, oxfmt
- GitHub Actions, Vercel

## 시작하기

Node 24.21.0(`.nvmrc`)과 bun 1.4.2가 필요합니다. 의존성은 레포 루트에서 한 번에 설치합니다.

```bash
bun install
```

앱은 루트에서 `bun --filter`로 실행하거나, 앱 폴더로 들어가 `bun run`으로 실행합니다.

```bash
bun --filter gopepe-swap dev   # http://localhost:3000
bun --filter gopepe-calc dev   # http://localhost:3200
```

앱별 환경 변수, 테스트, 기능 설명은 각 앱의 README를 봅니다.

## CI와 배포

- 앱마다 GitHub Actions 워크플로가 있습니다(`CI (swap)`, `CI (calc)`). 그 앱이나 `packages/`, 루트 설정이 바뀐 PR에서만 돕니다.
- 앱마다 Vercel 프로젝트가 따로 있어 `main`에 머지되면 바뀐 앱만 배포합니다.
- `main`에는 PR로만 머지하고, 머지는 merge commit으로 합니다.

## 이력

`gopepe-swap`과 `gopepe-calc`는 원래 별도 레포였고, 2026-11-28에 커밋 기록을 그대로 옮겨 이 레포로 합쳤습니다. 옛 레포는 읽기 전용으로 보관합니다. 이전 과정은 [`docs/monorepo-migration.md`](docs/monorepo-migration.md)에 있습니다.
