import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import path from "node:path";
import {ConversionError, convertProjectLink} from "./converter.js";

const port = Number(process.env.PORT || 3000);
const root = path.dirname(fileURLToPath(import.meta.url));
const page = await readFile(path.join(root, "public", "index.html"));
const maxBodyBytes = 8 * 1024;

async function readJson(request) {
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
        size += chunk.length;
        if (size > maxBodyBytes) {
            throw new ConversionError("Request body is too large.", 413);
        }
        chunks.push(chunk);
    }
    try {
        return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
        throw new ConversionError("Send a valid JSON request.");
    }
}

const server = createServer(async (request, response) => {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    if (request.method === "GET" && url.pathname === "/") {
        response.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Length": page.length,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff"
        });
        response.end(page);
        return;
    }
    if (request.method === "GET" && url.pathname === "/healthz") {
        response.writeHead(200, {"Content-Type": "text/plain; charset=utf-8"});
        response.end("ok");
        return;
    }
    if (request.method === "POST" && url.pathname === "/api/convert") {
        try {
            const body = await readJson(request);
            if (typeof body.link !== "string" || body.link.length > 2048) {
                throw new ConversionError("Enter a project link up to 2,048 characters.");
            }
            const {archive, filename} = await convertProjectLink(body.link);
            response.writeHead(200, {
                "Content-Type": "application/octet-stream",
                "Content-Length": archive.length,
                "Content-Disposition": `attachment; filename="${filename}"`,
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff"
            });
            response.end(archive);
        } catch (error) {
            const status = error instanceof ConversionError ? error.status : 500;
            if (status === 500) console.error(error);
            const message = status === 500
                ? "The project could not be unpacked. Please try again later."
                : error.message;
            response.writeHead(status, {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff"
            });
            response.end(JSON.stringify({error: message}));
        }
        return;
    }
    response.writeHead(404, {"Content-Type": "text/plain; charset=utf-8"});
    response.end("Not found");
});

server.listen(port, "0.0.0.0", () => {
    console.log(`Dimod Unpackanger listening on http://localhost:${port}`);
});
