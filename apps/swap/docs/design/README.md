# 디자인 기준

방향은 시안 A(다크 + 민트)다. 기준 스크린샷은 `wireframe/`에 있다. 시안 코드는 그대로 넣지 않는다.

2026-11-28부터 색·radius·간격·폰트는 모노레포 공용 테마 `@gopepe/ui/theme.css`(`packages/ui/src/theme.css`, calc 팔레트 기준)를 쓴다. 앱 `app/globals.css`는 이 테마를 import만 하고 자체 팔레트를 정의하지 않는다.

## 이름

- 표시명: `GOPEPE Swap`
- 로고: 미정. 정해질 때까지 글자만 쓴다.

## 폰트

본문은 Pretendard(`--font-sans`), 숫자·주소는 Geist Mono(`--font-mono`)다. 폰트 파일은 `app/layout.tsx`의 `next/font`가 로드한다.

## 토큰

클래스는 shadcn 의미 토큰 이름을 쓴다. 이전 swap 토큰과의 대응은 다음과 같다.

| 이전 토큰 | 지금 쓰는 토큰 |
| --- | --- |
| `--bg` | `--background` |
| `--surface` | `--card`, `--popover` |
| `--field` | `--muted` |
| `--raised` | `--secondary` |
| `--border` | `--border` |
| `--text` | `--foreground` |
| `--muted`, `--faint` | `--muted-foreground` |
| `--accent` | `--primary` |
| `--accent-ink` | `--primary-foreground` |
| `--error` | `--destructive` |
| `--warning` | `--warning-foreground` (배경은 `--warning`, 테두리는 `--warning-border`) |
| `--radius-sm` / `--radius-md` / `--radius-lg` | `--radius`(0.625rem) 계산식: 6px / 8px / 10px |
| `--radius-pill` | `rounded-full` |
| `--space-*` | 같은 이름, 같은 값 |

## 시안 A 상태 보완 (2026-11-10)

> 이 절의 토큰 이름과 대비 수치는 공용 테마 적용 전 기준이다. 지금 이름은 위 대응표를 따른다.

- 시안 원본은 별도 시안 프로젝트에서 관리한다. 이 저장소에는 기준 PNG와 디자인 문서만 반영한다.
- `실시간 견적 시안` 배지를 제거했다. 가스 가격 배지는 견적 정보 아래·주 버튼 위의 네트워크 수수료 행으로 대체했다. 환율 행과 견적 정보 다섯 행은 유지한다. 수수료 티어는 읽기 전용이다.
- 슬리피지는 0.1% · 0.5% · 1.0% 프리셋만 사용하며 기본은 0.5%다.
- 가격 영향: 3% 이하 `--accent`, 3% 초과~15% 이하 `--warning`, 15% 초과 `--error`. 플레이그라운드에서 4.21%와 18.40%를 확인할 수 있다.
- `--warning: #e8c38b`는 앰버 계열이다. WCAG sRGB 상대 휘도는 0.5805로 `--error`(0.5363)와 비슷하다. `--surface: #191d1b` 위 대비는 **10.23:1**로 일반 텍스트 AA·AAA 기준을 충족한다 (`--error`는 9.51:1).
- 견적 계산 중에는 받는 금액과 예상 수령량·최소 수령량·가격 영향·수수료 티어를 `--raised` pulse 스켈레톤으로 표시한다. 동작 줄이기 환경에서는 애니메이션을 멈춘다.
- 직접 풀 없음(ETH↔WETH 포함), 입력 전, RPC 견적 실패에서는 견적 정보를 숨기고 받는 금액을 비운다. 입력 전 placeholder는 `0`이다. RPC 실패 버튼은 `견적을 가져올 수 없음`, 비활성이다.
- 지갑 미연결 예시에서도 견적을 표시하며 주 버튼은 `지갑 연결`이다. 모든 값은 가상이며 외부 API나 지갑 연결을 호출하지 않는다.
