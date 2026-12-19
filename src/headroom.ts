import { readFile } from "node:fs/promises";
import { freemem } from "node:os";
import { dirname, join } from "node:path";

const read = (path: string) => readFile(path, "utf8").catch(() => "");
const statValue = (stat: string, key: string) =>
    Number(stat.match(new RegExp(`^${key} (\\d+)$`, "m"))?.[1] ?? 0);

// The memory new jobs may still take: the system's available memory, or less when OLIMP's cgroup or
// one above it has a nearer limit. Page cache does not count as used there, files in a tmpfs do:
// they stay until someone deletes them.
export async function headroom(
    root = "/sys/fs/cgroup",
    self = "/proc/self/cgroup",
    system = freemem(),
): Promise<number> {
    let free = system;
    const path = (await read(self)).match(/^0::(\/.*)$/m)?.[1];
    if (!path) return free;
    for (let dir = join(root, path); dir.startsWith(`${root}/`); dir = dirname(dir)) {
        const [max, high, current, stat] = await Promise.all(
            ["memory.max", "memory.high", "memory.current", "memory.stat"].map((f) =>
                read(join(dir, f)),
            ),
        );
        const limits = [max, high].map((v) => v.trim()).filter((v) => /^\d+$/.test(v));
        if (!limits.length || !/^\d+/.test(current)) continue;
        const cache = statValue(stat, "active_file") + statValue(stat, "inactive_file");
        free = Math.min(free, Math.min(...limits.map(Number)) - (Number(current) - cache));
    }
    return free;
}
