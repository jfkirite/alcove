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

**No password is needed to start** with the one-file setup. It brings what small systems may lack for the engine and the sandbox: libgomp, OpenSSL 3 and Bubblewrap. Alcove uses its own copy only where the system has none. Two things can still ask for your password, and you can skip both and do them later under Setup:

- Ubuntu blocks the sandbox until you allow it once. Until then, agents can write files, but they can't run commands or test what they made. Hermes Agent and connections that run in the sandbox don't start.
- PC navigation can need a few system packages.

Setup picks the right engine by itself and greys out what this computer can't run. Models are between 1 and 37 GB.

## Speed

As a guide, with a 6 GB NVIDIA card: Qwen3.5 4B writes about 47 tokens a second, Swift Qwen4 35B about 20, a 768x768 picture takes about 20 to 30 seconds, one in 1920x1080 a bit over a minute, and five seconds of video about three minutes. Three seconds in Best quality take about 24 minutes.

## Everything it does

- **Chat, Code, Image, Video, Agent.** One prompt box. Each kind of work has its colour, and the arch in the corner fills as your graphics memory fills.
- **Projects.** Open a folder, and that project's chats, files and commands stay inside it, as long as Full access is off.
- **Chats.** Find a chat by any word in it, rename it, change a message, or ask again, also with another model. Every earlier version stays, and the arrows below it bring it back. Copy an answer with one press.
- **Flows.** Several agents in a row, each building on the last.
- **Pictures up to 1920 x 1080.** With Photo look, a few words are enough: your chat model describes the scene in detail first, which is what makes the picture look real.
- **Videos up to 30 seconds.** Words become a picture first, which is then animated. You can also start from your own. Longer videos are joined from clips that carry on each other's movement, and Best quality makes short ones in 1920 x 1080.
- **Room for the rest of your computer.** While a video is made, about half of your memory stays free.
- **Download.** Save any picture or video you made to your Downloads folder with one press.
- **Vision.** Attach a picture, or let an agent look at its browser.
- **Looking things up.** Chat, Code and Agent can search, read pages and look up the weather. What everybody knows, such as a recipe, is answered without the internet. Long pages are read in parts, and most text that a page hides from people is left out. When searching leads nowhere, the AI says so instead of trying on and on.
- **Pictures in Chat.** When making pictures is set up, you can also ask for one in Chat.
- **Browser.** Agents have their own browser, in a panel beside the chat. It opens when an agent opens a page, and closing it does not stop the work. You can use the page at any time, and a line above it says which website it belongs to and whether the AI is using it. Before a click, the button or link that the question is about is marked on the page. F6 moves the keyboard into the page and back, Ctrl+L goes to the address, and F5 loads the page again. Words in the address field are searched with DuckDuckGo. Each chat has a page of its own, but all chats share the sign-ins. If the server runs without the Alcove window (`./start --no-window`), agents use a separate window of Chrome or Chromium instead. The same goes for systems on which the app has to start without Chromium's sandbox, so that no web page ever opens in the window without it.
- **Opening apps.** "Open Steam" starts an installed program from the app menu or the desktop, after you allow it. The question shows the command that will run. The agent can't see or control the program.
- **Changes to the system.** In Code and Agent, the AI can ask to install a program or change a system setting. You see the exact command, allow each one, and your system asks for the password.
- **Full access.** A switch in Settings, off by default. It lets the built-in agent in Code and Agent use all your files and programs.
- **PC navigation.** An agent can see and use your screen, if you turn it on. Works through the desktop's own remote-control permission on KDE Plasma and GNOME.
- **Connections.** Use the tools of any MCP server, as a program or at an address, with browser sign-in (OAuth) or keys. Any service with an OpenAPI or Swagger description works too: its operations become tools. You choose which tools agents get. The other way round, programs such as Claude Code can use your local models.
- **Models from other services.** Add OpenAI, Anthropic, Gemini, Grok, DeepSeek, Mistral, OpenRouter, or any service or server that works like OpenAI, with your own key. Chats with those models are sent to that service. Nothing is sent unless you pick one.
- **Other agents.** Hermes Agent runs in the sandbox on your local model. Codex, Claude Code, Antigravity, Gemini CLI and any other program that speaks the [Agent Client Protocol](https://agentclientprotocol.com) can take over a chat too. They run with your own rights and send that chat to the company behind them, under your own account.
- **Sound and 3D models.** What connected services make is played or shown in the chat: MP3, WAV, OGG, FLAC, M4A and GLB. Models that use Draco, meshopt or KTX2 compression can only be downloaded.
- **Undo.** Take back what an agent changed in files, one step or a whole reply, and bring it back again.
- **Activity.** A list of everything the AI did on this computer, over all chats, with filters and a search.
- **Spending limit.** For models from other services, for each month and for each reply, in dollars or tokens.
- **Details.** See every step, its input and result, the model's reasoning, timing and speed.
- **The right model for the work.** Chat uses your lightest model and thinks briefly, so it answers fast. It starts loading at your first letter. Code, agents, images and video use the strongest one your computer can run. You can always choose yourself.
- **Deleting models.** Under Models, each model has a button that deletes it. Before that, you see how much room it frees and what stops working.
- **Themes.** Under Settings, Theme, you pick one of three looks: Tide, Lantern or Rooms, each in light and dark. It changes at once, also while a reply is being written. Effects can be full, calm or off. They follow the computer's own setting for less motion until you choose, and rest while a picture or video is being made or the window is hidden. In the source, each look is a folder in `web/src/looks`, and `index.ts` there says how to add another one.
- **By the clock.** Close the window and the app keeps working behind an icon in the taskbar. Right-click it to quit, which unloads the model and frees its graphics memory and RAM. It can also start when you log in.
- **Easy on your graphics card.** An unused model is unloaded after 5 minutes. A setting leaves about half of the card free for games, at the cost of slower replies.

## What goes out to the internet

Nothing, until you use something that needs it. Then only this goes out:

| When | What is sent | To |
|---|---|---|
| The AI searches | The search words, and which article it reads then | Wikipedia, in English and in the language of the question |
| It asks for the newest version of a program | The number of its article | Wikidata, which belongs to Wikipedia |
| It searches for something about programming | The search words | Stack Overflow, GitHub and Hacker News |
| It looks for the news of today | The date | Wikipedia |
| It looks up the weather | The name of the place, and where that is on the map | [Open-Meteo](https://open-meteo.com), which is free for private use |
| It reads a page or uses the browser | The address, and what is typed there | That website |
| You type words instead of an address into the browser | Those words | DuckDuckGo |
| It runs a command that uses the internet | What the command sends | The address in the command |
| You search for a model on the Models page | The words you type | Hugging Face |
| You install a part or a model | Which file you want | Its publisher, such as Hugging Face or GitHub |
| You use a model, an agent or a connection from another service | The chat, with the files and results in it | That service |

Each of them also sees your internet address, as every website does. If you enter a SearXNG address in Settings, your own search service gets the search words, and the sites in the first four rows get nothing. The switch **Web** in the prompt box turns off searching, reading pages, the weather and the browser. Commands in Code and Agent can still use the internet.

## How the safety works

Setup suggests uncensored models. They rarely refuse, and they are easier to trick with text hidden in web pages. So the limits are enforced by the app and not left to the model:

- Agents can use the public internet, but not your computer's own services or your home network.
- The Browser panel is a sandboxed part of the window with its own cookies and storage, apart from the interface and from your normal browser. All its traffic, including names, WebSocket and WebRTC, goes through the same guard, and nothing opens when the guard is gone. Pages get no camera, microphone, location, notifications, screen or devices, can't save files, start programs or lock the app with messages, and sites with a wrong certificate don't open. The server controls it over a private channel, not over a debugging port.
- An agent only presses the exact control that you allowed, and only types into that one. If the page changed in the meantime, or something lies over the control, nothing is pressed.
- Commands run in a [Bubblewrap](https://github.com/containers/bubblewrap) sandbox that holds only the workspace or the open project. If the sandbox can't start, agents get no commands at all. Alcove prefers the Bubblewrap of your system, because your system keeps that one up to date.
- Risky steps wait for you and show what they will really do.
- Agents never type passwords, and are never shown what is in a password field, or in a card field that the website marks as one. No picture is taken of a page where one can be read, also when it is in a frame of another website. When something needs a sign-in, they stop and you do it. Sign-ins made in the Browser panel stay until you press Clear browsing data in Settings, and agents in later chats can use those websites.

**Changes to the system** go through the system's own password window (`pkexec`). Every command waits for Allow, even with "Never ask". Full access has one exception, described below. As far as Alcove can tell, commands that start a script or program from a folder you can write to are refused, because it could be swapped after you said yes. So are commands where Alcove can't tell which file they would start. It can't notice every such case, so read the command before you allow it.

When you stop a change, when it takes longer than 30 minutes, or when you quit Alcove in the middle of it, programs that install or remove packages finish their work first, for up to 30 more minutes. Everything else is asked to end at once, and is ended by force after 2 minutes. Alcove itself doesn't wait for that. What was cut off may be half done, so look at it before you go on.

In Settings you choose:

- **Every time:** each command asks for the password.
- **Once:** one administrator process stays open, so the next commands don't ask. It ends when you quit Alcove, when Alcove crashes, after 15 minutes without a change, or when you press "Forget it now". Only Alcove can send it commands. But a harmful program that already runs under your account could take over Alcove itself, so "every time" is safer. A program that the AI started with your rights could also press Allow by itself. So once the AI has used Full access, your screen, one of your programs, another agent with your rights or a service on this computer, or once a connection runs without the sandbox, every command asks for the password anyway. This lasts until you restart the computer, because Alcove can't be sure that everything has ended.

Two switches are exceptions to the limits above. Both are off by default.

**Full access** lets the built-in agent in Code and Agent work with your own rights:

- Commands run outside the sandbox. They reach all your files and programs, your home network and the services on your computer. `sudo` does not work in them. But if your account may change the system without a password in some other way, a command can do that too, without asking you.
- When a command ends, when you stop it, and when Alcove quits or crashes, Alcove also ends what the command started. It can't do that for something the command handed over to the system to start, such as a service or a timer, or for a program that hides on purpose. Those can go on.
- A tricked AI could send your private files to someone on the internet.
- The file tools reach all your files. Outside the folder of the chat, looking at a file also waits for you, and the question shows the full real path.
- "How agents ask" still counts. With "Ask after reading outside content", these commands, all changes to files and every look outside the folder always ask. With "Never ask", nothing does, except changes to the system. Even those don't ask if your account may make them without a password, as described above.
- "Allow for this reply" is only offered for changes in the folder of the chat, and ends as soon as the agent reads something new.
- The file tools can't open Alcove's own folders, with your chats and keys, or change what is inside `.git`. Commands can do both, because they have the same rights as you.
- Helpers, Hermes Agent and connected services don't get it. Other agents, such as Codex, have your own rights in any case.
- With a model from another service, any file on your computer can be sent to that service.

**PC navigation** reaches anything open on your screen, including accounts you are signed in to. While an agent uses the screen, none of these settings can be changed.

### What Undo covers

Before a step that can change files, Alcove keeps a copy of what is there. On drives that can share data between files, such as Btrfs and XFS, a copy takes no extra room. It doesn't use Git and never touches your repositories.

- **Changes to one file** by the built-in agent are covered wherever the file is.
- **Commands** are covered in the folder of the chat only, with or without Full access. So are connected programs that run without the sandbox. What you change there yourself while a command runs is part of it.
- **Other agents,** such as Codex and Claude Code, are covered as a whole reply, and also in the folder of the chat only. What you change there yourself while they work is part of it.
- **Not covered:** changes to the system, what was sent to a service, what happened in other programs or on web pages, the history in `.git`, folders that programs make again (such as `node_modules`, and caches with a `CACHEDIR.TAG`), other drives inside the folder, files over 100 MB (2 GB where data can be shared), and what comes after the first 30,000 files. The list below a step says which of these it changed.

Undo gives a file its content, rights and date back. It asks before it replaces something that changed since, or that another chat worked on at the same time, and Redo brings that back too. A file without a copy that was only moved goes back to its place. Undo never deletes a file that may have been there before, such as one in a folder that Alcove could not read or that came from another place. It leaves it and says so.

Copies are kept for 30 days and take at most 4 GB, or a tenth of the free room if that is less. When it is used up, the oldest replies go first, but not for a folder that would not fit in anyway. Only on drives that share data may the last day take up to five times as much. You can delete them under Activity.

### What is in the Activity list

Alcove writes the list while steps run, and no agent has a tool that changes it. With Full access, commands have your rights, so they could change the file it is in. Keys, the content of files and what was typed are left out where Alcove recognises them. It knows keys by their name, form and length, and content by the command that writes it, so something unusual could be missed. Long commands are shortened. The list stays when you delete a chat, without the name of the chat. It keeps the last 20,000 steps.

### How spending is counted

Alcove adds up the tokens that each service reports, and the money where it reports that too, as OpenRouter and Grok do. For others you can enter the prices per million tokens. Without them only tokens are counted, and Alcove says so. Before every request it estimates the next step, and asks you when that would go over a limit. The estimate can be too low, so one answer can go a little over. Agents such as Codex use their own accounts and are not counted.

This is an early version and has not been audited, so don't point it at anything you can't afford to lose. You are responsible for what you make with it.

To report a security problem privately, use the Security tab of this repository.

## Where things are kept, and how to remove them

Everything is in `~/.local/share/alcove`. Setup may also have made these, depending on what you picked:

- a folder named `Alcove` on another drive, with the models and engines. Settings keep its place, so look it up before you delete the rest.
- `~/.local/share/applications/alcove.desktop` and `~/.local/share/icons/hicolor/512x512/apps/alcove.png`, the menu entry and its icon
- `alcove.desktop` on your desktop
- `~/.config/autostart/alcove.desktop`, if it starts when you log in

Delete those to remove every trace, including downloaded models.

Sign-ins and other data of the Browser panel are in `window/Partitions/browser` inside the first folder. A page that nobody has used for 10 minutes is closed to free its memory, and so are all unused pages when Alcove unloads its model. They open again at the same address when you or the agent come back.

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
| `npm test` | Runs all checks. They need Bubblewrap, Chrome or Chromium, OpenSSL, and an internet connection. One opens every screen and measures it for anything cut off, crooked or hard to read. Another runs the whole app window without a screen. |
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

Built on [llama.cpp](https://github.com/ggml-org/llama.cpp), [ComfyUI](https://github.com/Comfy-Org/ComfyUI), [Electron](https://www.electronjs.org), [Node.js](https://nodejs.org), [Playwright](https://playwright.dev), [uv](https://github.com/astral-sh/uv) and [Hermes Agent](https://github.com/NousResearch/hermes-agent). Setup downloads the engine, ComfyUI, Hermes Agent and the models from their own publishers, under their own licenses. The packages also hold unchanged copies of [Bubblewrap](https://github.com/containers/bubblewrap), as built by Alpine Linux, and of OpenSSL and libgomp, as built by Debian. `THIRD-PARTY-LICENSES.txt` in the package has their licenses and says where their source is. Alcove is not connected to any of them, or to Anthropic or Google.
