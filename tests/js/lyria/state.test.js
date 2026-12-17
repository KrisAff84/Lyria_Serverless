const assert = require("node:assert/strict");
const { beforeEach, test } = require("node:test");

const upload = (name) => ({ uploadId: name, url: `blob:${name}` });
const ids = (draft) => draft.songs.map((song) => song.id);

let state;
let draft;

beforeEach(async () => {
    state = await import("../../../static/lyria/state.js");
    draft = state.createDraft({
        version: 7,
        songs: ["a", "b", "c"].map((id) => ({
            id,
            title: id.toUpperCase(),
            audioUrl: `${id}.mp3`,
            imageUrl: `${id}.png`,
        })),
    });
});

test("an untouched draft has no changes", () => {
    assert.equal(state.countChanges(draft), 0);
});

test("a new song goes first and doesn't count as reordering", () => {
    state.addSong(draft, {
        title: "New",
        audio: upload("audio-1"),
        image: upload("image-1"),
    });

    assert.equal(draft.songs[0].title, "New");
    assert.equal(state.countChanges(draft), 1);
    assert.deepEqual(state.toSaveRequest(draft), {
        version: 7,
        songs: [
            {
                title: "New",
                audioUploadId: "audio-1",
                imageUploadId: "image-1",
            },
            { id: "a", title: "A" },
            { id: "b", title: "B" },
            { id: "c", title: "C" },
        ],
    });
});

test("moving a song counts once, and moving it back undoes the change", () => {
    state.moveSong(draft, "a", 2);
    assert.deepEqual(ids(draft), ["b", "c", "a"]);
    assert.equal(state.countChanges(draft), 1);

    state.moveSong(draft, "a", 0);
    assert.equal(state.countChanges(draft), 0);
});

test("renames and replaced files are labelled and sent", () => {
    state.renameSong(draft, "b", "Better");
    state.replaceFile(draft, "b", "image", upload("image-2"));

    assert.deepEqual(state.songChanges(draft, draft.songs[1]), [
        "Renamed",
        "New image",
    ]);
    assert.equal(draft.songs[1].imageUrl, "blob:image-2");
    assert.deepEqual(state.toSaveRequest(draft).songs[1], {
        id: "b",
        title: "Better",
        imageUploadId: "image-2",
    });
});

test("deleted songs are left out of the save until restored", () => {
    state.deleteSong(draft, "a");
    assert.equal(state.countChanges(draft), 1);
    assert.deepEqual(
        state.toSaveRequest(draft).songs.map((song) => song.id),
        ["b", "c"],
    );

    state.restoreSong(draft, "a");
    assert.equal(state.countChanges(draft), 0);
});

test("deleting a song that was never saved leaves no trace", () => {
    state.addSong(draft, {
        title: "New",
        audio: upload("audio-1"),
        image: upload("image-1"),
    });

    state.deleteSong(draft, draft.songs[0].id);

    assert.deepEqual(ids(draft), ["a", "b", "c"]);
    assert.equal(state.countChanges(draft), 0);
});

test("the last remaining song can't be deleted", () => {
    state.deleteSong(draft, "a");
    state.deleteSong(draft, "b");

    assert.equal(state.canDelete(draft), false);
    assert.throws(() => state.deleteSong(draft, "c"));
});
