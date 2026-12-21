import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolveBin } from "./config.ts";
import { run } from "./proc.ts";

// shortcut: npm's public registry only, make it configurable when someone installs from a mirror.
const REGISTRY = "https://registry.npmjs.org";

// A version as the registry gives it, strictly: it goes into an `npm install` argument.
export const SEMVER =
    /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(-[0-9A-Za-z-]{1,40}(\.[0-9A-Za-z-]{1,40}){0,8})?$/;

// The first version number in a CLI's answer to --version ("2.1.354 (Claude Code)"), or null.
export function versionIn(text: string): string | null {
    const found = /(?:^|[^\w.])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)/.exec(text);
    return found?.[1] && SEMVER.test(found[1]) ? found[1] : null;
}

// Whether npm's version is newer than the running one; a pre-release counts as its release.
export function newerVersion(latest: string, current: string): boolean {
    const parts = (v: string) => (v.split("-")[0] ?? "").split(".").map((n) => Number(n) || 0);
    const [a, b] = [parts(latest), parts(current)];
    for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
    return false;
}

// The `latest` dist-tag of a package, or why it is unknown.
export async function registryLatest(
    pkg: string,
): Promise<{ version: string; error: null } | { version: null; error: string }> {
    const res = await fetch(`${REGISTRY}/${pkg}/latest`, {
        signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    if (!res?.ok)
        return {
            version: null,
            error: res ? `npm registry: HTTP ${res.status}` : "npm registry unreachable",
        };
    const body = (await res.json().catch(() => null)) as { version?: unknown } | null;
    const version = typeof body?.version === "string" ? body.version : "";
    if (!version) return { version: null, error: "npm registry: no version" };
    return { version, error: null };
}

// The npm on PATH and its global folder (`npm root -g`) with links resolved; null without npm.
export async function npmGlobal(): Promise<{ npm: string; root: string } | null> {
    const npm = await resolveBin("npm").catch(() => null);
    if (!npm) return null;
    const res = await run(npm, ["root", "-g"], { cwd: tmpdir(), timeoutMs: 10_000 }).catch(
        () => null,
    );
    const modules = res?.code === 0 ? res.stdout.trim() : "";
    if (!modules) return null;
    try {
        return { npm, root: realpathSync(modules) };
    } catch {
        return null;
    }
}
