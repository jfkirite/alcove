# Alcove

**Your own AI helper that lives on your computer.** Chat with it, make pictures and videos, or let it build things for you. It is free, and you don't need an account.

![The Alcove window. Choose Chat, Code, Image, Video or Agent, type what you want, and press the arrow](docs/start.png)

### [⬇ Download Alcove for Linux](https://github.com/jfkirite/alcove/releases/latest/download/Alcove-Setup-x86_64.AppImage)

Chat works on most computers. Pictures and videos need a good graphics card. Alcove checks your computer and tells you what it can do before it downloads anything big.

This is an early version, so you may find mistakes in it.

## What can I do with it?

### 💬 Chat

Click **Chat** and ask anything. Get ideas, explanations, or help with writing. Alcove can also look things up on the internet, tell you the weather, and make a picture when you ask for one.

You can add a picture and ask what is in it, or say "Open Steam" to start a program. Alcove asks you before it opens anything.

![A chat with Alcove](docs/chat.png)

### 🎨 Image

Click **Image** and describe what you want to see. A few words are enough.

![Alcove after making a picture from one short sentence](docs/image.jpg)

Alcove made all of these, each from one short sentence:

| | |
|---|---|
| ![A sleepy orange cat on a stack of books by a rainy window](docs/made-cat.jpg) | ![A small red boat on a mountain lake at sunrise](docs/made-lake.jpg) |
| "A sleepy orange cat on a stack of books by a rainy window" | "A small empty red rowing boat on a calm mountain lake at sunrise" |
| ![A steaming bowl of ramen on a wooden table](docs/made-ramen.jpg) | ![An old fisherman mending a net on the beach](docs/made-fisherman.jpg) |
| "A steaming bowl of ramen on a wooden table in the evening" | "An old fisherman mending a net on the beach in the morning, palm trees behind him" |

### 🎬 Video

Click **Video** and describe a short scene. You can also add a picture, and Alcove makes it move. Videos have no sound.

![A cup of tea by a rainy window, made with Alcove](docs/video.webp)

### 🛠 Code

Click **Code** and say what you need, such as a small web page. You can try it right beside the chat. You don't have to write any code yourself.

![Alcove made a tip calculator. The finished page is open beside the chat](docs/code.png)

### 🤝 Agent

Click **Agent** for a bigger job with many steps, such as "Compare three note apps and save a summary". An agent is an AI that doesn't only answer, but also does things. Before it changes anything in a folder you opened, it asks you first.

![Alcove asks before it does something. You can allow it or say no](docs/ask.png)

### 🌐 Browser

Alcove has its own browser, right beside the chat. When the AI needs a website, the page opens there and you can watch. You can click and type in it at any time. If a website wants you to sign in, the AI waits and you do it yourself.

![The AI reads the page of a bakery, which is open beside the chat. The bakery is a made-up example](docs/browser.png)

### 🔌 Connect other apps

Alcove also works together with other apps. Open **Connections** or **Models** and add what you need:

- **Other AIs,** such as ChatGPT, Claude or Gemini. You need a key from that company. A key is like a password, and using it usually costs money.
- **Other apps,** such as Meshy for 3D models or ElevenLabs for voices. You can play sound and turn 3D models around right in the chat.
- **Other agents** on your computer, such as Codex or Claude Code.

![The Connections page, where you add other apps](docs/connections.png)

You don't need any of this. If you use it, your chat goes to that company, and Alcove tells you so. This part is new, and we have not tested it with real accounts yet. [Tell us how it goes](https://github.com/jfkirite/alcove/issues).

## How do I install it?

**1. Download it.** Click here: **[Download Alcove](https://github.com/jfkirite/alcove/releases/latest/download/Alcove-Setup-x86_64.AppImage)**. The file is called `Alcove-Setup-x86_64.AppImage` and is about 170 MB.

**2. Allow it to open.** Linux does not open downloaded programs until you say it's OK.
   - Open your **Downloads** folder and right-click the file.
   - Choose **Properties**.
   - Look for **Permissions**, and turn on **Allow executing file as program**. The words can be a little different on your computer, for example **Executable as Program**.
   - Close that window.

**3. Double-click the file.** Alcove opens and asks what you want to use it for.

![The setup asks what you want: chat, coding, images, video, or all of it](docs/setup.png)

**4. Wait for the download.** This part is big. You can keep using your computer.

| What you choose | Size of the download |
|---|---|
| Chat | About 4 GB |
| Chat and pictures | About 20 GB |
| Everything | Up to about 70 GB |

**5. Done!** Alcove is now in your app menu. You can delete the file you downloaded. To add more later, open Alcove and click **Setup**.

## Will it work on my computer?

**Not sure what you have? Just open Alcove.** It looks at your computer for you and shows what you can use.

You need **Linux** and at least **8 GB of RAM** (the working memory of your computer). Alcove does not work on Windows or Mac.

The rest depends on your graphics card, the part of your computer that draws games and videos:

| Your graphics card | Chat, code and agents | Pictures | Videos |
|---|---|---|---|
| **NVIDIA** | ✅ Yes | ✅ Yes, with 4 GB or more on the card | ✅ Yes, with 6 GB or more on the card and 24 GB of RAM |
| **AMD Radeon** | 🟡 Should work | 🟡 Should work on an RX 6000 or newer | 🟡 Should work on an RX 6000 or newer |
| **Anything else**, as in most simple laptops | 🟡 Should work, but slower | ❌ No | ❌ No |

✅ We tested it. 🟡 Nobody has tested it yet, so [please tell us how it went](https://github.com/jfkirite/alcove/issues).

## Questions people ask

**Is it really free?**
Yes. There is nothing to pay.

**Is it like ChatGPT?**
You use it in the same way. The difference is that it runs on your own computer, so it is smaller and makes more mistakes. Check important answers somewhere else.

**Is it private?**
Your chats, pictures and videos stay on your computer. Some things can go out, and only if you use them: your search words (to Wikipedia, and for questions about programming to a few other sites), the name of the place when you ask about the weather (to Open-Meteo), what is typed on websites, and your chat when you connect Alcove to another company's AI. If you also turn on **Full access**, that chat can contain any file on your computer, and a tricked AI could send your private files to someone on the internet.

**Can I use ChatGPT, Claude or Gemini in Alcove?**
Yes, if you have a key from that company. Open **Models** and look for **Models from other services**. A normal ChatGPT, Claude or Gemini plan does not include such a key. You make it on the company's website, and you usually pay for what you use. Under **Models** you can set a limit for each month. Alcove then stops and asks you before it goes over it.

**Can I change how it looks?**
Yes. Open **Settings** and find **Theme**. There are three looks: **Tide**, a quiet bay, **Lantern**, frosted glass with light behind it, and **Rooms**, a sunny house where each kind of work has its own door. You can also choose light or dark, and how much moves on the screen.

| Tide | Lantern | Rooms |
|---|---|---|
| ![Tide: a quiet bay with an arch by the water](docs/look-tide.jpg) | ![Lantern: frosted glass with soft light behind it](docs/look-lantern.jpg) | ![Rooms: a sunny house with five colored doors](docs/look-rooms.jpg) |

**Do I need the internet?**
Yes, to install it, and when it searches the web or looks up the weather. The rest works without it.

**Does it need my password?**
No, you can start without it. Some systems, such as Ubuntu, only let the AI run programs after you allow it once. Your system then asks for your password in its own window, and Alcove never sees it. You can skip this and do it later under **Setup**.

**How long does it take?**
Here are the times from a gaming PC with a small graphics card. Other computers can be faster or slower.

| | Time |
|---|---|
| A chat answer | Starts after a few seconds |
| A picture | About 1 minute |
| A 5 second video | About 3 minutes |
| A 10 second video | About 6 minutes |

Alcove shows how much time is left.

**Will it slow down my computer?**
While it makes a picture or a video, about half of your RAM stays free for other things. If you play games, open **Settings**, find **Graphics memory** and choose **Leave room for games**.

**Can I write in my own language?**
You can chat in many languages. The buttons are in English.

**Is it OK for children?**
No, it is for adults. The AI in Alcove is "uncensored". That means it almost never refuses a question, and some answers can be unpleasant or wrong. You are responsible for what you make with it.

**Can I take back what it did?**
Changes to files, yes. Click **Undo** below the answer, and the files are as they were before. If you changed a file yourself since then, Alcove asks you first. Some things can't be undone, such as changes to the system and what was sent to other apps.

**Can I see everything it did?**
Yes. Open **Activity** on the left. It lists the files it changed, the commands it ran, the apps it opened and the web pages it read.

**Can it break something on my computer?**
Alcove limits what the AI can do. It only works in the folders you open for it, it asks before it changes them, and it never types your passwords.

It can ask to install a program or change a setting of your system. You see the command first, and nothing happens until you press **Allow**. Then your system asks for your password in its own window. Alcove never sees it.

Two switches in **Settings** let the AI do much more. Both are off at first:
- **Full access:** it can read, change and delete all your files and use all your programs, not only the folder you opened. It could also send your private files to someone on the internet.
- **PC navigation:** it can use your mouse, your keyboard and everything on your screen.

A web page can trick the AI into doing harm with them. Make a copy of important files before you let any AI work on them.

**How do I close it?**
When you close the window, Alcove stays ready as a small icon near the clock. To close it completely, right-click that icon and choose **Quit Alcove**.

**How do I get a newer version?**
Download it from this page again and open it in the same way. If Alcove is still open, it asks you to close it first. Your chats and pictures stay.

**How do I get room back on my drive?**
Open **Models** and press the bin beside a model you don't need. Alcove first tells you how much room this frees and what stops working without it. You can download the model again later.

**How do I remove it?**
1. Right-click the icon near the clock and choose **Quit Alcove**.
2. Open your **Home** folder and press **Ctrl + H** to show hidden folders.
3. Open **.local**, then **share**, and delete the folder **alcove**. This also deletes your chats and pictures.
4. Delete the Alcove icon on your desktop.

If you chose another place for the big files, delete the **Alcove** folder there too. The [details page](docs/details.md#where-things-are-kept-and-how-to-remove-them) lists everything.

**Something doesn't work. What now?**
[Tell us here](https://github.com/jfkirite/alcove/issues). Say what you did and what happened. You need a free GitHub account for this. Everyone can read it, so don't show anything private in your photos.

## Want to know more?

The [details page](docs/details.md) is for people who know more about computers. It has other downloads, exact requirements, how the safety works, how to connect other programs, and how to build Alcove yourself.

## Who made it

Alcove was made by [jfkirite](https://github.com/jfkirite), who had the idea, tested it and asked for every improvement, together with **Claude Opus 5.6**, an AI by [Anthropic](https://www.anthropic.com), which wrote the code in [Claude Code](https://claude.com/claude-code) (Extra effort with ultracode).

It is a personal project and not an official Anthropic product. [Thanks to these projects](docs/details.md#thanks), which Alcove is built on. Anyone may use and change it under the [MIT license](LICENSE).
