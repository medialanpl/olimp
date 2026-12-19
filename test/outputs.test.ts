import assert from "node:assert/strict";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    symlinkSync,
    truncateSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, mock, test } from "node:test";
import { FOLDER_FILE_MAX } from "../src/limits.ts";
import { archivedFolder, archiveOutputs, outputsDir, SHOWN_DIR } from "../src/outputs.ts";

const root = mkdtempSync(join(tmpdir(), "olimp-outputs-"));
after(() => rmSync(root, { recursive: true, force: true }));

let n = 0;
function tree() {
    const dir = join(root, `tree-${n++}`);
    mkdirSync(join(dir, SHOWN_DIR), { recursive: true });
    return dir;
}

test("a file over the per-file cap, a link and git's own data are skipped and logged", async () => {
    const home = join(root, "home-a");
    const dir = tree();
    writeFileSync(join(dir, SHOWN_DIR, "ok.txt"), "ok");
    writeFileSync(join(dir, SHOWN_DIR, "big.bin"), "");
    truncateSync(join(dir, SHOWN_DIR, "big.bin"), FOLDER_FILE_MAX + 1);
    symlinkSync("/etc/hostname", join(dir, SHOWN_DIR, "host"));
    mkdirSync(join(dir, SHOWN_DIR, ".git"));
    writeFileSync(join(dir, SHOWN_DIR, ".git", "config"), "secret");
    const logged = mock.method(console, "error", () => {});
    try {
        await archiveOutputs(home, "demo", "0123456789ab", dir);
    } finally {
        logged.mock.restore();
    }
    const kept = join(outputsDir(home, "demo", "0123456789ab"), SHOWN_DIR);
    assert.equal(readFileSync(join(kept, "ok.txt"), "utf8"), "ok");
    for (const name of ["big.bin", "host", ".git"])
        assert.equal(existsSync(join(kept, name)), false, name);
    const line = String(logged.mock.calls[0]?.arguments[0]);
    assert.match(line, /big\.bin \(over 25 MB\)/);
    assert.match(line, /host \(not a regular file\)/);
    assert.equal(
        archivedFolder(home, "demo", "0123456789ab"),
        outputsDir(home, "demo", "0123456789ab"),
    );
});

test("a .olimp-out that is a link out of the folder is not copied", async () => {
    const home = join(root, "home-b");
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "secret.txt"), "secret");
    const dir = join(root, `tree-${n++}`);
    mkdirSync(dir);
    symlinkSync(outside, join(dir, SHOWN_DIR));
    const logged = mock.method(console, "error", () => {});
    try {
        await archiveOutputs(home, "demo", "0123456789ab", dir);
    } finally {
        logged.mock.restore();
    }
    assert.equal(existsSync(outputsDir(home, "demo", "0123456789ab")), false);
    assert.equal(archivedFolder(home, "demo", "0123456789ab"), null);
});

test("a shared project folder keeps only what changed since the job began", async () => {
    const home = join(root, "home-c");
    const dir = tree();
    writeFileSync(join(dir, SHOWN_DIR, "old.png"), "old");
    const past = new Date(Date.now() - 60_000);
    utimesSync(join(dir, SHOWN_DIR, "old.png"), past, past);
    writeFileSync(join(dir, SHOWN_DIR, "new.png"), "new");
    await archiveOutputs(home, "demo", "0123456789ab", dir, Date.now() - 10_000);
    const kept = join(outputsDir(home, "demo", "0123456789ab"), SHOWN_DIR);
    assert.equal(existsSync(join(kept, "new.png")), true);
    assert.equal(existsSync(join(kept, "old.png")), false);
});

test("a file written just after the job began counts as the job's, though its stamp trails the clock", async () => {
    const home = join(root, "home-e");
    const dir = tree();
    // Linux stamps files from a coarse clock, a few milliseconds behind Date.now().
    const since = Date.now();
    writeFileSync(join(dir, SHOWN_DIR, "shot.png"), "shot");
    const trailing = new Date(since - 8);
    utimesSync(join(dir, SHOWN_DIR, "shot.png"), trailing, trailing);
    await archiveOutputs(home, "demo", "0123456789ab", dir, since);
    const kept = join(outputsDir(home, "demo", "0123456789ab"), SHOWN_DIR);
    assert.equal(readFileSync(join(kept, "shot.png"), "utf8"), "shot");
});

test("a folder or project name that is not one plain part keeps nothing", async () => {
    const home = join(root, "home-d");
    const dir = tree();
    writeFileSync(join(dir, SHOWN_DIR, "a.png"), "a");
    await archiveOutputs(home, "demo", "..", dir);
    await archiveOutputs(home, "../x", "0123456789ab", dir);
    assert.equal(existsSync(home), false);
    assert.equal(archivedFolder(home, "demo", ".."), null);
});
