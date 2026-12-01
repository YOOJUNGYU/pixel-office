<h1 align="center">Pixel Office</h1>

<p align="center">
  <b>한국어</b> · <a href="README.en.md">English</a>
</p>

<p align="center">
  AI 코딩 에이전트가 픽셀 사무실의 캐릭터가 되어 일하는 모습을 보여 주는 앱입니다.<br>
  혼자 써도 되고, 팀이나 다른 사람들과 같이 봐도 됩니다.
</p>

<p align="center">
  <a href="https://yoojungyu.github.io/pixel-office/"><b>📖 사용 설명서 (GitHub Pages)</b></a> ·
  <a href="https://yoojungyu.github.io/pixel-office/architecture.html">기술 구조</a> ·
  <a href="https://github.com/YOOJUNGYU/pixel-office/releases/latest">⬇️ 설치 파일 받기</a> ·
  <a href="https://yoojungyu.github.io/pixel-office/install.html">설치 안내</a>
</p>

![공개 오피스에 10명이 접속한 모습](docs/images/office-ko.png)

사용법, 상태별 모습, 토큰 사용량, 오피스 종류, 보안과 개인정보, 동작 방식, 알려진 한계, 개발 방법은 모두 **[사용 설명서](https://yoojungyu.github.io/pixel-office/)** 에 있습니다. 사용한 기술과 전체 구조, 빌드와 배포 과정은 **[기술 구조](https://yoojungyu.github.io/pixel-office/architecture.html)** 페이지를 보세요.

사이트 원본은 [`site/`](site/)에 있고, `main`에 push하면 [Pages 워크플로](.github/workflows/pages.yml)가 다시 올립니다.

## 모바일 접속

PC와 휴대폰을 같은 NetBird 네트워크에 연결하면 휴대폰에서 **사용량 · 세션** 화면을 열 수 있습니다. 진행 중인 세션과 과거 대화를 조회하고, 입력이 가능한 세션에 후속 프롬프트를 보낼 수 있습니다.

1. NetBird에서 휴대폰이 PC의 모바일 HTTPS 포트에 접속할 수 있도록 피어 정책을 설정합니다. 아래 예시의 IP와 DNS 이름을 실제 PC의 피어 주소로 바꾸고, 휴대폰이 신뢰하는 해당 DNS 이름의 인증서와 키를 준비합니다.
2. PC에서 Pixel Office를 종료한 뒤 다음 환경으로 시작합니다. 저장소에서 처음 실행한다면 먼저 `npm ci`와 `npm run build`를 실행합니다. 설치판은 같은 환경 변수를 지정한 후 앱을 다시 시작할 수 있습니다.

   ```sh
   PIXEL_OFFICE_MOBILE_HOST=100.80.10.20 \
   PIXEL_OFFICE_MOBILE_PORT=47802 \
   PIXEL_OFFICE_MOBILE_ORIGIN=https://office.example.net:47802 \
   PIXEL_OFFICE_MOBILE_CERT=/path/to/fullchain.pem \
   PIXEL_OFFICE_MOBILE_KEY=/path/to/privkey.pem \
   node dist/cli.js
   ```

   이미 사설망 HTTPS 프록시를 운영한다면 `PIXEL_OFFICE_MOBILE_ORIGIN`만 지정하고 그 주소를 `127.0.0.1:47802`로 연결해도 됩니다. 프록시는 원래 Host 헤더와 WebSocket 업그레이드를 전달해야 합니다. 데스크톱 전용 포트는 47801입니다. [NetBird 전용 HTTPS 서비스 구성](https://docs.netbird.io/use-cases/security/private-no-inbound)

3. PC 왼쪽 위 **모바일 접속 QR**을 휴대폰 카메라로 스캔하고 홈 화면에 설치합니다. 앱에서 기기 이름과 QR 옆의 8자리 연결 코드를 입력합니다. 휴대폰에 뜬 6자리 확인 번호와 PC의 **승인 대기** 목록에 뜬 번호가 일치하면 5분 안에 PC에서 **승인**을 누릅니다. [NetBird 설치 및 모바일 설정 안내](https://yoojungyu.github.io/pixel-office/install.html#mobile) 코드는 5분 동안 한 번만 사용할 수 있습니다. 같은 메뉴의 **승인된 기기**에서 기기별 접근과 푸시 구독을 취소할 수 있습니다. 이전에 코드만 입력해 연결한 기기는 다시 승인을 받아야 합니다.
4. 모바일에서 **완료 알림 켜기**를 누르고 알림 권한을 허용합니다. PC에서 Pixel Office를 실행해 두면 모바일 앱을 닫아도 세션 완료 알림을 받습니다. 알림을 누르면 해당 대화가 열립니다. iPhone은 iOS 16.4 이상에서 홈 화면에 추가한 앱을 열어 권한을 허용해야 합니다. 알림 전달에는 PC와 휴대폰의 브라우저 푸시 서비스 연결이 필요합니다. [WebKit의 iPhone 웹 푸시 안내](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)

**세션별 입력 방법**

- **Codex**는 PC에 `codex queue --help`를 지원하는 CLI가 필요합니다. 현재 실행 중인 대화와 과거 대화 모두 해당 UUID의 대기열에 저장한 뒤 재개를 요청합니다. 재개에 실패하면 PC에서 해당 세션을 열 때 대기 중인 메시지를 처리합니다. 명령을 실행하는 계정의 PATH에서 Codex를 찾을 수 있어야 합니다.
- **Claude Code**는 프로젝트 디렉터리에서 `node /절대경로/dist/cli.js mobile-claude`로 시작하면 모바일 입력을 받을 수 있습니다. 기존 대화는 그 대화의 터미널을 종료하고 같은 디렉터리에서 `mobile-claude --resume 세션UUID`로 다시 열 수 있습니다. 이 실행기는 Claude의 개발 채널 옵션으로 Pixel Office MCP 채널 하나를 등록합니다. 채널을 허용하는 Claude Code 버전과 계정·조직 설정이 필요합니다. [Claude Code 채널 문서](https://code.claude.com/docs/en/channels-reference)
- 일반 Claude 세션, 종료된 Claude 대화, 서브에이전트는 읽기 전용으로 열립니다. Windows판에서 WSL Claude에 입력하려면 해당 배포판 안에서 채널 실행기로 Claude를 시작하고 `curl`을 설치합니다. WSL Codex 입력은 해당 배포판의 기본 사용자 계정에서 동작합니다.

## 크레딧

- 원작: [pixel-agents](https://github.com/pixel-agents-hq/pixel-agents) (MIT). 사무실 엔진, 레이아웃 편집기, 가구 그림, 옷장(캐릭터 렌더러와 옷 그림, 눈 깜빡임)을 가져왔습니다.
- 캐릭터: [JIK-A-4, Metro City](https://jik-a-4.itch.io/metrocity-free-topdown-character-pack)
- 토큰 사용량: [token-dashboard](https://github.com/nateherkai/token-dashboard) (MIT)의 아이디어와 집계 방식을 참고했습니다.
- 글꼴: [Pretendard](https://github.com/orioncactus/pretendard) (SIL OFL 1.1)

## 라이선스

[MIT](LICENSE). 원작 pixel-agents의 저작권 표기를 그대로 둡니다.
