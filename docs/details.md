# Alcove in detail

The [front page](../README.md) explains Alcove in simple words. This page is for people who want to know exactly how it works.

## Packages

The one-file setup works on almost every system. These packages show the same steps on first start. Get them from the [latest release](https://github.com/jfkirite/alcove/releases/latest).

| System | File | Or in a terminal |
|---|---|---|
| Debian, Ubuntu, Mint, Pop!_OS | `.deb` | `sudo apt install ./Alcove-*-x86_64.deb` |
| Fedora | `.rpm` | `sudo dnf install ./Alcove-*-x86_64.rpm` |
| openSUSE | `.rpm` | `sudo zypper install --allow-unsigned-rpm ./Alcove-*-x86_64.rpm` |
| Arch, CachyOS, Manjaro, EndeavourOS | `.pkg.tar.xz` | `sudo pacman -U Alcove-*-x86_64.pkg.tar.xz` |
| Anything else | `.tar.gz` | Unpack it and run `alcove` |

To check a download, put `SHA256SUMS` beside it and run `sha256sum -c --ignore-missing SHA256SUMS`.

## Requirements

**You need** 64-bit Linux with glibc 2.38 or newer (Ubuntu 24.04, Debian 13, Fedora 39 and later), an Intel or AMD processor with AVX2, and 8 GB of memory. A graphics card is optional but makes a large difference. Alpine and ARM computers are not supported.

| Your graphics | Chat, coding, agents | Pictures and videos |
|---|---|---|
| NVIDIA | Yes | Yes, with 4 GB on the card for pictures. Videos need 6 GB, and 24 GB of memory in the computer. |
| AMD | Yes, **not tested yet** | Radeon RX 6000 and newer, with the same sizes, **not tested yet** |
| Intel | Yes, **not tested yet** | Not yet |
| None | Yes, slowly, with a small model | No |

Setup picks the right engine by itself and greys out what this computer can't run. Models are between 1 and 37 GB.

## Speed

As a guide, with a 6 GB NVIDIA card: Qwen3.5 4B writes about 47 tokens a second, Swift Qwen4 35B about 20, a 768x768 picture takes about 20 to 30 seconds, one in 1920x1080 a bit over a minute, and five seconds of video about three minutes. Three seconds in Best quality take about 24 minutes.

## Everything it does

- **Chat, Code, Image, Video, Agent.** One prompt box. Each kind of work has its colour, and the arch in the corner fills as your graphics memory fills.
- **Projects.** Open a folder, and that project's chats, files and commands stay inside it.
- **Flows.** Several agents in a row, each building on the last.
- **Pictures up to 1920 x 1080.** With Photo look, a few words are enough: your chat model describes the scene in detail first, which is what makes the picture look real.
- **Videos up to 30 seconds.** Words become a picture first, which is then animated. You can also start from your own. Longer videos are joined from clips that carry on each other's movement, and Best quality makes short ones in 1920 x 1080.
- **Room for the rest of your computer.** While a video is made, about half of your memory stays free.
- **Download.** Save any picture or video you made to your Downloads folder with one press.
- **Vision.** Attach a picture, or let an agent look at its browser.
- **Opening apps.** "Open Steam" starts an installed program from the app menu or the desktop, after you allow it. The question shows the command that will run. The agent can't see or control the program.
- **PC navigation.** An agent can see and use your screen, if you turn it on. Works through the desktop's own remote-control permission on KDE Plasma and GNOME.
- **Connections.** Use the tools of any MCP server, as a program or at an address, with browser sign-in (OAuth) or keys. Any service with an OpenAPI or Swagger description works too: its operations become tools. You choose which tools agents get. The other way round, programs such as Claude Code can use your local models.
- **Models from other services.** Add OpenAI, Anthropic, Gemini, Grok, DeepSeek, Mistral, OpenRouter, or any service or server that works like OpenAI, with your own key. Chats with those models are sent to that service. Nothing is sent unless you pick one.
- **Other agents.** Hermes Agent runs in the sandbox on your local model. Codex, Claude Code, Antigravity, Gemini CLI and any other program that speaks the [Agent Client Protocol](https://agentclientprotocol.com) can take over a chat too. They run with your own rights and send that chat to the company behind them, under your own account.
- **Sound and 3D models.** What connected services make is played or shown in the chat: MP3, WAV, OGG, FLAC, M4A and GLB. Models that use Draco, meshopt or KTX2 compression can only be downloaded.
- **Details.** See every step, its input and result, the model's reasoning, timing and speed.
- **The right model for the work.** Chat uses your lightest model and thinks briefly, so it answers fast. It starts loading at your first letter. Code, agents, images and video use the strongest one your computer can run. You can always choose yourself.
- **By the clock.** Close the window and the app keeps working behind an icon in the taskbar. Right-click it to quit, which unloads the model and frees its graphics memory and RAM. It can also start when you log in.
- **Easy on your graphics card.** An unused model is unloaded after 5 minutes. A setting leaves about half of the card free for games, at the cost of slower replies.

## How the safety works

Setup suggests uncensored models. They rarely refuse, and they are easier to trick with text hidden in web pages. So the limits are enforced by the app and not left to the model:

- Agents can use the public internet, but not your computer's own services or your home network.
- Commands run in a [Bubblewrap](https://github.com/containers/bubblewrap) sandbox that holds only the workspace or the open project. If the sandbox can't start, agents get no commands at all.
- Risky steps wait for you and show what they will really do.
- Agents never type passwords. When something needs a sign-in, they stop and you do it.

PC navigation is the exception: it reaches anything open on your screen, including accounts you are signed in to. It is off by default. This is an early version and has not been audited, so don't point it at anything you can't afford to lose. You are responsible for what you make with it.

To report a security problem privately, use the Security tab of this repository.

## Where things are kept, and how to remove them

Everything is in `~/.local/share/alcove`. Setup may also have made these, depending on what you picked:

- a folder named `Alcove` on another drive, with the models and engines. Settings keep its place, so look it up before you delete the rest.
- `~/.local/share/applications/alcove.desktop` and `~/.local/share/icons/hicolor/512x512/apps/alcove.png`, the menu entry and its icon
- `alcove.desktop` on your desktop
- `~/.config/autostart/alcove.desktop`, if it starts when you log in

Delete those to remove every trace, including downloaded models.

## Build it yourself

You need Node 24.

```bash
npm ci --ignore-scripts
npm run build
./start
```

Run this way, Alcove keeps its chats, settings and models inside this folder. Git ignores them, so they are never uploaded.

| Command | What it does |
|---|---|
| `npm test` | Runs all checks. They need Bubblewrap, Chrome or Chromium, and an internet connection. One opens every screen and measures it for anything cut off, crooked or hard to read. |
| `npm run typecheck` | Checks the types. |
| `npm run format` | Formats the code. |
| `npm run package` | Makes the `.AppImage`, `.deb`, `.pkg.tar.xz` and `.tar.gz`. `packaging/alcove.spec` makes the `.rpm`. |

| Folder | What is in it |
|---|---|
| `server/` | The local service: agents, models, tools, the sandbox and setup |
| `web/` | The interface |
| `desktop-app/` | The window and the icon by the clock |
| `workflows/` | ComfyUI recipes for images and video |
| `packaging/` | What turns the code into downloads |
| `assets/` | The app icons |
| `docs/` | Pictures for this page |
| `test/` | The checks |

## Thanks

Built on [llama.cpp](https://github.com/ggml-org/llama.cpp), [ComfyUI](https://github.com/Comfy-Org/ComfyUI), [Electron](https://www.electronjs.org), [Node.js](https://nodejs.org), [Playwright](https://playwright.dev), [uv](https://github.com/astral-sh/uv) and [Hermes Agent](https://github.com/NousResearch/hermes-agent). Setup downloads the engine, ComfyUI, Hermes Agent and the models from their own publishers, under their own licenses. Alcove is not connected to any of them, or to Anthropic or Google.
