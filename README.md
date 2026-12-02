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

PC와 휴대폰을 같은 NetBird 네트워크에 연결하고 PC 왼쪽 위 **모바일 접속 QR**을 여세요. Pixel Office가 접속 주소와 인증서를 자동으로 준비합니다. Windows와 macOS 설치 프로그램은 현재 PC 사용자에게 인증서를 등록하며, NetBird가 꺼져 있으면 앱이 연결을 감지할 때 등록합니다. 처음 한 번은 **인증서 다운로드 QR 보기**를 눌러 휴대폰에서 공개 인증서를 받고, PC에 표시된 지문과 비교한 뒤 신뢰 설정을 마치세요. 이후 모바일 접속 QR로 홈 화면에 앱을 설치합니다.

앱에 8자리 연결 코드를 입력하고 두 화면의 6자리 확인 번호가 일치하면 PC에서 **승인**을 누르세요. 모바일 앱에서 사용량과 세션을 확인하고 Claude·Codex 세션에 후속 프롬프트를 보내거나 PC에서 허용한 폴더에서 새 세션을 시작할 수 있습니다. 오른쪽 위 **종 아이콘**을 누르면 작업 완료, 응답 대기, 오류로 멈춤 알림을 받습니다. [휴대폰 연결과 세션 알림 안내](https://yoojungyu.github.io/pixel-office/install.html#mobile)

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
