const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const HTML = fs.readFileSync(
    path.join(__dirname, "../../../static/lyria/index.html"),
    "utf8",
);
const CATALOG = {
    version: 1,
    songs: ["One", "Two", "Three"].map((title) => ({
        id: title.toLowerCase(),
        title,
        audioUrl: `https://cdn.test/${title}.mp3`,
        imageUrl: `https://cdn.test/${title}.png`,
    })),
};

const settle = () => new Promise((resolve) => setImmediate(resolve));

async function openPage(api = {}) {
    const { window } = new JSDOM(HTML, { url: "https://lyria.test/lyria" });
    const { document } = window;

    // jsdom doesn't implement these.
    let urls = 0;
    window.URL.createObjectURL = () => `blob:${++urls}`;
    window.URL.revokeObjectURL = () => {};
    window.HTMLMediaElement.prototype.play = async () => {};
    window.HTMLMediaElement.prototype.pause = () => {};
    window.HTMLDialogElement.prototype.showModal = function () {
        this.open = true;
    };
    window.HTMLDialogElement.prototype.close = function () {
        this.open = false;
        this.dispatchEvent(new window.Event("close"));
    };

    const saves = [];
    const { startApp } = await import("../../../static/lyria/app.js");
    await startApp(document, {
        getCatalog: async () => CATALOG,
        uploadFile: async (_file, kind) => `${kind}-upload`,
        saveCatalog: async (request) => {
            saves.push(request);
            return CATALOG;
        },
        ...api,
    });

    const byId = (id) => document.getElementById(id);
    const rows = () => [...byId("songs").children];
    return {
        byId,
        rows,
        saves,
        window,
        status: () => byId("status").textContent,
        titles: () =>
            rows().map((row) => row.querySelector(".title").textContent),
        choose(row, label) {
            [...rows()[row].querySelectorAll(".menu button")]
                .find((button) => button.textContent === label)
                .click();
        },
        pickFile(kind, name, type) {
            const input = byId(`${kind}-field`).querySelector("input");
            Object.defineProperty(input, "files", {
                configurable: true,
                value: [new window.File(["data"], name, { type })],
            });
            input.dispatchEvent(new window.Event("change"));
        },
        typeTitle(text) {
            byId("title-input").value = text;
            byId("title-input").dispatchEvent(new window.Event("input"));
        },
        async submit() {
            byId("song-form").dispatchEvent(
                new window.Event("submit", { cancelable: true }),
            );
            await settle();
        },
        async save() {
            byId("save").click();
            await settle();
        },
    };
}

test("lists the songs with nothing to save", async () => {
    const page = await openPage();

    assert.deepEqual(page.titles(), ["One", "Two", "Three"]);
    assert.equal(page.status(), "No unsaved changes");
    assert.equal(page.byId("save").disabled, true);
});

test("offers a reload when the songs can't be loaded", async () => {
    let online = false;
    const page = await openPage({
        getCatalog: async () => {
            if (!online) throw new Error("offline");
            return CATALOG;
        },
    });
    assert.equal(page.status(), "The songs couldn't be loaded.");

    online = true;
    page.byId("reload").click();
    await settle();
    assert.equal(page.rows().length, 3);
});

test("uploads a song only once it has a title and both files", async () => {
    const page = await openPage();
    const submit = page.byId("dialog-submit");

    page.byId("add-song").click();
    page.pickFile("audio", "song.mp3", "audio/mpeg");
    page.pickFile("image", "cover.png", "image/png");
    assert.equal(submit.disabled, true);
    page.typeTitle(" Brand New ");
    assert.equal(submit.disabled, false);
    await page.submit();

    assert.deepEqual(page.titles(), ["Brand New", "One", "Two", "Three"]);
    assert.equal(page.saves.length, 0);
    await page.save();
    assert.deepEqual(page.saves[0].songs[0], {
        title: "Brand New",
        audioUploadId: "audio-upload",
        imageUploadId: "image-upload",
    });
});

test("rejects files of the wrong type", async () => {
    const page = await openPage();

    page.choose(0, "Replace audio");
    page.pickFile("audio", "notes.txt", "text/plain");

    assert.match(page.byId("dialog-error").textContent, /must be an MP3/);
    assert.equal(page.byId("dialog-submit").disabled, true);
});

test("a failed upload keeps the dialog open and changes nothing", async () => {
    const page = await openPage({
        uploadFile: async () => {
            throw new Error("network");
        },
    });

    page.choose(0, "Replace image");
    page.pickFile("image", "cover.png", "image/png");
    await page.submit();

    assert.equal(page.byId("song-dialog").open, true);
    assert.match(page.byId("dialog-error").textContent, /upload failed/);
    assert.equal(page.byId("dialog-submit").disabled, false);
    assert.equal(page.status(), "No unsaved changes");
});

test("cancelling an upload aborts it and changes nothing", async () => {
    let signal;
    const page = await openPage({
        uploadFile: (_file, _kind, options) => {
            signal = options.signal;
            return new Promise((_resolve, reject) =>
                signal.addEventListener("abort", () => reject(signal.reason)),
            );
        },
    });

    page.choose(0, "Replace image");
    page.pickFile("image", "cover.png", "image/png");
    await page.submit();
    page.byId("dialog-cancel").click();
    await settle();

    assert.equal(signal.aborted, true);
    assert.equal(page.status(), "No unsaved changes");
});

test("renaming, deleting and undoing update the draft", async () => {
    const page = await openPage();

    page.choose(0, "Rename");
    page.typeTitle("Uno");
    await page.submit();
    page.choose(1, "Delete");
    assert.equal(page.status(), "2 unsaved changes");

    page.rows()[1].querySelector("button").click();
    assert.equal(page.status(), "1 unsaved change");
    assert.deepEqual(page.titles(), ["Uno", "Two", "Three"]);
});

test("arrow keys reorder songs and keep the handle focused", async () => {
    const page = await openPage();

    page.rows()[0]
        .querySelector(".handle")
        .dispatchEvent(
            new page.window.KeyboardEvent("keydown", { key: "ArrowDown" }),
        );

    assert.deepEqual(page.titles(), ["Two", "One", "Three"]);
    assert.equal(
        page.window.document.activeElement,
        page.rows()[1].querySelector(".handle"),
    );
});

for (const [status, message, offersReload] of [
    [401, /sign in has expired/, true],
    [403, /can't manage songs/, false],
    [409, /changed somewhere else/, true],
    [500, /something went wrong/, false],
]) {
    test(`a ${status} while saving keeps the unsaved changes`, async () => {
        const page = await openPage({
            saveCatalog: async () => {
                throw Object.assign(new Error(), { status });
            },
        });

        page.choose(2, "Delete");
        await page.save();

        assert.match(page.status(), message);
        assert.equal(page.byId("reload").hidden, !offersReload);
        assert.equal(page.byId("save").disabled, false);
        assert.ok(page.rows()[2].classList.contains("deleted"));
    });
}

test("says why the songs couldn't be loaded when it's the account", async () => {
    const page = await openPage({
        getCatalog: async () => {
            throw Object.assign(new Error(), { status: 403 });
        },
    });

    assert.match(page.status(), /this account can't manage songs/);
    assert.equal(page.byId("reload").hidden, true);
});

test("shows the save's notice instead of the usual message", async () => {
    const notice =
        "Saved, but the website may show the old songs for up to a day.";
    const page = await openPage({
        saveCatalog: async () => ({ ...CATALOG, notice }),
    });

    page.choose(0, "Delete");
    await page.save();

    assert.equal(page.status(), notice);
});
