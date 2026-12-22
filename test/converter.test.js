import test from "node:test";
import assert from "node:assert/strict";
import {
    archiveTools,
    extractSb3FromHtml,
    resolveProjectLink
} from "../converter.js";

function makeSb3() {
    const filename = Buffer.from("project.json");
    const contents = Buffer.from("{}");
    const local = Buffer.alloc(30 + filename.length + contents.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(contents.length, 18);
    local.writeUInt32LE(contents.length, 22);
    local.writeUInt16LE(filename.length, 26);
    filename.copy(local, 30);
    contents.copy(local, 30 + filename.length);

    const central = Buffer.alloc(46 + filename.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(contents.length, 20);
    central.writeUInt32LE(contents.length, 24);
    central.writeUInt16LE(filename.length, 28);
    filename.copy(central, 46);

    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(1, 8);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(central.length, 12);
    end.writeUInt32LE(local.length, 16);
    return Buffer.concat([local, central, end]);
}

test("resolves supported public Dimod project URL formats", () => {
    assert.deepEqual(
        resolveProjectLink("https://dimod.org/teams/sample/game/my-game"),
        {metadataPath: "/v2/teams/sample/games/my-game"}
    );
    assert.deepEqual(
        resolveProjectLink("https://dimod.org/someone/my-project"),
        {metadataPath: "/v2/u/someone/my-project"}
    );
    assert.deepEqual(
        resolveProjectLink("https://play.67jukes.org/studio/embed.html?dimod_id=AbC_123"),
        {kind: "warp", dimodId: "AbC_123", title: "dimod-AbC_123"}
    );
});

test("rejects links outside the supported Dimod domains", () => {
    assert.throws(
        () => resolveProjectLink("https://example.com/someone/project"),
        /public HTTPS project link/
    );
});

test("validates and decrypts a Warp SB3 archive", () => {
    const source = makeSb3();
    const key = Buffer.from("F-PzD2gy6563PinXTdFaaKFavCOX2DJj");
    const encrypted = Buffer.from(source);
    for (let index = 0; index < encrypted.length; index++) {
        encrypted[index] ^= key[index % key.length];
    }
    assert.equal(archiveTools.isSb3Archive(source), true);
    assert.deepEqual(archiveTools.decryptWarpArchive(encrypted), source);
});

test("extracts a base64 SB3 archive from an HTML package", () => {
    const archive = makeSb3();
    const html = Buffer.from(`<html><script>const payload="${archive.toString("base64")}";</script></html>`);
    assert.deepEqual(extractSb3FromHtml(html), archive);
});

test("extracts a raw embedded SB3 archive from an HTML package", () => {
    const archive = makeSb3();
    const html = Buffer.concat([Buffer.from("<html>"), archive, Buffer.from("</html>")]);
    assert.deepEqual(extractSb3FromHtml(html), archive);
});

test("explains when HTML has no embedded Scratch project", () => {
    assert.throws(
        () => extractSb3FromHtml(Buffer.from("<html><body>standalone game</body></html>")),
        /does not contain an embedded Scratch .sb3/
    );
});
