import { makeDraggable } from "./dragList.js";
import { createSongDialog } from "./songDialog.js";
import * as state from "./state.js";

export function startApp(document, api) {
    const window = document.defaultView;
    const byId = (id) => document.getElementById(id);
    const app = byId("app");
    const list = byId("songs");
    const status = byId("status");
    const reload = byId("reload");
    const player = document.createElement("audio");
    const dialog = createSongDialog(document, api);

    let draft = null;
    let playingId = null;

    const isDirty = () => draft !== null && state.countChanges(draft) > 0;

    async function load() {
        app.inert = true;
        reload.hidden = true;
        status.textContent = "Loading songs…";
        try {
            draft = state.createDraft(await api.getCatalog());
            render();
        } catch (error) {
            const problem = accountProblem(error);
            status.textContent = problem
                ? `The songs couldn't be loaded: ${problem}`
                : "The songs couldn't be loaded.";
            reload.hidden = error.status === 403;
        } finally {
            app.inert = false;
        }
    }

    async function save() {
        app.inert = true;
        reload.hidden = true;
        status.textContent = "Saving…";
        try {
            const saved = await api.saveCatalog(state.toSaveRequest(draft));
            draft = state.createDraft(saved);
            render(saved.notice ?? "Saved. Your changes are live.");
        } catch (error) {
            const problem = accountProblem(error);
            if (problem) {
                render(`Not saved: ${problem}`);
                reload.hidden = error.status === 403;
            } else if (error.status === 409) {
                render(
                    "Not saved: the songs were changed somewhere else. Reload to get the latest, then redo your changes.",
                );
                reload.hidden = false;
            } else {
                render("Not saved: something went wrong. Please try again.");
            }
        } finally {
            app.inert = false;
        }
    }

    // Applies an edit to the draft and shows the result.
    function edit(change, ...args) {
        change(draft, ...args);
        render();
    }

    function render(message) {
        stopPreview();
        const changes = state.countChanges(draft);
        let position = 0;
        list.replaceChildren(
            ...draft.songs.map((song) =>
                createRow(song, song.deleted ? null : ++position),
            ),
        );
        status.textContent = message ?? describeChanges(changes);
        byId("add-song").disabled = false;
        byId("discard").disabled = changes === 0;
        byId("save").disabled = changes === 0;
    }

    function createRow(song, position) {
        const row = element("li", { className: song.deleted ? "deleted" : "" });
        row.dataset.id = song.id;
        row.append(
            song.deleted
                ? element("span", { className: "handle-space" })
                : createHandle(song, position),
            element("span", {
                className: "position",
                textContent: position ?? "",
            }),
            element("img", { src: song.imageUrl, alt: "" }),
            element("span", { className: "title", textContent: song.title }),
            element(
                "span",
                { className: "badges" },
                ...state.songChanges(draft, song).map((text) =>
                    element("span", {
                        className: "badge",
                        textContent: text,
                    }),
                ),
            ),
            ...(song.deleted
                ? [
                      button("Undo", () => edit(state.restoreSong, song.id), {
                          ariaLabel: `Undo deleting ${song.title}`,
                      }),
                  ]
                : [createPlayButton(song), createMenu(song)]),
        );
        return row;
    }

    function createHandle(song, position) {
        const handle = button("≡", null, {
            className: "handle",
            ariaLabel: `Move ${song.title}, position ${position}`,
        });
        handle.addEventListener("keydown", (event) => {
            const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
            if (!step) return;
            event.preventDefault();
            const index = draft.songs.indexOf(song) + step;
            if (index < 0 || index >= draft.songs.length) return;
            edit(state.moveSong, song.id, index);
            list.children[index].querySelector(".handle").focus();
        });
        return handle;
    }

    function createPlayButton(song) {
        return button("▶", () => togglePreview(song), {
            className: "play",
            ariaLabel: `Play ${song.title}`,
        });
    }

    function createMenu(song) {
        const openDialog = (options) => () => dialog.open(options);
        const replace = (kind) =>
            openDialog({
                heading: `Replace the ${kind} file for “${song.title}”`,
                action: "Upload",
                fields: [kind],
                onDone: (files) =>
                    edit(state.replaceFile, song.id, kind, files[kind]),
            });
        const menu = element(
            "details",
            { className: "menu" },
            element("summary", {
                textContent: "⋯",
                ariaLabel: `Options for ${song.title}`,
            }),
            element(
                "div",
                { className: "menu-items" },
                button(
                    "Rename",
                    openDialog({
                        heading: `Rename “${song.title}”`,
                        action: "Rename",
                        fields: ["title"],
                        title: song.title,
                        onDone: ({ title }) =>
                            edit(state.renameSong, song.id, title),
                    }),
                ),
                button("Replace audio", replace("audio")),
                button("Replace image", replace("image")),
                button("Delete", () => edit(state.deleteSong, song.id), {
                    className: "danger",
                    disabled: !state.canDelete(draft),
                }),
            ),
        );
        // Open upwards when there's no room below.
        menu.addEventListener("toggle", () => {
            menu.classList.remove("opens-up");
            const { bottom } = menu.lastElementChild.getBoundingClientRect();
            menu.classList.toggle("opens-up", bottom > window.innerHeight);
        });
        return menu;
    }

    function togglePreview(song) {
        const wasPlaying = playingId === song.id;
        stopPreview();
        if (wasPlaying) return;
        playingId = song.id;
        player.src = song.audioUrl;
        const playButton = [...list.children]
            .find((row) => row.dataset.id === song.id)
            .querySelector(".play");
        playButton.textContent = "⏸";
        playButton.ariaLabel = `Pause ${song.title}`;
        player.play().catch((error) => {
            if (error.name === "AbortError") return; // Stopped by the user
            stopPreview();
            status.textContent = `“${song.title}” couldn't be played.`;
        });
    }

    function stopPreview() {
        player.pause();
        const row = [...list.children].find(
            ({ dataset }) => dataset.id === playingId,
        );
        playingId = null;
        const playButton = row?.querySelector(".play");
        if (!playButton) return;
        playButton.textContent = "▶";
        playButton.ariaLabel = `Play ${row.querySelector(".title").textContent}`;
    }

    function closeMenus(except) {
        for (const menu of list.querySelectorAll(".menu[open]")) {
            if (menu !== except) menu.open = false;
        }
    }

    function element(tag, properties, ...children) {
        const node = Object.assign(document.createElement(tag), properties);
        node.append(...children);
        return node;
    }

    function button(text, onClick, properties) {
        const node = element("button", {
            type: "button",
            textContent: text,
            ...properties,
        });
        if (onClick) node.addEventListener("click", onClick);
        return node;
    }

    player.addEventListener("ended", stopPreview);
    makeDraggable(list, (id, index) => edit(state.moveSong, id, index));

    byId("add-song").addEventListener("click", () =>
        dialog.open({
            heading: "Upload a new song",
            action: "Upload",
            fields: ["title", "audio", "image"],
            onDone: (song) => edit(state.addSong, song),
        }),
    );
    byId("save").addEventListener("click", save);
    byId("discard").addEventListener("click", () => {
        if (window.confirm("Discard all unsaved changes?")) load();
    });
    reload.addEventListener("click", load);

    document.addEventListener("click", (event) => {
        const inItems = event.target.closest(".menu-items");
        closeMenus(inItems ? null : event.target.closest(".menu"));
    });
    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") closeMenus();
    });
    window.addEventListener("beforeunload", (event) => {
        if (isDirty()) event.preventDefault();
    });

    return load();
}

function accountProblem(error) {
    if (error.status === 401) {
        return "your sign in has expired. Reload to sign in again.";
    }
    if (error.status === 403) return "this account can't manage songs.";
    return null;
}

function describeChanges(count) {
    if (count === 0) return "No unsaved changes";
    return count === 1 ? "1 unsaved change" : `${count} unsaved changes`;
}
