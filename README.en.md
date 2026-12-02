<h1 align="center">Pixel Office</h1>

<p align="center">
  <a href="README.md">한국어</a> · <b>English</b>
</p>

<p align="center">
  Your AI coding agents as characters in a <b>pixel-art office</b>.<br>
  Alone, with your team, or with everyone.
</p>

<p align="center">
  <a href="https://yoojungyu.github.io/pixel-office/en.html"><b>📖 Guide (GitHub Pages)</b></a> ·
  <a href="https://yoojungyu.github.io/pixel-office/architecture.html">Architecture (Korean)</a> ·
  <a href="https://github.com/YOOJUNGYU/pixel-office/releases/latest">⬇️ Download</a> ·
  <a href="https://yoojungyu.github.io/pixel-office/install-en.html">Install guide</a>
</p>

![A public office with 10 people online](docs/images/office-en.png)

How to use it, what each look means, token usage, the kinds of office, security and privacy, how it works, known limits and development are all in the **[guide](https://yoojungyu.github.io/pixel-office/en.html)**. The stack, the overall structure and how it is built and shipped are on the **[architecture page](https://yoojungyu.github.io/pixel-office/architecture.html)** (Korean).

The site's source is in [`site/`](site/); a push to `main` republishes it through the [Pages workflow](.github/workflows/pages.yml).

## Credits

- Original project: [pixel-agents](https://github.com/pixel-agents-hq/pixel-agents) (MIT), where the office engine, layout editor, furniture and the wardrobe (character renderer, clothes, blinking) come from.
- Characters: [JIK-A-4, Metro City](https://jik-a-4.itch.io/metrocity-free-topdown-character-pack)
- Token usage: idea and counting rules from [token-dashboard](https://github.com/nateherkai/token-dashboard) (MIT).
- Font: [Pretendard](https://github.com/orioncactus/pretendard) (SIL OFL 1.1)

## License

[MIT](LICENSE). The original pixel-agents copyright notice is kept.

## Mobile access

Connect your PC and phone to the same NetBird network and open **Mobile access QR** on the desktop. Pixel Office prepares the address and certificate automatically. The Windows and macOS installers register the certificate for the current user, or the running app registers it once NetBird connects. For first-time setup, choose **Show certificate download QR**, scan it with your phone and compare the fingerprint with the one on the PC before trusting the certificate. Then use the mobile access QR to install the app on your home screen.

Enter the eight-digit pairing code in the app, match the six-digit number on both screens and click **Approve** on the desktop. You can view usage and sessions, send follow-ups to Claude and Codex sessions, start a new session in a folder you allowed on the PC and enable alerts when a session finishes, needs your response or stops on an error. [Mobile setup and session alerts](https://yoojungyu.github.io/pixel-office/install-en.html#mobile)
