# 관리자 페이지 설정 (최초 1회)

공개 사이트는 기존 GitHub Pages 그대로 유지합니다. /admin 및 /admin/*만 Cloudflare Worker로 전달합니다. DB는 필요 없습니다. Worker와 Access 무료 플랜의 사용량·정책 한도 내에서 사용하세요. 기존 도메인 비용은 별도입니다.

## 1. GitHub App 인증 (PAT 불필요)

1. GitHub → Settings → Developer settings → GitHub Apps → New GitHub App. 직접 주소: https://github.com/settings/apps/new
2. GitHub App name: 전역에서 유일한 이름(예: seokwoo-portfolio-admin-52). Homepage URL: https://www.jangsw.com. Callback URL, Device Flow, Setup URL은 필요 없습니다. Webhook의 Active 체크를 해제합니다.
3. Repository permissions에서 Contents: Read and write만 허용합니다. Metadata read는 자동입니다. 다른 권한은 추가하지 마세요. Where can this GitHub App be installed? → Only on this account. Create GitHub App.
4. 생성된 App의 General 화면에서 App ID(숫자)를 확인하고 Private keys → Generate a private key를 클릭해 PEM 파일을 다운로드합니다. 이 키가 장기 자격 증명입니다. 공개 저장소, 프런트엔드, 채팅에 넣지 마세요.
5. 왼쪽 Install App → JangSW52 계정의 Install → Only select repositories → intro_web → Install. 설치 ID는 따로 입력할 필요 없습니다. Worker가 해당 저장소의 설치 정보를 자동으로 조회합니다.
6. 사용자가 GitHub에 별도 로그인할 필요는 없습니다. Cloudflare Access가 관리자 인증을 담당하고, Worker는 GitHub App JWT를 서버에서 서명한 뒤 intro_web의 Contents 권한만 가진 1시간짜리 installation token을 자동 생성·갱신합니다. 토큰은 Worker 메모리에만 캐시됩니다. GitHub App 키를 폐기/회전하거나 설치를 제거하면 재설정해야 합니다.

## 2. Cloudflare DNS 및 Access

1. Cloudflare에 jangsw.com zone을 연결하고 기존 www CNAME을 GitHub Pages 설정 그대로 유지하면서 Proxy status를 Proxied로 설정합니다. GitHub Pages의 Custom domain은 www.jangsw.com 그대로 둡니다. HTTPS가 정상적으로 응답하는지 확인하고 SSL/TLS는 Full (strict) 사용을 권장합니다. 인증서가 정상인지 먼저 확인하세요.
2. Zero Trust → Access → Applications → Add an application → Self-hosted.
3. www.jangsw.com의 경로 **/admin** 및 **/admin/**(하위 경로 포함)를 보호하도록 public hostname/path를 추가합니다. UI에서 하위 경로 정책이 별도로 필요하면 /admin/*도 지정합니다. 같은 앱의 audience를 사용해야 합니다. 공개 홈페이지 전체를 보호하지 마세요.
4. Allow 정책의 Include → Emails에 본인 이메일만 지정합니다. 인증 방식은 One-time PIN 또는 이미 설정한 IdP를 사용합니다. Bypass나 Everyone 정책을 만들지 마세요.
5. Access 앱의 Application Audience (AUD) Tag와 팀 도메인(예: https://your-team.cloudflareaccess.com)을 복사합니다. Worker는 Access 헤더의 JWT 서명, issuer, audience, 만료 및 관리자 이메일을 별도로 검증합니다.

## 3. 배포

저장소의 PR을 검토 후 병합하고 클론/갱신합니다. Node.js가 필요합니다. 루트에서 아래 명령을 실행합니다.

    npx wrangler login
    npx wrangler deploy
    npx wrangler secret put GITHUB_APP_ID
    Get-Content -Raw "C:\path\to\downloaded-private-key.pem" | npx wrangler secret put GITHUB_APP_PRIVATE_KEY
    npx wrangler secret put ACCESS_ISSUER
    npx wrangler secret put ACCESS_AUD
    npx wrangler secret put ADMIN_EMAIL

GITHUB_APP_ID에는 App ID 숫자를 입력합니다. 위 PowerShell 명령의 PEM 경로를 다운로드한 실제 파일 경로로 변경하세요. PEM 파일의 전체 내용을 파이프로 안전하게 전달합니다. 나머지 명령의 프롬프트에는 2단계 값을 입력하세요. 이전 PAT 버전이 이미 배포되어 있다면 새 App 방식이 정상 작동하는 것을 확인한 후 `npx wrangler secret delete GITHUB_TOKEN`으로 기존 secret을 삭제하고 GitHub에서 기존 PAT를 폐기하세요. wrangler.toml에는 실제 secret을 작성하지 않습니다. 초기 deploy 시에는 Access 설정이 비어 있어 Worker가 요청을 거부합니다. 설정 완료 후 www.jangsw.com/admin/에 접속하세요. 재배포 시 secret이 유지되는지 대시보드에서 확인하세요. workers.dev 및 preview URL은 비활성화하며 Worker에서도 호스트를 확인합니다.

## 4. 사용법

- 블로그: 추가 → 영문 파일명 → 제목, 날짜, 분류, 요약, Markdown 본문 → 미리보기 → 저장 및 게시. 기존 글 삭제도 가능.
- 수상·활동: 데이터 구조상 수상과 다른 경험이 같은 폴더에 있어 모두 표시됩니다. 새 문서는 기본 분류가 수상입니다. 한국어 저장 후 English 버튼에서 같은 파일명의 번역을 작성할 수 있습니다. 번역만 삭제할 수도 있고, 한국어 항목 삭제 시 해당 번역도 함께 삭제됩니다.
- CV: 한국어/영어 문서를 선택해 이름/연락처와 본문 섹션을 편집합니다. 사이트가 의존하는 두 파일 자체는 삭제하지 않고 내용의 항목을 추가·삭제합니다. 공개 화면의 Markdown CV 모드에 반영됩니다.
- 미리보기는 안전한 텍스트 중심 Markdown 미리보기이며 공개 화면과 완전히 동일하지 않습니다. 기존 이미지 경로를 사용할 수 있지만 이미지 업로드는 포함하지 않습니다.
- 저장할 때 GitHub Git Data API로 파일 및 목록을 같은 커밋으로 변경합니다. 기존 목록 순서는 유지하며 신규 항목은 맨 앞에 추가합니다. 다른 커밋이 생겼다면 충돌 오류가 표시되므로 본문을 복사하고 새로고침 후 다시 적용하세요.
- GitHub Pages 배포는 비동기이므로 저장 성공이 곧 실시간 배포 성공을 의미하지 않습니다. GitHub Actions/Pages에서 확인하세요. 관리자가 신뢰하는 Markdown만 게시하세요(기존 공개 사이트는 Markdown에서 HTML 렌더링을 허용합니다).

## 5. 검증

    node --test worker/*.test.mjs
    node --check admin/admin.js
    npm run check

실제 배포 후 시크릿이 설정되지 않은 상태에서 저장이 거부되는지, 시크릿 설정 후 본인만 접근 가능한지, 시크릿 없는 브라우저에서 /admin/api/list 접근이 거부되는지 확인하세요. 테스트 글을 게시/수정/삭제하고 각 커밋 및 Pages 반영을 확인하세요. PR에는 실계정 또는 토큰을 포함하지 않습니다.

공식 참고:
- https://developers.cloudflare.com/workers/static-assets/binding/
- https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/
- https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/
- https://docs.github.com/en/rest/git/trees
- https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app
- https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app
