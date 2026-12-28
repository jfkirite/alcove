# Alcove

Your own AI app for Linux. Chat, code, images, video and agents, all running on your computer, in one window.

![The start page: one prompt box for chat, code, images, video and agents](docs/start.png)

No account and no subscription. Your chats stay on your computer unless you connect something that sends them elsewhere.

## Install

Get the file for your system from the [latest release](https://github.com/jfkirite/alcove/releases/latest).

| System | File | Install |
|---|---|---|
| Debian, Ubuntu, Mint, Pop!_OS | `.deb` | `sudo apt install ./Alcove-*-x86_64.deb` |
| Fedora | `.rpm` | `sudo dnf install ./Alcove-*-x86_64.rpm` |
| openSUSE | `.rpm` | `sudo zypper install --allow-unsigned-rpm ./Alcove-*-x86_64.rpm` |
| Arch, CachyOS, Manjaro, EndeavourOS | `.pkg.tar.xz` | `sudo pacman -U Alcove-*-x86_64.pkg.tar.xz` |
| Most others | `.AppImage` | `chmod +x Alcove-*.AppImage`, then open it |
| Anything else | `.tar.gz` | Unpack it and run `alcove` |

To check a download, put `SHA256SUMS` beside it and run `sha256sum -c --ignore-missing SHA256SUMS`.

**You need** 64-bit Linux with glibc 2.38 or newer (Ubuntu 24.04, Debian 13, Fedora 39 and later), an Intel or AMD processor with AVX2, and 8 GB of memory. A graphics card is optional but makes a large difference. NVIDIA cards use CUDA. AMD and Intel cards use Vulkan. Alpine and ARM computers are not supported.

On first start, Setup looks at your computer and installs the matching engine and the model you pick. Models are between 1 and 28 GB.

## What it does

- **Chat, Code, Image, Video, Agent.** One prompt box. Each kind of work has its colour, and the arch in the corner fills as your graphics memory fills.
- **Projects.** Open a folder, and that project's chats, files and commands stay inside it.
- **Flows.** Several agents in a row, each building on the last.
- **Video from a picture.** A request in words becomes a picture first, which is then animated. You can also start from your own.
- **Download.** Save any picture or video you made to your Downloads folder with one press.
- **Vision.** Attach a picture, or let an agent look at its browser.
- **PC navigation.** An agent can see and use your screen, if you turn it on. Works through the desktop's own remote-control permission on KDE Plasma and GNOME.
- **Connections.** Use MCP tools from other programs, and let programs such as Claude Code use your local models.
- **Other agents.** Hermes Agent runs in the sandbox on your local model. Claude Code can take over a chat too, which sends that chat to Anthropic.
- **Details.** See every step, its input and result, the model's reasoning, timing and speed.
- **The right model for the work.** Chat uses your lightest model and thinks briefly, so it answers fast. Code, agents, images and video use the strongest one your computer can run. You can always choose yourself.
- **By the clock.** Close the window and the app keeps working behind an icon in the taskbar. Right-click it to quit, which unloads the model and frees its graphics memory and RAM. It can also start when you log in.
- **Easy on your graphics card.** An unused model is unloaded after 5 minutes. A setting leaves about half of the card free for games, at the cost of slower replies.

![A coding chat, with the finished page open beside it](docs/project.png)

As a guide, with a 6 GB NVIDIA card: Qwen3.5 4B writes about 47 tokens a second, Swift Qwen4 35B about 20, a 768x768 picture takes about 20 to 30 seconds, and a two-second 832x480 video about a minute and a half. Videos are silent.

## Uncensored models and safety

Setup suggests uncensored models. They rarely refuse, and they are easier to trick with text hidden in web pages. So the limits are enforced by the app and not left to the model:

- Agents can use the public internet, but not your computer's own services or your home network.
- Commands run in a [Bubblewrap](https://github.com/containers/bubblewrap) sandbox that holds only the workspace or the open project. If the sandbox can't start, agents get no commands at all.
- Risky steps wait for you and show what they will really do.
- Agents never type passwords. When something needs a sign-in, they stop and you do it.

PC navigation is the exception: it reaches anything open on your screen, including accounts you are signed in to. It is off by default. This is an early version and has not been audited, so don't point it at anything you can't afford to lose. You are responsible for what you make with it.

To report a security problem privately, use the Security tab of this repository.

## Where things are kept

Everything is in `~/.local/share/alcove`, plus `~/.config/autostart/alcove.desktop` if you let it start when you log in. Delete those to remove every trace, including downloaded models.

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

[MIT license](LICENSE)
