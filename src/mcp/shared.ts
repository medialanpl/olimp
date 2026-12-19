import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { AGENTS, LOGIN_NAME } from "../agents.ts";
import {
    DIFF_FILES_MAX,
    DIFF_MAX,
    FOLDER_FILE_MAX,
    FOLDER_FILES_MAX,
    INTEGRATION_NAME_MAX,
    PATH_MAX,
    REF_MAX,
    STEP_INTEGRATIONS_MAX,
} from "../limits.ts";

export type Call = (method: string, path: string, body?: object) => Promise<CallToolResult>;

export const repo = z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
    .describe("Project id, e.g. olimp (olimp_list_repos lists them)");
export const githubRepo = z
    .string()
    .regex(/^[\w.-]+\/[\w.-]+$/)
    .describe("GitHub repository as owner/name");
export const id = z.string().regex(/^[0-9a-f]{12}$/);
export const model = z
    .string()
    .regex(/^[\w.:/[\]-]{1,64}$/)
    .describe(
        "A model the agent's CLI knows (olimp_list_models lists what the installed CLIs offer; " +
            "provider/model for opencode); none is the " +
            "project's model for the agent, then the installation's default, then the CLI's own",
    );
export const effort = z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,31}$/)
    .describe(
        "Effort level, only for claude and codex: one of the levels olimp_list_models gives for " +
            "the model (efforts; the entry with an empty value is Auto, the CLI's own model). " +
            "None is the project's level for the agent, then the installation's, then the CLI's own",
    );
export const agent = z
    .enum(AGENTS)
    .describe(
        "Coding agent that makes the change; for a task or automation the project's agent by " +
            "default (olimp_set_repo_agents, then olimp_set_agent_defaults), claude in a workflow step",
    );
export const loginName = z.string().regex(LOGIN_NAME).describe("Login name, e.g. work");
export const perAgent = (value: z.ZodType<string>) => z.partialRecord(z.enum(AGENTS), value);
export const skill = z
    .string()
    .max(REF_MAX)
    .describe(
        "Skill the agent follows: owner/repo:name, or just name when only one source has it, " +
            "./name for a skill the task's repository keeps (see olimp_list_skills with repo), " +
            "~/name for the caller's own or claude.ai/name for one synced from claude.ai",
    );
export const integrationName = z.string().regex(new RegExp(`^[\\w-]{1,${INTEGRATION_NAME_MAX}}$`));
export const integrations = z
    .array(integrationName)
    .max(STEP_INTEGRATIONS_MAX)
    .describe(
        "Names of MCP integrations of the repository (see olimp_list_integrations) the agent " +
            "may use in this step; none by default, and the user's own MCP servers never",
    );
export const changesNote = (job: string) =>
    `Show what a ${job}'s branch changes against the default branch, as OLIMP's clone has them ` +
    "(nothing is fetched): changed files with lines added and deleted (null for binary files) " +
    `and the unified diff, cut at ${DIFF_MAX} characters and ${DIFF_FILES_MAX} files (the truncated ` +
    "flags say so). head is null while nothing was pushed.";
export const folderListNote = (job: string) =>
    `List the files of a ${job}'s working folder, also the ones git ignores ` +
    "(screenshots, reports, demos), without .git and node_modules: path from the folder's root, " +
    "size in bytes, when it changed and its kind (image, svg, markdown, html, pdf, text or file), " +
    `at most ${FOLDER_FILES_MAX} (truncated says so). present is false once the folder is gone; ` +
    "what the job left in .olimp-out/ is kept then and still listed (archived is true when the " +
    "list holds such kept files).";
export const folderFileNote = (job: string) =>
    `Read one file of a ${job}'s working folder, also one git ignores, of up to ` +
    `${FOLDER_FILE_MAX / 1024 / 1024} MB: an image as an image, text (Markdown, HTML, code) as ` +
    "text, anything else as its media type with base64 data. Once the folder is gone, files under " +
    ".olimp-out/ are read from the copy OLIMP kept; folder.gone when there is neither.";
export const folderPath = z
    .string()
    .min(1)
    .max(PATH_MAX)
    .describe("Path from the folder's root, as the folder's list gives it, e.g. shots/home.png");
// Each part of the path encoded on its own, so the address keeps its folders.
export const folderAddress = (path: string) => path.split("/").map(encodeURIComponent).join("/");
export const repoPath = (repo: string, rest: string) => `/api/repos/${repo}/${rest}`;
