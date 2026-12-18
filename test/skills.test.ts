import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sourceSkillDirs } from "../src/skills.ts";

test("a source's skills are found in agent folders too, the shallowest folder of a name winning", () => {
    const root = mkdtempSync(join(tmpdir(), "olimp-skills-"));
    try {
        const skill = (dir: string) => {
            mkdirSync(join(root, dir), { recursive: true });
            writeFileSync(join(root, dir, "SKILL.md"), "---\ndescription: x\n---\n");
        };
        skill(".claude/skills/ui-ux-pro-max");
        skill(".claude/skills/design");
        skill("cli/assets/skills/design");
        skill(".agents/skills/review");
        skill(".git/skills/hidden");
        skill("node_modules/pkg/skills/vendored");
        assert.deepEqual(Object.fromEntries(sourceSkillDirs(root)), {
            design: join(".claude", "skills", "design"),
            review: join(".agents", "skills", "review"),
            "ui-ux-pro-max": join(".claude", "skills", "ui-ux-pro-max"),
        });
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
