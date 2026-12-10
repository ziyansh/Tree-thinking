# Feature Reference

This document supplements the [README](../readme_en.md) with the complete list of current features and behaviors. For deployment, see [../server/deploy_en.md](../server/deploy_en.md); for development conventions, see [development.md](development.md).

## Canvas

- **Infinite canvas, growing left to right**: every follow-up creates a new card on the right; the canvas pans and zooms without bounds.
- **Panning**: Space + left drag, middle-button drag, or press-and-drag on empty space (drift delay and distance configurable). While Space is held, dragging anywhere — card text, titles, attachments, or an unfocused input — pans the canvas.
- **Zooming**: the wheel scrolls content inside scrollable card regions (answer body, Thinking block, attachment body) and zooms the canvas elsewhere; holding Space always zooms.
- **Trackpad (experimental)**: switch Pointer device to “Trackpad” in Settings to pan with two-finger swipes and zoom with pinches; holding Space also pans with two fingers.
- **Card sizes**: chat cards share one global size, adjustable from all four edges and corners (minimum 280×240); attachment cards keep their own size. Cards grow automatically when the font size increases.
- **Drag and pin**: any blank area of a card can be dragged; pinned cards cannot be dragged directly (the root card is pinned by default), and dragging moves the whole subtree.
- **Multi-select and snapping**: Ctrl-click to multi-select and batch delete; hold Ctrl (Cmd on macOS) and drag with the left button on empty canvas to draw a selection box that live-selects every chat / attachment card intersecting it while keeping the existing selection; Ctrl-clicking an attachment card (including an image) only toggles selection and never opens the preview. With multiple cards selected, dragging the body of any selected card moves the whole group, and dragging takes priority over text selection. Hold Shift to snap to a 20px grid and nearby cards.
- **Undo and save**: each canvas keeps its own multi-step undo stack (Ctrl+Z, depth configurable, including card-size changes); Ctrl+S saves manually and autosave runs on the configured interval; saving never clears undo history.
- **Auto layout**: a layered DAG layout — serial chains extend to the right and parallel cards stack vertically in the same layer; attachment cards participate, and ghost follow-up areas plus collapsed heights take part in collision resolution. A branch with “Move branch above” checked is placed higher within its layer.
- **Context menu**: right-click any card to open a frosted menu. Collapse/expand the card (at most two title lines) and, on chat cards, check “Move branch above”; the checked item is highlighted with the accent color. Right-clicking empty canvas offers the “New” submenu (Chat card / Note card / Attachment card) plus “Auto layout”; attachment cards also offer “Re-upload” and “Card enters context”.
- **Dynamic layering**: clicking, dragging, or focusing a card counts as a state update and raises it above attachment cards; streaming cards are raised too. When nothing is focused, attachments sit above suggestion ghosts and idle chat cards stay at the bottom. Edges always render beneath cards.
- **Canvas style**: solid or dotted background; pan inertia can be enabled with an adjustable coefficient.

## Search

- **In-canvas search**: `Ctrl/Cmd + F` opens a frosted search panel at the top of the canvas and searches only the current canvas's card titles and bodies (including notes). Results show snippets around each hit with highlighted keywords. A single click aims the camera at the matched keyword inside the card (keeping the current zoom), and the hit is highlighted and smoothly flashes for about 3.5 seconds, then keeps the highlight background to show its position; body hits also scroll the card internally to the match. Clicking the same result again quickly (within the configured double-click interval) restores the zoom to 100%, while an already larger zoom is kept. The panel can be resized from its bottom-right corner, and the size is stored in the browser and restored next time.
- **Global search**: the search box at the top of the sidebar searches canvas names, card titles, and bodies across all canvases. The result popover spans the sidebar width and labels the owning canvas and field type; clicking a hit switches to that canvas, moves the camera, fits a suitable zoom to the viewport, and highlights and flashes the matched content; once the flashing ends the text returns to normal, so no highlight is kept on the card.
- **Matching scope**: case-insensitive substring matching; in server mode only the signed-in account's canvases are returned, and in-canvas search additionally narrows to the open canvas. A single request returns at most 60 items and marks the list as truncated when more exist.

## Chat cards

- **One question, one answer**: each card stores a question and an answer. Answers render as Markdown with tables, code blocks, and math, and scroll inside the card when long.
- **Suggestions**: after an answer completes, candidate follow-ups (3 by default, 2–6 configurable) plus one “custom direction” input appear on the right. Only one can be picked per round; “another direction” generates a new round.
- **Branch input**: a full-width input bar below a card wraps and grows with long text; press Enter to submit.
- **Context inheritance**: a request contains every recursive ancestor of the current card in a stable topological order, never the ancestors' sibling branches. Attachment cards are traversed by default; one with “Card enters context” checked is inserted as its own message. After a connection update, an attachment card between chat cards is checked automatically. A canvas may contain multiple start cards.
- **Thinking block**: with thinking mode enabled, the “Thinking” section is collapsed by default and expands on click; reasoning is never sent to later turns.
- **Answer actions**: stop, continue from the breakpoint, regenerate, and copy question plus answer; an empty answer shows a centered “resubmit” action.
- **Titles**: double-click a title to edit it (Enter or blur commits, Esc cancels). With DeepSeek, the root card's first answer generates a canvas title, and a manual rename is never overwritten.
- **Modified time**: chat and attachment cards show the last modified time at the bottom-right, in 12/24-hour format.

## Card connections, attachments, and collapsing

- **Bidirectional dots**: every card has two solid dots at the top-left and top-right, scaled with the card font size. Either end can be dragged onto another card, with magnetic snapping when the pointer is inside the target card or near its dot.
- **One connection per pair**: a pair of cards is treated as one connection regardless of drag direction; dragging it again disconnects it. To change the context direction, disconnect first and start from the other card.
- **Releasing a connection**: releasing a dragged connection on empty canvas follows Settings → Canvas → Connections → “Connection release action”: no action (default), Shift opens the new-card options, or always open the new-card options. Releasing on a card still connects / disconnects as before.
- **Direction arrow**: context-bearing links show a small midpoint arrow (source → target); the arrow and connection dots use the secondary accent by default and switch to the primary accent on hover, while the arrow scales with the card font size. Attachment-to-attachment links show none.
- **New cards**: right-click empty canvas → “New” submenu (Chat card / Note card / Attachment card); double-clicking empty canvas opens the same menu. A note card is a text attachment card; an attachment card starts blank and becomes an image / video / audio / file card after choosing a file inside it.
- **Multiple start cards**: the canvas no longer requires a single root, and root cards can be deleted.
- **Create attachments**: pasting files on the canvas reads plain-text files (.txt / .md, etc.) directly into a text attachment card, with `.md` enabling Markdown rendering automatically; images / video / audio / other files create the matching card (pasting inside an input still uploads attachments and never creates a card). Choosing or re-uploading a plain-text file inside an attachment card follows the same rule.
- **Attachment kinds**: `noteKind` is blank / text / image / video / audio / file. Text cards edit title and body; images, video, and audio preview and play inline. An image opens a large overlay on single click (Esc or backdrop click closes) and picks a replacement image on double click; every non-text attachment card also offers file replacement by double-clicking its content area (buttons and links keep their own behavior). File cards show the name, size, and download / open actions.
- **Attachment card menu**: non-text attachment cards offer “Re-upload” to replace the current file (the card kind follows the new file); text cards offer a “Use MarkDown format” toggle that renders the read-only body as Markdown with LaTeX math, while double-click still edits the raw text. The toggle is saved and exported with the canvas.
- **Attachment size**: drag any edge or corner to resize, independently of chat cards; attachment cards use type defaults (blank / text 320×220, image / video 320×260, audio 320×140, file 320×160).
- **Attachments and context**: attachment cards do not enter the model context by default. An attachment card chained with chat cards offers a “Card enters context” toggle in its right-click menu; after a connection update identifies an attachment card chained between chat cards (chat cards are reachable both upstream and downstream), the toggle is checked automatically. When checked, its body or file enters downstream answers as a separate message. A chained attachment that does not enter the context shows “Card content does not enter the context” at the card's top-right in the secondary accent, while cards that enter the context show no hint. PDF page-count and model-capability warnings match prompt attachments.
- **Collapsing**: every card collapses / expands through the right-click menu to at most two title lines; auto-layout uses the collapsed height.
- **Link appearance**: every card connection uses the Settings → Connections color, width, and style (curve / orthogonal, orthogonal by default). Hovering highlights the link and Delete removes it.
- **Deletion rule**: deleting a card removes it and its connections; descendants that still have another parent are kept, and only descendants left without any parent are cascaded (attachment cards are never auto-cascaded).

## Input and attachments

- **Four input places**: the root question card, the custom-direction input, the branch input bar, and the card's “my question” drawer behave the same.
- **Uploads**: click the paperclip or drag files in; images, text, PDF, video, audio, and other files are supported. Each file limit is configured by the backend `MAX_UPLOAD_MB` (default 20MB, binary units), and each node holds at most 10 attachments. The desktop app links to the original file path instead of copying the file.
- **Attachment chips**: cards show a file icon and name at the top-left; more than three collapse into “附件 N”. Clicking an item opens the original file, with PDFs and images previewed in the browser.
- **Paste**: files pasted from the file manager become attachments; plain text longer than 2000 characters becomes a `.txt` attachment.
- **PDF warnings**: when any PDF exceeds 30 pages or the total exceeds 30, the submit button's left side warns about possible cost; beyond 100 pages it warns about the context limit.
- **Document parsing**: DeepSeek uploads PDF / Office files to its Files API; Volcengine Ark uploads images / video / audio / PDF to the Ark Files API; OpenAI-compatible providers keep images and text.
- **Deferred parsing**: Settings → Model service → General → “Auto upload and parse files on paste” is off by default. When off, pasted / selected files are stored locally only, and the current card plus its ancestor cards are parsed on submit. When on, parse-on-paste is kept with a warning that auto-upload may incur cost. Pasting on the canvas to create attachment cards is a separate path: regular attachment cards are not parsed externally; only an attachment card with “Card enters context” checked that sits on an answer's ancestor chain is parsed on submit under the same rules as prompt attachments.
- **Link detection**: typing or pasting a URL moves it out of the text into a numbered chip below the input, leaving only the body text. Clicking a chip opens it in a new tab, double-clicking edits it inline (Enter saves, Esc cancels), and × removes it. On submit, links are appended to the end of the question in chip order, up to 10.

## Models and web search

- **Providers**: DeepSeek (default), Volcengine Ark, and OpenAI-compatible; each keeps its own key, base URL, and model.
- **DeepSeek**: supports `deepseek-flash` / `deepseek-v4-pro`; thinking mode is switchable, and forced-search material count is configurable from 1 to 50 (default 50).
- **Volcengine Ark**: takes an API key, base URL, and model name; supports streaming answers, deep thinking, and smart web search. Model candidates come from the Ark Models API and only include text-output LLMs.
- **OpenAI-compatible**: works with any service implementing the OpenAI protocol, with organization / project, temperature, max output tokens, reasoning effort, and request timeout.
- **Web search**: one switch at the canvas top-left and one in the input area; when enabled the app searches before answering, and cards show “参考 N 篇资料” that opens a source drawer from the card bottom.
- **Citation badges**: DeepSeek renders `[n]` in answers as clickable source badges; Volcengine Ark only lists sources and never inserts badges.
- **Session titles**: only DeepSeek generates a canvas title from the root card's first answer.

## Settings

- **Three tabs**: Model service / Canvas / Appearance; changes apply immediately without a restart.
- **Interaction**: section headings with a description on the left and the control on the right; bounded values use a slider plus a number input and are corrected on blur.
- **Restore defaults**: the bottom-left button resets every setting while keeping saved API keys; in server mode it affects only the current account.
- **Main settings**:
  - Model service: provider, API key, base URL, model, thinking mode, suggestion count, search mode and limit, auto-upload-and-parse on paste;
  - Canvas: card spacing, pan inertia, canvas style, trackpad logic, double-click interval, pointer drift delay and distance, autosave interval, undo depth, and the Connections group (connection color, width, style — curve / orthogonal, orthogonal by default — and the connection-release action: no action / Shift opens new-card options / open new-card options);
  - Appearance: theme mode, font size, accent hue, time format.

## Accounts and data

- **Local mode**: the default `APP_MODE=local` is single-user with no login; settings live in the local database, and model keys come from the in-app settings or fall back to `backend/.env`.
- **Server mode**: with `APP_MODE=server`, registration and sign-in are required, and canvases, nodes, attachments, settings, and API keys are isolated per account. A new account starts with all defaults and no key, and never inherits model keys from `.env`.
- **Account rules**: usernames are 3–32 letters, digits, or underscores and must be unique; passwords are 4–12 characters; the registration form validates on blur.
- **Key protection**: model keys are encrypted at rest in the backend database; the API returns only masked values (e.g. `sk-••••7890`) and never writes them to browser storage.
- **Persistence**: canvases, nodes, positions, viewport, attachment cards, connections, and attachment kinds are stored in SQLite and restored after refresh.
- **Export and import**: a canvas can be exported as JSON and imported again (export format v2 includes nodes, viewport, generic edges, and `noteKind`; importing the v1 `parentId` + `links` format is still supported).
- **Data egress boundaries**: answering, web search, and document parsing send the current branch's Q&A and selected attachments to the active provider; other accounts' data and unselected providers' keys and configuration are never sent. See “Outbound network and data egress” in [../server/deploy_en.md](../server/deploy_en.md) for the full list.

## Shortcuts

| Key | Action |
| --- | --- |
| `Space` + left drag | Pan the canvas |
| Middle-button drag | Pan the canvas |
| Wheel | Scroll scrollable card regions, zoom the canvas elsewhere; holding Space zooms |
| `Esc` | Close overlays and drawers in last-opened-first-closed order |
| `Tab` (attachment body editing) | Insert four spaces |
| `Delete` | Delete selected cards (including start cards) |
| `Ctrl/Cmd + F` | Open / focus in-canvas search |
| `Ctrl/Cmd + Z` | Undo the last action on the current canvas |
| `Ctrl/Cmd + S` | Save the current canvas |
