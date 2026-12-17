// The unsaved copy of the catalog that the page edits. Nothing here touches the
// network or the DOM: changes only go live when toSaveRequest() is sent.

export function createDraft({ version, songs }) {
    return {
        version,
        saved: songs,
        songs: songs.map((song) => ({ ...song })),
    };
}

// `audio` and `image` are finished uploads: { uploadId, url }.
export function addSong(draft, { title, audio, image }) {
    draft.songs.unshift({
        id: `new-${audio.uploadId}`,
        isNew: true,
        title,
        audioUrl: audio.url,
        audioUploadId: audio.uploadId,
        imageUrl: image.url,
        imageUploadId: image.uploadId,
    });
}

export function moveSong(draft, id, toIndex) {
    const from = draft.songs.findIndex((song) => song.id === id);
    const [song] = draft.songs.splice(from, 1);
    draft.songs.splice(toIndex, 0, song);
}

export function renameSong(draft, id, title) {
    find(draft, id).title = title;
}

export function replaceFile(draft, id, kind, { uploadId, url }) {
    const song = find(draft, id);
    song[`${kind}UploadId`] = uploadId;
    song[`${kind}Url`] = url;
}

// Saved songs stay in the list, marked as deleted, so that they can be restored.
export function deleteSong(draft, id) {
    if (!canDelete(draft)) {
        throw new Error("The last song can't be deleted");
    }
    const song = find(draft, id);
    if (song.isNew) {
        draft.songs = draft.songs.filter((other) => other !== song);
    } else {
        song.deleted = true;
    }
}

export function restoreSong(draft, id) {
    delete find(draft, id).deleted;
}

// The player needs at least one song.
export function canDelete(draft) {
    return remaining(draft).length > 1;
}

// Short labels for what has changed about one song.
export function songChanges(draft, song) {
    if (song.isNew) return ["New"];
    if (song.deleted) return ["Deleted"];

    const saved = draft.saved.find((other) => other.id === song.id);
    const changes = [];
    if (song.title !== saved.title) changes.push("Renamed");
    if (song.audioUploadId) changes.push("New audio");
    if (song.imageUploadId) changes.push("New image");
    return changes;
}

export function countChanges(draft) {
    const edits = draft.songs.flatMap((song) => songChanges(draft, song));
    return edits.length + (orderChanged(draft) ? 1 : 0);
}

export function toSaveRequest(draft) {
    return {
        version: draft.version,
        songs: remaining(draft).map((song) => ({
            ...(song.isNew ? {} : { id: song.id }),
            title: song.title,
            ...(song.audioUploadId && { audioUploadId: song.audioUploadId }),
            ...(song.imageUploadId && { imageUploadId: song.imageUploadId }),
        })),
    };
}

// Adding or deleting a song shifts the others, but only counts as reordering if
// the songs that were already there end up in a different sequence.
function orderChanged(draft) {
    const now = remaining(draft)
        .filter((song) => !song.isNew)
        .map((song) => song.id);
    const before = draft.saved
        .map((song) => song.id)
        .filter((id) => now.includes(id));
    return now.some((id, index) => id !== before[index]);
}

function remaining(draft) {
    return draft.songs.filter((song) => !song.deleted);
}

function find(draft, id) {
    return draft.songs.find((song) => song.id === id);
}
