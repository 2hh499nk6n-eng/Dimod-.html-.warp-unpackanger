const DIMOD_ASSET_KEY = "F-PzD2gy6563PinXTdFaaKFavCOX2DJj";
const PROJECT_HOSTS = new Set(["dimod.org", "www.dimod.org", "play.67jukes.org"]);
const ASSET_HOSTS = new Set(["dimod.org", "content.67jukes.org"]);
const MAX_PROJECT_BYTES = 60 * 1024 * 1024;
const MAX_HTML_BYTES = 60 * 1024 * 1024;

export class ConversionError extends Error {
    constructor(message, status = 400) {
        super(message);
        this.name = "ConversionError";
        this.status = status;
    }
}

export function resolveProjectLink(value) {
    let url;
    try {
        url = new URL(value);
    } catch {
        throw new ConversionError("Enter a valid Dimod project link.");
    }

    if (url.protocol !== "https:" || !PROJECT_HOSTS.has(url.hostname)) {
        throw new ConversionError("Use a public HTTPS project link from dimod.org.");
    }

    const segments = url.pathname.split("/").filter(Boolean);
    const dimodId = url.searchParams.get("dimod_id");
    if (dimodId && /^\/studio\/(?:embed|editor)(?:\.html)?$/.test(url.pathname)) {
        if (!/^[\w-]{1,128}$/.test(dimodId)) {
            throw new ConversionError("That Warp project link has an invalid project ID.");
        }
        return {kind: "warp", dimodId, title: `dimod-${dimodId}`};
    }

    if (segments.length === 2 && segments[0] === "game") {
        return {metadataPath: `/v2/games/${encodeURIComponent(segments[1])}`};
    }
    if (
        segments.length === 4 &&
        segments[0] === "teams" &&
        segments[2] === "game"
    ) {
        return {
            metadataPath: `/v2/teams/${encodeURIComponent(segments[1])}/games/${encodeURIComponent(segments[3])}`
        };
    }
    if (segments.length === 2) {
        return {
            metadataPath: `/v2/u/${encodeURIComponent(segments[0])}/${encodeURIComponent(segments[1])}`
        };
    }

    throw new ConversionError("That link does not look like a Dimod project page.");
}

async function fetchRemote(url, allowedHosts, maxBytes) {
    let current = new URL(url);
    for (let redirect = 0; redirect <= 4; redirect++) {
        if (current.protocol !== "https:" || !allowedHosts.has(current.hostname)) {
            throw new ConversionError("Dimod returned a link to an unsupported host.", 502);
        }
        let response;
        try {
            response = await fetch(current, {
                redirect: "manual",
                signal: AbortSignal.timeout(30_000),
                headers: {Accept: "*/*", "User-Agent": "Dimod-Unpackanger/1.0"}
            });
        } catch (error) {
            throw new ConversionError(`Could not reach Dimod: ${error.message}`, 502);
        }

        if ([301, 302, 303, 307, 308].includes(response.status)) {
            const location = response.headers.get("location");
            if (!location || redirect === 4) {
                throw new ConversionError("Dimod returned too many redirects.", 502);
            }
            current = new URL(location, current);
            continue;
        }
        if (!response.ok) {
            const message = response.status === 404
                ? "That project could not be found. Check the link and make sure it is public."
                : `Dimod returned HTTP ${response.status}.`;
            throw new ConversionError(message, response.status === 404 ? 404 : 502);
        }

        const declaredLength = Number(response.headers.get("content-length"));
        if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
            throw new ConversionError("This project is too large to process.", 413);
        }
        const chunks = [];
        let total = 0;
        for await (const chunk of response.body) {
            total += chunk.length;
            if (total > maxBytes) {
                throw new ConversionError("This project is too large to process.", 413);
            }
            chunks.push(chunk);
        }
        return Buffer.concat(chunks, total);
    }
    throw new ConversionError("Could not retrieve the project.", 502);
}

function isSb3Archive(buffer) {
    if (buffer.length < 22 || buffer.readUInt32LE(0) !== 0x04034b50) return false;
    const endSignature = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
    const end = buffer.lastIndexOf(endSignature);
    if (end < 0 || end + 22 > buffer.length) return false;
    const commentLength = buffer.readUInt16LE(end + 20);
    if (end + 22 + commentLength > buffer.length) return false;

    const entryCount = buffer.readUInt16LE(end + 10);
    const directorySize = buffer.readUInt32LE(end + 12);
    const directoryOffset = buffer.readUInt32LE(end + 16);
    if (directoryOffset + directorySize > end) return false;

    let cursor = directoryOffset;
    for (let index = 0; index < entryCount; index++) {
        if (cursor + 46 > end || buffer.readUInt32LE(cursor) !== 0x02014b50) return false;
        const nameLength = buffer.readUInt16LE(cursor + 28);
        const extraLength = buffer.readUInt16LE(cursor + 30);
        const fileCommentLength = buffer.readUInt16LE(cursor + 32);
        const name = buffer.toString("utf8", cursor + 46, cursor + 46 + nameLength);
        if (name === "project.json") return true;
        cursor += 46 + nameLength + extraLength + fileCommentLength;
        if (cursor > end) return false;
    }
    return false;
}

function findRawArchive(buffer) {
    const startSignature = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
    let start = buffer.indexOf(startSignature);
    let attempts = 0;
    while (start >= 0 && attempts < 16) {
        attempts++;
        const archive = buffer.subarray(start);
        if (isSb3Archive(archive)) {
            const end = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
            return archive.subarray(0, end + 22 + archive.readUInt16LE(end + 20));
        }
        start = buffer.indexOf(startSignature, start + 4);
    }
    return null;
}

function findBase64Archive(html) {
    const pattern = /[A-Za-z0-9+/_-]{64,}={0,2}/g;
    let candidateMatch;
    let inspectedBytes = 0;
    while ((candidateMatch = pattern.exec(html)) && inspectedBytes < MAX_HTML_BYTES) {
        const candidate = candidateMatch[0];
        if (inspectedBytes + candidate.length > MAX_HTML_BYTES) break;
        inspectedBytes += candidate.length;
        const normalized = candidate.replace(/-/g, "+").replace(/_/g, "/");
        const archive = Buffer.from(normalized, "base64");
        if (isSb3Archive(archive)) return archive;
    }
    return null;
}

export function extractSb3FromHtml(htmlBuffer) {
    const raw = findRawArchive(htmlBuffer);
    if (raw) return raw;
    const encoded = findBase64Archive(htmlBuffer.toString("utf8"));
    if (encoded) return encoded;
    throw new ConversionError(
        "This HTML game does not contain an embedded Scratch .sb3 project. Standalone HTML games cannot be reconstructed as Scratch projects.",
        422
    );
}

function decryptWarpArchive(encrypted) {
    const key = Buffer.from(DIMOD_ASSET_KEY, "utf8");
    const output = Buffer.allocUnsafe(encrypted.length);
    for (let index = 0; index < encrypted.length; index++) {
        output[index] = encrypted[index] ^ key[index % key.length];
    }
    if (!isSb3Archive(output)) {
        throw new ConversionError("Dimod returned an unrecognized Warp project archive.", 502);
    }
    return output;
}

function safeFilename(name) {
    const base = String(name || "dimod-project")
        .normalize("NFKD")
        .replace(/[^\w.-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 80);
    return `${base || "dimod-project"}.sb3`;
}

export async function convertProjectLink(value) {
    const project = resolveProjectLink(value);
    let projectId = project.dimodId;
    let title = project.title;
    let kind = project.kind;
    let metadata;

    if (project.metadataPath) {
        const metadataBuffer = await fetchRemote(
            `https://dimod.org${project.metadataPath}`,
            new Set(["dimod.org"]),
            2 * 1024 * 1024
        );
        try {
            metadata = JSON.parse(metadataBuffer.toString("utf8"));
        } catch {
            throw new ConversionError("Dimod returned invalid project details.", 502);
        }
        kind = metadata.kind;
        title = metadata.name;
        if (!["warp", "html"].includes(kind)) {
            throw new ConversionError("This Dimod project type cannot be exported as .sb3.", 422);
        }
        if (kind === "warp") {
            try {
                projectId = new URL(metadata.play).searchParams.get("dimod_id");
            } catch {
                projectId = null;
            }
            if (!projectId || !/^[\w-]{1,128}$/.test(projectId)) {
                throw new ConversionError("Dimod did not provide a valid Warp project ID.", 502);
            }
        }
    }

    let archive;
    if (kind === "warp") {
        const encrypted = await fetchRemote(
            `https://dimod.org/api/warp-assets/${encodeURIComponent(projectId)}.dat`,
            ASSET_HOSTS,
            MAX_PROJECT_BYTES
        );
        archive = decryptWarpArchive(encrypted);
    } else {
        const htmlUrl = getHtmlProjectUrl(metadata);
        const html = await fetchRemote(htmlUrl, ASSET_HOSTS, MAX_HTML_BYTES);
        archive = extractSb3FromHtml(html);
    }

    return {archive, filename: safeFilename(title)};
}

function getHtmlProjectUrl(metadata) {
    let playUrl;
    try {
        playUrl = new URL(metadata.play);
    } catch {
        throw new ConversionError("Dimod did not provide an HTML game file.", 502);
    }
    if (playUrl.protocol !== "https:" || playUrl.hostname !== "content.67jukes.org" ||
        !playUrl.pathname.endsWith(".html")) {
        throw new ConversionError("Dimod did not provide a supported HTML game file.", 422);
    }
    return playUrl.toString();
}

export const archiveTools = {isSb3Archive, decryptWarpArchive};
