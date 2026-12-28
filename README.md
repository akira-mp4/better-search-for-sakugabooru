# Better Search for Sakugabooru

A browser extension for Chrome, Firefox, Edge and Brave that replaces the search and post list on sakugabooru.com, and can upscale the clips you download.

![The post list with filters for sort, type, score, artist and rating, and a Narrow down list](docs/filters.webp)

## Install

### Chrome, Edge or Brave

1. Download [Better-Search-for-Sakugabooru.zip](https://github.com/akira-mp4/better-search-for-sakugabooru/releases/latest/download/Better-Search-for-Sakugabooru.zip) and unzip it somewhere you will keep it.
2. Open `chrome://extensions` (or `edge://extensions`, `brave://extensions`).
3. Turn on **Developer mode**.
4. Click **Load unpacked** and pick the folder.
5. Open https://www.sakugabooru.com/post

### Firefox

1. Download [Better-Search-for-Sakugabooru.zip](https://github.com/akira-mp4/better-search-for-sakugabooru/releases/latest/download/Better-Search-for-Sakugabooru.zip) and unzip it.
2. Open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on…** and pick `manifest.json` inside the folder.
   (Firefox removes temporary add-ons when you close the browser. For a permanent unsigned install, use Firefox Developer Edition, Nightly, or LibreWolf with `xpinstall.signatures.required` set to `false` in `about:config`, and install the zip as an add-on from `about:addons`.)
4. Open https://www.sakugabooru.com/post

To upscale downloads too, get the Sakuga Upscaler for your computer from the [downloads page](https://github.com/akira-mp4/better-search-for-sakugabooru/releases/latest):

- Windows 10 or 11, any graphics card with DirectX 12 or Vulkan: **Sakuga-Upscaler-Setup.exe**
- Mac with an Apple chip, macOS 12 or later: **Sakuga-Upscaler-Mac-arm64.pkg**
- Mac with an Intel chip, macOS 12 or later: **Sakuga-Upscaler-Mac-x86_64.pkg**

The downloads page has the steps. Then open **Downloads** on the site and press **Check again**. Without it, downloads save the original file.

After changing any file, press the reload arrow on the extension's card.

## Search

![Typing "nakamura yut" suggests the artist yutaka nakamura](docs/search.webp)

- Type names in any order, with spaces: `nakamura yutaka`. Small typos and other spellings are fine.
- Type several things at once: `fighting by yutaka nakamura not cgi`.
- Click a tag in the box to require it, leave it out, or make it an "or" tag.
- Use more than 6 tags. The site stops at 6, so the extension checks the rest itself.
- Press `/` to jump to the search box.
- The site's own search words, like `order:score` or `pool:12`, still work.

## Filters

Sort, date posted, type (video, GIF, still), score, known or confirmed artist, rating, episode or source, and uploader.
"Narrow down" lists the artists, series and techniques in the posts loaded so far. Click a name to add it, or − to leave it out.

## Viewing posts

![A clip open in the large view, with frame stepping, slow motion and its tags](docs/viewer.webp)

- Point at a post to play it. Click to open it large, with slow motion and frame stepping.
- Keys in the large view: `←` `→` for other posts, `,` `.` for one frame, `Esc` to close.
- **View options** has post details, cropping, tags to always hide, and a switch back to the old page.

## Downloads

![The download box: original, or 2, 3 or 4 times bigger](docs/download.webp)

![The same frame before and after 4x upscaling](docs/compare.webp)

![Upscaling progress on the post and in a corner box](docs/progress.webp)

- Point at a post and press the arrow in its top right corner, or press **Download** in the large view.
- A box asks what you want: the original, or 2×, 3× or 4× bigger (2× turns 480p into 960p). It remembers your last choice.
- To skip the box, tick **Don't show this box again**. You can bring it back under **Downloads**.
- While it works you see how far it is on the post, in a corner box on every Sakugabooru page, in the tab's name and on the toolbar button. A notification says when it's ready.
- Files go to a **Sakugabooru** folder in your downloads folder, named by artist, series and post number.
- The original is replaced by the upscaled file. Tick **Keep the original file too** to have both.
- GIFs and stills are saved as they are.
- Upscaling carries on if you close the browser.

The clips in these pictures are from sakugabooru.com and belong to their makers.

## Privacy

It only talks to sakugabooru.com. Settings and the tag list stay in your browser, and upscaling happens on your own PC.

## Tests

```
node --test tests/
cd helper; python -m unittest discover tests
```

## Building the files to share

`helper/packaging/build.ps1` makes the installer and the extension zip in `release/`.
It needs Python, PyInstaller, Inno Setup 6, the Visual Studio 2022 C++ build tools and the Anime Upscaler project.

The Mac installer can only be made on a Mac, in one of two ways:

- On a Mac: `brew install pkgconf nasm`, then `bash helper/packaging/build_mac.sh`.
- On GitHub's Macs: on the repository's Actions page pick **Mac app**, then **Run workflow**. It builds for Apple and Intel chips, and the files are under Artifacts on the run's page.

Both check the picture against the Windows one and upscale a test clip before making the installer.
GitHub also installs it and upscales a clip through Chrome.

## How upscaling works

`helper/engine` is the fast engine. `stream.h` is shared, `engine.cpp` runs on Windows (DirectX 12) and `engine_mac.mm` on Mac (Metal).
Frames go from ffmpeg to the engine and back to ffmpeg without touching the disk, and parts of the picture that didn't change are not redone.
If the engine can't run on a computer, the slower one in `helper/upscaler` takes over.
`convert_model.py` makes the model files and `check.py` checks the engine's picture.
