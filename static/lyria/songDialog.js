// The box used to upload a song, rename one, or replace one of its files.

const MB = 1024 * 1024;

const FILE_RULES = {
    audio: {
        prompt: "Drop an MP3 here, or click to browse",
        types: ["audio/mpeg", "audio/mp3"],
        wrongType: "The audio file must be an MP3.",
        maxSize: 50 * MB,
    },
    image: {
        prompt: "Drop a JPG, PNG or WebP image here, or click to browse",
        types: ["image/jpeg", "image/png", "image/webp"],
        wrongType: "The image must be a JPG, PNG or WebP.",
        maxSize: 10 * MB,
    },
};

export function createSongDialog(document, api) {
    const window = document.defaultView;
    const byId = (id) => document.getElementById(id);
    const dialog = byId("song-dialog");
    const titleInput = byId("title-input");
    const submit = byId("dialog-submit");
    const progress = byId("upload-progress");
    const error = byId("dialog-error");

    const zones = {
        audio: createZone("audio"),
        image: createZone("image"),
    };

    // Set while the dialog is open: { fields, onDone, abort? }
    let session = null;

    // fields: any of "title", "audio" and "image".
    // onDone receives { title, audio: { uploadId, url }, image: { uploadId, url } }
    // with only the requested fields.
    function open({ heading, action, fields, title = "", onDone }) {
        session = { fields, onDone };
        byId("dialog-heading").textContent = heading;
        submit.textContent = action;
        byId("title-field").hidden = !fields.includes("title");
        titleInput.value = title;
        for (const [kind, zone] of Object.entries(zones)) {
            zone.field.hidden = !fields.includes(kind);
            zone.clear();
        }
        error.textContent = "";
        setBusy(false);
        dialog.showModal();
    }

    function createZone(kind) {
        const rules = FILE_RULES[kind];
        const field = byId(`${kind}-field`);
        const label = field.querySelector(".drop-zone");
        const name = field.querySelector(".file-name");
        const input = field.querySelector("input");
        const preview = field.querySelector(".preview");
        const zone = { field, input, file: null, url: null, clear };

        function clear() {
            if (zone.url) window.URL.revokeObjectURL(zone.url);
            zone.file = null;
            zone.url = null;
            input.value = "";
            name.textContent = rules.prompt;
            preview.removeAttribute("src");
            preview.hidden = true;
        }

        function choose(file) {
            if (!file || session?.abort) return;
            clear();
            error.textContent = "";
            if (!rules.types.includes(file.type)) {
                error.textContent = rules.wrongType;
            } else if (file.size > rules.maxSize) {
                error.textContent = `That file is too big. The limit is ${rules.maxSize / MB} MB.`;
            } else {
                zone.file = file;
                zone.url = window.URL.createObjectURL(file);
                name.textContent = file.name;
                preview.src = zone.url;
                preview.hidden = false;
            }
            updateSubmit();
        }

        input.addEventListener("change", () => choose(input.files[0]));
        label.addEventListener("dragover", () =>
            label.classList.add("drag-over"),
        );
        for (const name of ["dragleave", "drop"]) {
            label.addEventListener(name, () =>
                label.classList.remove("drag-over"),
            );
        }
        label.addEventListener("drop", (event) =>
            choose(event.dataTransfer.files[0]),
        );
        return zone;
    }

    function isComplete() {
        return session.fields.every((field) =>
            field === "title" ? titleInput.value.trim() : zones[field].file,
        );
    }

    function updateSubmit() {
        submit.disabled = Boolean(session.abort) || !isComplete();
    }

    function setBusy(busy) {
        progress.hidden = !busy;
        progress.value = 0;
        titleInput.disabled = busy;
        for (const zone of Object.values(zones)) zone.input.disabled = busy;
        updateSubmit();
    }

    async function upload(kinds, signal) {
        const total = kinds.reduce((sum, k) => sum + zones[k].file.size, 0);
        const sent = {};
        const uploads = kinds.map(async (kind) => {
            const uploadId = await api.uploadFile(zones[kind].file, kind, {
                signal,
                onProgress(bytes) {
                    sent[kind] = bytes;
                    const done = Object.values(sent).reduce((a, b) => a + b, 0);
                    progress.value = Math.min(done / total, 1);
                },
            });
            return [kind, { uploadId, url: zones[kind].url }];
        });
        return Object.fromEntries(await Promise.all(uploads));
    }

    async function handleSubmit(event) {
        event.preventDefault();
        if (session.abort || !isComplete()) return;

        const current = session;
        const kinds = current.fields.filter((field) => field !== "title");
        current.abort = new window.AbortController();
        error.textContent = "";
        setBusy(kinds.length > 0);

        try {
            const result = await upload(kinds, current.abort.signal);
            if (current.fields.includes("title")) {
                result.title = titleInput.value.trim();
            }
            // The page shows these files until the next save, so keep their URLs.
            for (const kind of kinds) zones[kind].url = null;
            dialog.close();
            current.onDone(result);
        } catch {
            if (session !== current) return; // Cancelled
            current.abort.abort();
            current.abort = null;
            setBusy(false);
            error.textContent = "The upload failed. Please try again.";
        }
    }

    byId("song-form").addEventListener("submit", handleSubmit);
    titleInput.addEventListener("input", updateSubmit);
    byId("dialog-cancel").addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => {
        const closing = session;
        session = null;
        closing?.abort?.abort();
        for (const zone of Object.values(zones)) zone.clear();
    });

    // Without this, a file dropped outside a drop zone replaces the whole page.
    for (const name of ["dragover", "drop"]) {
        window.addEventListener(name, (event) => event.preventDefault());
    }

    return { open };
}
