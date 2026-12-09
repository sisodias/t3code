# Appearance and themes

Customize T3 Code's theme, light/dark appearance, math rendering, motion, and custom CSS. Appearance settings are saved per device or browser.

## Switch themes and appearance

- **Web and desktop**: Open **Settings → Appearance** to choose a theme and light, dark, or system mode. Select the light or dark preview on a theme card to pair different themes with each mode.
  - Open theme picker from anywhere: `Cmd+Option+A` (macOS) or `Ctrl+Alt+A` (Windows/Linux), or **Change theme** in the command palette.
  - Cycle System / Light / Dark: `Cmd+Option+Shift+A` (macOS) or `Ctrl+Alt+Shift+A` (Windows/Linux), or **Change appearance** in the command palette.
- **Mobile**: Open **Settings → Appearance**. Mobile uses its own themes and text/code/terminal preferences and does not follow environment themes.
  - On Android 12+, **Material You** pulls colors from your wallpaper (configurable separately for light and dark), and **Material You Layout** controls Material You shapes and spacing independently of the theme.

To replace the desktop interface with your own build or try live edits, see [Custom frontends on desktop](./custom-frontends.md).

## Composer context

Git-backed projects show branch and worktree controls below the composer before the first message. Turn on **Settings → Appearance → Composer context** (web and desktop) to keep those controls visible after the thread starts.

## Math

Turn on **Settings → Appearance → Render math** (per device) to render LaTeX in agent replies and Markdown previews on web, desktop, and mobile.

- Supports `$…$`, `$$…$$`, `\(…\)`, `\[…\]`, and fenced `math` blocks outside of code.
- Currency like `$5 and $10` stays plain text; use `\$` to escape other literal dollar signs.
- Copying a formula or exporting a table preserves the raw TeX. The composer and sent prompts do not typeset math.

## Motion

Sidebars, the right panel, and the terminal drawer open immediately by default. Adjust **Settings → Appearance → Panel animations** (0–400 ms) to enable transitions, unless OS reduced motion is enabled.

## Custom themes

On web and desktop, choose **Create theme** in **Settings → Appearance** to edit a palette, import a T3 Code or VS Code theme, or export your theme as JSON. An imported VS Code theme also colors code with its syntax colors.

### Custom CSS

Open **Custom CSS** in the theme editor for styling beyond palette colors. Custom CSS is saved with the theme and included in exports.

- Use `.dark` or `:root:not(.dark)` to target one appearance.
- Target `data-slot` and other `data-` attributes (such as `[data-chat-header]` or `[data-slot="button"]`) rather than class names, which change between releases.
- External resource loading (`@import`, `image-set()`, and non-`data:`/`#id` `url()`) is blocked for security. Use a [background](#background-image-or-video) for full-size images or video.
- **Recovery**: If custom CSS hides something you need, run `t3 theme set t3-chat` on the server or press `Cmd+Option+A` / `Ctrl+Alt+A` to switch themes.

### Ask an agent

An agent running on the same machine as the server in **Full access** mode can restyle T3 Code for you (for example, "give T3 Code a solarized theme"). It publishes an [environment theme](#environment-themes) and switches connected web and desktop clients to it. Ask the agent to switch back to a built-in theme to undo.

## Environment themes

Environment themes come from the server serving your web app or the desktop app's local environment (or local [background service](./background-service.md) when the built-in local environment is off). Hosted `app.t3.codes` and remote connections do not apply them.

Select a published theme in **Settings → Appearance** to track server updates, or **Duplicate** it for an independent editable copy.

Manage the server default from the CLI:

```bash
t3 theme set nightfall   # Set default and switch connected/reconnecting clients once
t3 theme clear           # Remove the default without changing current client themes
t3 theme show            # List the default and all published themes
```

### Publish a theme

Save an exported theme JSON into `~/.t3/userdata/themes/` on the server (or `themes/` under your custom state directory). The filename sets the theme ID (e.g. `nightfall.json` → `t3 theme set nightfall`). Avoid reserved IDs (`system`, `light`, `dark`, or built-in theme IDs).

You can also use a minimal palette format—T3 Code generates the remaining tokens:

```json
{
  "name": "Nightfall",
  "appearance": "dark",
  "canvas": "#1a1b26",
  "accent": "#7aa2f7",
  "colors": {
    "terminalSelection": "#292e42",
    "error": "#f7768e"
  }
}
```

Include an optional `css` string for [custom CSS](#custom-css). Write updates atomically (temp file + rename) so clients never read a partial file.

### Background image or video

A published theme can have a JPEG, PNG, or WebP image (up to 16 MB) or a WebM or MP4 video (up to 64 MB) as its background. Ask an agent to set one, or run this on the server:

```bash
t3 theme set nightfall --background ~/Videos/loop.webm
```

T3 Code checks what the file holds, not only its name, and refuses anything else. A new background replaces the theme's last one. You can also place the file next to the published theme file with the same base name (e.g. `nightfall.webm` or `nightfall.jpg` beside `nightfall.json`).

Reference an image in the theme's CSS:

```css
[data-workspace-area="conversation"] {
  background: var(--theme-background-image) center / cover no-repeat;
}
```

A video plays muted and looping behind the whole app. It pauses while the window is hidden or your system is set to reduce motion, and resumes when neither holds. It shows wherever the theme's CSS makes a surface transparent or translucent, and the CSS can restyle the video itself:

```css
[data-theme-background-video] {
  filter: brightness(0.6);
}
[data-slot="sidebar-inset"] {
  --background: transparent;
}
[data-slot="sidebar-inner"] {
  background: color-mix(in oklab, var(--sidebar) 70%, transparent);
}
```

Delete the background file to remove it.

### Live background page

A video is a recording: it is only as sharp and smooth as the file. A theme can instead name a page that draws itself live, such as an animated scene, with `backgroundPage` in its file:

```json
{
  "name": "Nightfall",
  "appearance": "dark",
  "canvas": "#1a1b26",
  "accent": "#7aa2f7",
  "backgroundPage": "https://scene.example/live?embed=1"
}
```

The page must be https (or http on `localhost` or `127.0.0.1` while you develop it), and from another origin than T3 Code. It loads in a frame behind the whole app, which the browser runs in its own process, so its scripts do not hold up typing or scrolling. Its drawing shares the GPU with the app, though: a page that keeps the GPU busy makes every frame T3 Code draws, and so every keystroke, reach the screen later. Measure it on the slowest computer it will run on, and use a background video where it is too heavy. The frame is sandboxed: the page can run scripts and reach its own site, but it cannot open windows, navigate the app, or take clicks, keys, or focus. Under reduced motion no page loads.

The page tells T3 Code it has drawn by posting a message to its parent:

```js
parent.postMessage({ type: "t3-background-page", state: "ready" }, "*");
```

Until then the root element's `data-theme-background-page` attribute is `loading` and the app's surfaces stay as they are, so a theme can keep a still background image as the fallback. A page that is not ready within 20 seconds is removed (`failed`) and tried again after 10 seconds, a minute, and then every five minutes, and at once when the computer comes back online. A window nobody can see may get no frames, so a page that waits to draw before it is ready can fail until the window is shown. Once the page is ready the attribute is `ready`, and the theme's CSS decides where it shows:

```css
html[data-theme-background-page="ready"] [data-slot="sidebar-inset"] {
  --background: transparent;
}
html[data-theme-background-page="ready"] [data-workspace-area="conversation"] {
  background: none;
}
```

While the window is hidden, T3 Code posts `{ type: "t3-background-page", state: "paused" }` to the page, and `state: "running"` when it is shown again. The browser also stops a hidden window's animation frames on its own.
