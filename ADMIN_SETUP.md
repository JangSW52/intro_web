# 포트폴리오 관리자 페이지 설정 및 배포

공개 웹사이트는 GitHub Pages에서 그대로 제공됩니다. Cloudflare Worker `seokwoo-portfolio-admin`은 `www.jangsw.com/admin` 및 `/admin/*`에만 연결합니다. 기존 Cloudflare DNS, 프록시, GitHub App, Wrangler 로그인 설정은 변경하지 않습니다. Cloudflare Zero Trust Access와 PAT는 사용하지 않습니다.

## 현재 인증 구조

- 로그인 비밀번호: Cloudflare Worker Secret `ADMIN_PASSWORD`에서만 읽고 Worker에서 SHA-256 digest를 상수 시간으로 비교합니다. 비밀번호를 브라우저 코드, URL, 쿠키, 저장소, 응답, GitHub 커밋에 보관하지 않습니다.
- 로그인 시 Worker가 단일 SQLite-backed Durable Object(`ADMIN_AUTH`)에 성공·실패를 원자적으로 기록합니다. IP 주소와 무관하게 **전체 관리자 계정에서 15분 동안 5회 틀리면 15분 잠금**됩니다. 분산 데이터센터 간에도 동일한 저장소를 사용합니다. 이 보호 방식은 공격자가 관리자 로그인을 일부러 잠글 수 있다는 한계가 있습니다.
- 성공 시 256-bit 난수 세션 토큰을 생성하고, 해시만 Durable Object에 저장합니다. 브라우저에는 `__Secure-admin_session`이라는 `HttpOnly; Secure; SameSite=Strict; Path=/admin; Max-Age=86400` 쿠키만 전달합니다. 서버 측 세션 만료는 24시간으로 독립 검증하며, 로그아웃 시 즉시 세션 기록을 삭제합니다.
- `SESSION_SECRET`과 `ADMIN_PASSWORD`의 HMAC 지문을 세션에 바인딩하여 둘 중 하나를 변경하면 기존 세션이 무효화됩니다. `SESSION_SECRET`은 최소 32바이트의 독립된 랜덤 값이어야 합니다.
- 관리자 읽기·쓰기 API는 전부 세션 검증 후 GitHub App으로 요청합니다. 로그인·로그아웃 엔드포인트만 세션 없이 사용할 수 있습니다. 쓰기 엔드포인트는 Origin, JSON Content-Type, 커스텀 헤더를 검증합니다. Cookie, API, HTML, CSS 및 JS에는 `no-store`를 적용하며 CSP·XSS 방어 및 호스트 제한을 유지합니다.
- 비밀번호 하나만 사용하는 방식에는 피싱·탈취 시 MFA가 없다는 한계가 있습니다. 충분히 길고 고유한 비밀번호를 사용하고, 공개/공용 컴퓨터에서는 로그아웃하세요. 가능하다면 별도 MFA 인증 시스템 도입을 고려하세요.

## 필요한 Secret

| 이름 | 필요 여부 | 설명 |
| --- | --- | --- |
| `GITHUB_APP_ID` | 기존 등록 완료 | GitHub App ID (`6441714`) |
| `GITHUB_APP_PRIVATE_KEY` | 기존 등록 완료 | GitHub App PEM 개인 키 |
| `ADMIN_PASSWORD` | 기존 등록 완료 | 관리자 비밀번호 |
| `SESSION_SECRET` | **추가로 한 번 등록** | 32바이트 이상 랜덤 세션 HMAC 비밀키 |

기존 3개의 Secret은 다시 입력하지 않습니다. **다음 PowerShell 명령은 한 번만 실행**합니다. 생성되는 난수 값을 콘솔에 출력하지 않습니다.

```powershell
cd ~/intro_web
node -e "process.stdout.write(require('node:crypto').randomBytes(48).toString('base64url'))" | npx wrangler secret put SESSION_SECRET
npx wrangler secret list
```

`ADMIN_PASSWORD`를 변경하려면 `npx wrangler secret put ADMIN_PASSWORD`를 실행하고 프롬프트에서 새 값을 입력합니다. 이후 모든 기존 세션이 자동으로 무효화됩니다. `SESSION_SECRET` 교체 시에도 세션이 무효화됩니다. 비밀번호와 개인 키, Secret 값을 `wrangler.toml`, `.dev.vars` 추적 파일 또는 GitHub에 커밋하지 마세요.

## 배포

먼저 `feature/worker-password-auth` PR이 검토·테스트 완료되어 `main`에 병합되었는지 확인합니다. 기존 클론 및 Wrangler 로그인을 그대로 사용합니다.

```powershell
cd ~/intro_web
git pull origin main
npx wrangler deploy
```

이 버전은 Worker Free에 지원되는 SQLite-backed Durable Objects를 `wrangler.toml` migration으로 최초 배포 시 생성합니다. DO를 수동으로 만들 필요는 없습니다. 배포된 Worker의 기존 Secret은 `wrangler deploy`에서 유지되며, 별도의 `secret delete` 명령을 실행하지 않는 한 제거하지 않습니다. DNS, Pages 도메인, 프록시를 변경할 필요도 없습니다. `workers.dev`와 preview URL은 비활성화되어 있습니다.

## 사용법

1. https://www.jangsw.com/admin/ 접속 → 비밀번호 입력. 틀린 암호는 401, 제한 시 429/`Retry-After`가 반환됩니다.
2. 로그인 후 블로그, About, 수상·활동, CV를 선택하여 기존 관리자 UI에서 편집합니다. Markdown 미리보기, 한국어/영어 번역, 삭제, GitHub 커밋, 갱신 충돌 감지 기능은 동일합니다.
3. 작업을 마치면 헤더의 **로그아웃** 버튼으로 세션을 종료합니다. 자동 만료는 24시간입니다. GitHub Pages 배포는 GitHub 커밋 후 별도 처리되므로 즉시 반영되지 않을 수 있습니다.

## 테스트

```powershell
node --test worker/*.test.mjs
node --check admin/admin.js
node --check admin/login.js
npm run check
```

- HTTP/HTTPS 및 호스트 검증, 쿠키 속성, 로그인 성공·실패, 누락된 Secret, 5회 시도 제한/15분 만료, 위조/만료 세션, 로그아웃, 비밀번호 교체, CSRF/Origin 및 모든 관리자 API 차단을 테스트합니다.
- 기존 GitHub App 테스트가 RSA JWT 서명, 설치 조회, 401 시 제한적 재발급, 만료 전 갱신, 실패 권한 거부를 확인합니다.
- 기존 관리자 테스트가 Unicode 파일명/경로 검증, Markdown frontmatter, 목록, 생성·수정·삭제, 번역 정리, CV 보호, 비강제 커밋, 충돌 거부를 확인합니다.
- 테스트용 Durable Object는 메모리 가짜 저장소를 사용하므로 Cloudflare 실제 배포·GitHub 실계정 통합은 별도로 확인해야 합니다.

## 실제 배포 후 검증

1. 비로그인 브라우저에서 `/admin/`이 로그인 폼을 제공하는지 확인합니다. `/admin/api/list` 및 `/admin/admin.js`는 401이어야 합니다.
2. 올바른 비밀번호로 로그인하고 200 응답과 `HttpOnly; Secure; SameSite=Strict; Path=/admin` 쿠키를 확인합니다. 쿠키에 비밀번호가 없어야 합니다.
3. 새 글을 만들어 저장·수정·삭제하고 GitHub 커밋 및 GitHub Pages 반영을 확인합니다. 수상/번역과 CV 한/영 편집을 확인합니다.
4. 로그아웃 뒤 동일한 기존 쿠키를 재사용해도 401인지 확인합니다. 로그인 오류 5회를 실서비스에서 반복할 경우 의도적으로 15분간 잠기므로 테스트 시간을 조정하세요.
5. 도메인의 `/` 등 일반 공개 페이지가 GitHub Pages에서 그대로 로딩되고, `/admin/` 이외의 경로가 Worker에 노출되지 않는지 확인합니다.
6. Cloudflare Workers 로그에서 `ADMIN_PASSWORD`, `SESSION_SECRET`, GitHub PEM 및 installation token이 기록되지 않는지 확인합니다.

## 문제 해결

- **503 관리자 인증 설정 오류**: `npx wrangler secret list`에서 4개 Secret과 `ADMIN_AUTH` Durable Object binding을 확인하고, 새 Secret 추가 후 Worker를 재배포합니다. 현재 Worker 설정이 migration을 지원하지 않으면 사용한 Wrangler 버전을 업데이트하세요.
- **401**: 세션 만료/로그아웃/비밀번호 변경이 있었는지 확인하고 다시 로그인합니다.
- **429**: 잘못된 로그인 5회 뒤 15분 계정 잠금입니다. 잠금 중에는 올바른 암호도 허용하지 않습니다. 계정 잠금을 피하려고 저장소를 초기화하지 마세요.
- **403**: 브라우저의 정확한 `https://www.jangsw.com` Origin에서 보내는지 확인합니다. 악성 요청을 허용하도록 Origin/CSP 검사를 끄지 마세요.
- **GitHub 502/409**: GitHub App 설치 및 Contents 권한, GitHub 상태를 확인합니다. 409는 동시 업데이트 충돌이므로 본문을 복사한 다음 최신 목록을 불러와 재적용합니다.
- **로그인은 되지만 페이지가 404**: Worker static assets와 `/admin` + `/admin/*` 라우트를 확인합니다. 공개 Pages DNS는 손대지 않습니다.

공식 문서: [Durable Objects Free](https://developers.cloudflare.com/durable-objects/platform/pricing/), [SQLite storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/), [Workers static asset authentication](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/), [Wrangler secret preservation](https://developers.cloudflare.com/workers/wrangler/commands/workers/), [GitHub App installation token](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app).

## About / Blog 업데이트

- 공개 블로그: `/#/blog` (검색·카테고리·상세 글).
- 관리자 About 탭에서 한국어/영어 프로필, 소개, 연락 문구 및 추가 Markdown 소개를 각각 저장할 수 있습니다.
- 기존 Worker를 사용하는 경우 최신 `main`을 받은 후 `npx wrangler deploy`로 관리자 UI와 API를 함께 재배포하세요. 기존 인증 Secret 및 Durable Object 설정은 변경하지 않아도 됩니다.
