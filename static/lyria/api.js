// Client for the admin API:
//   GET  /catalog  -> { version, songs: [{ id, title, audioUrl, imageUrl }] }
//   PUT  /catalog  <- { version, songs: [{ id?, title, audioUploadId?, imageUploadId? }] }
//                  -> the saved catalog, or 409 if `version` is out of date
//   POST /uploads  <- { kind, contentType, size }
//                  -> { uploadId, url }, where `url` accepts a PUT of the file

export class ApiError extends Error {
    constructor(status) {
        super(`Request failed with status ${status}`);
        this.status = status;
    }
}

export function createApi(baseUrl) {
    async function request(method, path, body, signal) {
        const response = await fetch(`${baseUrl}${path}`, {
            method,
            signal,
            cache: "no-store",
            ...(body && {
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
            }),
        });
        if (!response.ok) throw new ApiError(response.status);
        return response.json();
    }

    return {
        getCatalog: () => request("GET", "/catalog"),
        saveCatalog: (catalog) => request("PUT", "/catalog", catalog),

        async uploadFile(file, kind, { onProgress, signal }) {
            const { uploadId, url } = await request(
                "POST",
                "/uploads",
                { kind, contentType: file.type, size: file.size },
                signal,
            );
            await putFile(url, file, onProgress, signal);
            return uploadId;
        },
    };
}

// fetch() can't report upload progress, so this uses XMLHttpRequest.
function putFile(url, file, onProgress, signal) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.upload.addEventListener("progress", (event) =>
            onProgress(event.loaded),
        );
        xhr.addEventListener("load", () =>
            xhr.status < 300 ? resolve() : reject(new ApiError(xhr.status)),
        );
        xhr.addEventListener("error", () => reject(new ApiError(0)));
        xhr.addEventListener("abort", () => reject(signal.reason));
        signal.addEventListener("abort", () => xhr.abort());
        if (signal.aborted) return reject(signal.reason);

        xhr.open("PUT", url);
        xhr.setRequestHeader("Content-Type", file.type);
        xhr.send(file);
    });
}
