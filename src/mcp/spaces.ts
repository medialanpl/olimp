import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { LOGIN_NAME } from "../agents.ts";
import {
    GOAL_KINDS,
    GOAL_MEMORY_KEY,
    GOAL_MEMORY_TEXT_MAX,
    GOAL_STATES,
    MANAGER_CHARACTER,
    MANAGER_GOAL_MAX,
    MANAGER_INSTRUCTIONS_MAX,
    MANAGER_MESSAGE_MAX,
    MANAGER_MESSAGES_MAX,
    MANAGER_OPTION_MAX,
    MANAGER_PROJECTS_MAX,
    NAME_MAX,
    SPACE_AUTONOMY,
    SPACE_BACKUPS_MAX,
    SPACE_FAILBACK,
    SPACE_MERGES,
    SPACE_NOTIFY,
    SPACE_STATES,
    TITLE_MAX,
} from "../limits.ts";
import { type Call, effort, id, model, repo } from "./shared.ts";

const space = id.describe("Workspace id (olimp_list_spaces lists them)");
const goal = id.describe("Goal id (olimp_get_space or olimp_list_goals lists them)");
const card = id.describe("Card id, from olimp_get_space_chat or olimp_get_goal_chat");
const question = id.describe("Question id, from olimp_get_space_chat or olimp_get_goal_chat");
const task = id.describe("Task id");
const automation = id.describe("Automation id");
const route = id.describe(
    "The id of what became of one request, from the message's routes in olimp_get_space_chat",
);
const key = z
    .string()
    .regex(GOAL_MEMORY_KEY)
    .describe("The entry's key: lowercase letters, digits and -, e.g. release-day");
const before = z.number().int().min(1).optional().describe("Messages before this seq");
const limit = z
    .number()
    .int()
    .min(1)
    .max(MANAGER_MESSAGES_MAX)
    .optional()
    .describe("How many messages (50 by default)");

const page = (before?: number, limit?: number) => {
    const query = new URLSearchParams();
    if (before !== undefined) query.set("before", String(before));
    if (limit !== undefined) query.set("limit", String(limit));
    return query.size ? `?${query}` : "";
};

const spaceFields = {
    name: z.string().min(1).max(NAME_MAX).describe("The workspace's name"),
    instructions: z
        .string()
        .max(MANAGER_INSTRUCTIONS_MAX)
        .describe("Its purpose: what it is for and how its agent should work in every goal"),
    projects: z
        .array(
            z.object({
                repo,
                access: z
                    .enum(["write", "read"])
                    .describe(
                        "write: its agent may also start, continue and cancel tasks there; " +
                            "read: its goals look and propose, but start no work (the default)",
                    ),
            }),
        )
        .max(MANAGER_PROJECTS_MAX)
        .describe("The projects it looks after, each with its access"),
    agent: z.enum(["claude"]).describe("The agent it runs on; only claude for now"),
    model,
    effort,
    login: z
        .string()
        .regex(LOGIN_NAME)
        .nullable()
        .describe(
            "The account's login of the agent it runs on, by name (olimp_list_agents lists " +
                "them); null: the default one",
        ),
    backups: z
        .array(
            z.object({
                agent: z.enum(["claude"]),
                model: model.optional(),
                effort: effort.optional(),
                login: z.string().regex(LOGIN_NAME).nullable().optional(),
            }),
        )
        .max(SPACE_BACKUPS_MAX)
        .describe(
            "The agents it falls back on, in order, when the one before is out of its usage " +
                "limit or credits or its login is gone",
        ),
    failback: z
        .enum(SPACE_FAILBACK)
        .describe(
            "auto: every turn tries the first agent again (the default); manual: it stays on " +
                "the backup until agentSlot 0 switches back",
        ),
    character: z
        .string()
        .regex(MANAGER_CHARACTER)
        .describe(
            "How the panel draws the workspace's manager: zeus, hephaestus, athena, apollo, " +
                "ares, hermes, themis, chronos or artemis (zeus by default)",
        ),
    autonomy: z
        .enum(SPACE_AUTONOMY)
        .describe(
            "How much its agent does alone: ask (asks before starting work), routine (handles " +
                "routine work, asks before big changes; the default) or all (handles everything " +
                "within its rules). It never merges, turns a routine on or finishes a goal " +
                "without the person.",
        ),
    notify: z
        .enum(SPACE_NOTIFY)
        .describe(
            "What the panel notifies of: decisions (cards, questions and what its agent marks " +
                "important; the default), everything (every answer too) or off",
        ),
    merges: z
        .enum(SPACE_MERGES)
        .describe(
            "A ready pull request: off (no proposal), card (a card the person approves, the " +
                "default) or auto (merged at once; only an admin's workspace)",
        ),
    followUp: z
        .boolean()
        .describe(
            "Follow up on its tasks: its agent replies on its own when a task it started or " +
                "follows ends or a pull request it watches changes (true by default)",
        ),
    cancelAny: z
        .boolean()
        .describe(
            "Cancel any task: its agent may also cancel tasks it did not start in its write " +
                "projects (false by default)",
        ),
};

const goalFields = {
    title: z.string().min(1).max(TITLE_MAX).describe("What the goal is, in a line"),
    purpose: z
        .string()
        .max(MANAGER_GOAL_MAX)
        .describe("What it should achieve and how to tell it is reached"),
    kind: z
        .enum(GOAL_KINDS)
        .describe("once: a one-off goal, done when reached; ongoing: recurring (the default)"),
    autonomy: z
        .enum(SPACE_AUTONOMY)
        .nullable()
        .describe("How much the agent does alone in this goal; null follows the workspace"),
    merges: z
        .enum(SPACE_MERGES)
        .nullable()
        .describe("What becomes of this goal's ready pull requests; null follows the workspace"),
    notify: z
        .enum(SPACE_NOTIFY)
        .nullable()
        .describe("What the panel notifies of in this goal; null follows the workspace"),
};

// A person's tools: their workspaces (spaces in the API), the goals in them, the chats, cards,
// questions, goal memory and what each goal holds.
export function registerSpaceTools(server: McpServer, call: Call): void {
    server.registerTool(
        "olimp_list_spaces",
        {
            description:
                "List the calling account's workspaces (every one while OLIMP has no accounts). " +
                "A workspace has projects with access, one agent and goals, each with its own " +
                "chat. state is active or paused (a paused one starts nothing). Each comes " +
                "with latest (its " +
                "own chat's latest message with the start of its text), memory (entries of its " +
                "shared memory), agentSlot (0: the first agent answers, else a backup), turn (what " +
                "its agent does now, or null, and in which goal's chat), goalCount, openGoals, " +
                "queued (messages waiting for a turn), pendingCards and openQuestions across its " +
                "chats.",
            inputSchema: {},
        },
        () => call("GET", "/api/spaces"),
    );
    server.registerTool(
        "olimp_create_space",
        {
            description:
                "Create a workspace for the calling account. Its agent answers in the " +
                "workspace's chat and its goals' chats and follows up on its tasks and the pull " +
                "requests it watches; it works only through OLIMP's tools, with no shell or " +
                "files, and never merges, turns automations on or finishes a goal itself. Add " +
                "goals with olimp_create_goal.",
            inputSchema: {
                ...spaceFields,
                instructions: spaceFields.instructions.optional(),
                agent: spaceFields.agent.optional(),
                model: model.optional(),
                effort: effort.optional(),
                login: spaceFields.login.optional(),
                backups: spaceFields.backups.optional(),
                failback: spaceFields.failback.optional(),
                character: spaceFields.character.optional(),
                autonomy: spaceFields.autonomy.optional(),
                notify: spaceFields.notify.optional(),
                merges: spaceFields.merges.optional(),
                followUp: spaceFields.followUp.optional(),
                cancelAny: spaceFields.cancelAny.optional(),
            },
        },
        (args) => call("POST", "/api/spaces", args),
    );
    server.registerTool(
        "olimp_get_space",
        {
            description:
                "Show a workspace with its goals (each with what waits in its chat) and every " +
                "task its agent started or follows, with the goal it is filed under (null: none).",
            inputSchema: { space },
        },
        ({ space }) => call("GET", `/api/spaces/${space}`),
    );
    server.registerTool(
        "olimp_update_space",
        {
            description:
                "Change a workspace: what is left out stays. Another agent, login, name or " +
                "instructions starts new sessions in every chat. state pauses it (running " +
                "tasks finish, nothing new starts, messages are refused) or resumes it " +
                "(active), which leaves a notice in its own chat. agentSlot 0 switches back to " +
                "the first agent.",
            inputSchema: {
                space,
                name: spaceFields.name.optional(),
                instructions: spaceFields.instructions.optional(),
                projects: spaceFields.projects.optional(),
                agent: spaceFields.agent.optional(),
                model: model.nullable().optional(),
                effort: effort.nullable().optional(),
                login: spaceFields.login.optional(),
                backups: spaceFields.backups.optional(),
                failback: spaceFields.failback.optional(),
                character: spaceFields.character.optional(),
                autonomy: spaceFields.autonomy.optional(),
                notify: spaceFields.notify.optional(),
                merges: spaceFields.merges.optional(),
                followUp: spaceFields.followUp.optional(),
                cancelAny: spaceFields.cancelAny.optional(),
                state: z.enum(SPACE_STATES).optional(),
                agentSlot: z
                    .number()
                    .int()
                    .min(0)
                    .max(SPACE_BACKUPS_MAX)
                    .optional()
                    .describe("Which agent answers now: 0 the first, 1 the first backup, …"),
            },
        },
        ({ space, ...rest }) => call("PATCH", `/api/spaces/${space}`, rest),
    );
    server.registerTool(
        "olimp_delete_space",
        {
            description:
                "Delete a workspace with its goals, chats, cards, questions and goal memory; a " +
                "turn at work stops. Its tasks and automations stay.",
            inputSchema: { space },
        },
        ({ space }) => call("DELETE", `/api/spaces/${space}`),
    );
    server.registerTool(
        "olimp_get_space_chat",
        {
            description:
                "Read a workspace's own chat, where its looks at the projects report: messages " +
                "oldest first (role person, manager, answer, event or notice; a notice says a " +
                "turn failed, stopped, was interrupted or found nothing), routes (what became " +
                "of each request of the person's messages on the page: kind, goal with its " +
                "title, task, question, moved), every card and question of the workspace (each " +
                "with the goal it serves, null for none) and turn. before (a message's seq) " +
                "pages back.",
            inputSchema: { space, before, limit },
        },
        ({ space, before, limit }) =>
            call("GET", `/api/spaces/${space}/messages${page(before, limit)}`),
    );
    server.registerTool(
        "olimp_send_space_message",
        {
            description:
                "Say something in a workspace's own chat. OLIMP first sends each request of the " +
                "message where it belongs, at once and without a model: a task starts in the " +
                "open goal it clearly means (its whole title, or every topic word of it), a " +
                "small task without a goal starts as a quick task, bigger work becomes a new " +
                'goal named after it with the request in its chat, and a note for a goal ("for ' +
                "search, also try…\") goes into that goal's chat. Several requests in one " +
                "message are routed one by one. Questions, rules and what concerns a goal as a " +
                "whole go to the workspace's agent, which answers in a turn there; a request " +
                "bigger than one task that shares a word with a goal's title is asked: a " +
                "question in the chat, answered with olimp_answer_space_question. Replies with " +
                "the message and its routes (kind answer, added, task, goal, passed or asked, " +
                "with the goal and task). route false sends it all to the agent.",
            inputSchema: {
                space,
                text: z.string().min(1).max(MANAGER_MESSAGE_MAX),
                route: z
                    .boolean()
                    .optional()
                    .describe("false: no routing, the agent reads it all (true by default)"),
            },
        },
        ({ space, text, route }) =>
            call("POST", `/api/spaces/${space}/messages`, {
                text,
                ...(route !== undefined && { route }),
            }),
    );
    server.registerTool(
        "olimp_say",
        {
            description:
                "Say something with no workspace picked: the calling account's workspace for " +
                "the project (an active one first, then a paused one; among them the one with " +
                "the fewest projects, then the newest) takes the message, or a new workspace " +
                "named after the project is made for it (access write by default), and the " +
                "message is routed there as in olimp_send_space_message. A paused workspace " +
                "holds it unrouted until it is resumed (held: true); one closed before " +
                "workspaces stopped closing (closedAt set) is passed by. Replies with the " +
                "workspace, created and the message with its routes.",
            inputSchema: {
                text: z.string().min(1).max(MANAGER_MESSAGE_MAX),
                repo,
                access: z
                    .enum(["write", "read"])
                    .optional()
                    .describe("A new workspace's access to the project (write by default)"),
            },
        },
        (args) => call("POST", "/api/spaces/say", args),
    );
    server.registerTool(
        "olimp_move_space_route",
        {
            description:
                "Move the task a request of the workspace's chat started: to another open goal " +
                "of the workspace (goal), under no goal (goal null) or into a new goal named " +
                "after the request (newGoal true). The route follows it (moved true). Only a " +
                "route with a task moves.",
            inputSchema: {
                space,
                route,
                goal: id
                    .nullable()
                    .optional()
                    .describe("The open goal to move it to; null: under no goal"),
                newGoal: z.literal(true).optional().describe("Into a new goal instead"),
            },
        },
        ({ space, route, ...rest }) =>
            call("POST", `/api/spaces/${space}/routes/${route}/move`, rest),
    );
    server.registerTool(
        "olimp_stop_space",
        {
            description:
                "Stop the turn the workspace's agent is at, in whichever chat. Messages that " +
                "wait still get their turn. Replies with { stopped: false } when no turn ran.",
            inputSchema: { space },
        },
        ({ space }) => call("POST", `/api/spaces/${space}/stop`),
    );
    server.registerTool(
        "olimp_check_space",
        {
            description:
                "Make the workspace's agent look at its projects now, read-only: it may ask a " +
                "question or say what needs the person, but starts and changes nothing; with " +
                "nothing worth telling, its chat gets a short notice.",
            inputSchema: { space },
        },
        ({ space }) => call("POST", `/api/spaces/${space}/check`),
    );
    server.registerTool(
        "olimp_list_waiting",
        {
            description:
                "What waits for the calling account in all its workspaces at once (the panel's " +
                "For you): items, the cards to decide and the questions to answer, the oldest " +
                "first, each with its workspace and goal (null: the workspace's own chat); " +
                "unread, the chats where the agent or OLIMP wrote since the account last read " +
                "them (olimp_mark_space_seen), with the latest message; and failing, the " +
                "routines that are on and whose latest task or run failed; goals names every goal " +
                "by its title.",
            inputSchema: {},
        },
        () => call("GET", "/api/spaces/waiting"),
    );
    server.registerTool(
        "olimp_list_space_routines",
        {
            description:
                "List a workspace's routines: every automation of its projects that serves no " +
                "other workspace's goal, and those serving its goals, each with goal (the goal " +
                "it serves, null for none: link one with olimp_link_goal_automation), " +
                "pausedWithGoal, nextRunAt, last (its latest task or run: kind, id, status, " +
                "costUsd, error) and week (runs, failed and costUsd over the last seven days). " +
                "Run one now with olimp_run_automation.",
            inputSchema: { space },
        },
        ({ space }) => call("GET", `/api/spaces/${space}/routines`),
    );
    server.registerTool(
        "olimp_mark_space_seen",
        {
            description:
                "Mark a chat of a workspace read up to a message, for the calling account: what " +
                "the agent or OLIMP writes after it counts as unread (seen on the workspace and " +
                "its goals, olimp_list_waiting). The mark only moves forward. Replies with the " +
                "goal and the seq now marked.",
            inputSchema: {
                space,
                goal: goal
                    .nullable()
                    .optional()
                    .describe("The goal's chat; null or left out " + "for the workspace's own"),
                seq: z.number().int().min(0).describe("The seq of the latest message read"),
            },
        },
        ({ space, ...rest }) => call("POST", `/api/spaces/${space}/seen`, rest),
    );
    server.registerTool(
        "olimp_visit_space",
        {
            description:
                "Record that the calling account opens a workspace now. Replies with previous, " +
                "when it opened it before (null the first time): what changed since is what " +
                "is new to it (visitedAt on the workspace).",
            inputSchema: { space },
        },
        ({ space }) => call("POST", `/api/spaces/${space}/visit`),
    );
    for (const [decision, what] of [
        [
            "approve",
            "Approve a card of a workspace: OLIMP reads GitHub again and merges the pull " +
                "request at the head the card names with its method; turns the automation on " +
                "as it was proposed (and files it under the card's goal); marks the goal done " +
                "(which turns its automations off); moves the task to the goal it names (none " +
                "when toGoal is null); splits work off into its own goal (newGoal) or another " +
                "(toGoal); cleans up goals (merges them into toGoal, deletes them, or both); or " +
                "hands work over to the workspace toSpace as a new goal there. A card that went " +
                "stale meanwhile is closed instead (status dismissed, closed says why); a " +
                "refused merge ends failed with GitHub's reason. Replies with the card.",
        ],
        ["reject", "Reject a card of a workspace; its agent learns it in its next turn."],
        [
            "dismiss",
            "Set a card of a workspace aside without deciding; its agent learns it in its next " +
                "turn.",
        ],
    ] as const)
        server.registerTool(
            `olimp_${decision}_space_card`,
            { description: what, inputSchema: { space, card } },
            ({ space, card }) => call("POST", `/api/spaces/${space}/cards/${card}/${decision}`),
        );
    server.registerTool(
        "olimp_answer_space_question",
        {
            description:
                "Answer a question of a workspace's agent with one of its options' labels. A " +
                "question is answered once; the answer starts a turn in the chat it was asked in. " +
                "A question OLIMP asked of where a request goes is carried out by OLIMP: the " +
                "task or goal starts and the request's route shows it.",
            inputSchema: { space, question, answer: z.string().min(1).max(MANAGER_OPTION_MAX) },
        },
        ({ space, question, answer }) =>
            call("POST", `/api/spaces/${space}/questions/${question}/answer`, { answer }),
    );
    server.registerTool(
        "olimp_list_goals",
        {
            description:
                "List a workspace's goals, oldest first, each with its kind (once or ongoing), " +
                "state (open, paused or done) and what waits in its chat. state filters, e.g. " +
                "open,paused.",
            inputSchema: {
                space,
                state: z
                    .string()
                    .regex(new RegExp(`^(${GOAL_STATES.join("|")})(,(${GOAL_STATES.join("|")}))*$`))
                    .optional()
                    .describe("States to list, separated by commas"),
            },
        },
        ({ space, state }) =>
            call("GET", `/api/spaces/${space}/goals${state ? `?state=${state}` : ""}`),
    );
    server.registerTool(
        "olimp_create_goal",
        {
            description:
                "Create an open goal in a workspace: its own chat, where the workspace's agent " +
                "works on it in a session of its own, with a memory, tasks and automations.",
            inputSchema: {
                space,
                ...goalFields,
                purpose: goalFields.purpose.optional(),
                kind: goalFields.kind.optional(),
                autonomy: goalFields.autonomy.optional(),
                merges: goalFields.merges.optional(),
                notify: goalFields.notify.optional(),
            },
        },
        ({ space, ...rest }) => call("POST", `/api/spaces/${space}/goals`, rest),
    );
    server.registerTool(
        "olimp_get_goal",
        {
            description:
                "Show a goal with its tasks (each as it is now), the automations that serve it " +
                "and its memory.",
            inputSchema: { goal },
        },
        ({ goal }) => call("GET", `/api/goals/${goal}`),
    );
    server.registerTool(
        "olimp_update_goal",
        {
            description:
                "Change a goal: what is left out stays; a new title or purpose starts a new " +
                "session in its chat. state open, paused or done (reached); its tasks go on: " +
                "leaving open turns its automations off, and coming back turns them on again only " +
                "with " +
                "resumeAutomations; pausedAutomations names them. Each change leaves a notice " +
                "in the goal's chat.",
            inputSchema: {
                goal,
                title: goalFields.title.optional(),
                purpose: goalFields.purpose.optional(),
                kind: goalFields.kind.optional(),
                autonomy: goalFields.autonomy.optional(),
                merges: goalFields.merges.optional(),
                notify: goalFields.notify.optional(),
                state: z.enum(GOAL_STATES).optional(),
                resumeAutomations: z
                    .boolean()
                    .optional()
                    .describe("Reopening: turn on again the automations its pause turned off"),
            },
        },
        ({ goal, ...rest }) => call("PATCH", `/api/goals/${goal}`, rest),
    );
    server.registerTool(
        "olimp_delete_goal",
        {
            description:
                "Delete a goal with its chat, cards, questions and memory. Its tasks stay in the " +
                "workspace, filed under no goal; its automations stay as they are.",
            inputSchema: { goal },
        },
        ({ goal }) => call("DELETE", `/api/goals/${goal}`),
    );
    server.registerTool(
        "olimp_get_goal_chat",
        {
            description:
                "Read a goal's chat: messages oldest first (as in olimp_get_space_chat), the " +
                "goal's cards and questions, and the workspace's turn. before pages back.",
            inputSchema: { goal, before, limit },
        },
        ({ goal, before, limit }) =>
            call("GET", `/api/goals/${goal}/messages${page(before, limit)}`),
    );
    server.registerTool(
        "olimp_send_goal_message",
        {
            description:
                "Write in a goal's chat; only an open goal takes messages. The workspace's agent " +
                "answers in a turn of the goal's own session.",
            inputSchema: { goal, text: z.string().min(1).max(MANAGER_MESSAGE_MAX) },
        },
        ({ goal, text }) => call("POST", `/api/goals/${goal}/messages`, { text }),
    );
    server.registerTool(
        "olimp_get_space_memory",
        {
            description:
                "A workspace's shared memory: short entries by key that its agent sees at the " +
                "head of every turn in every chat of the workspace, each with who wrote it " +
                "(byAgent). A goal's own memory is olimp_get_goal_memory.",
            inputSchema: { space },
        },
        ({ space }) => call("GET", `/api/spaces/${space}/memory`),
    );
    server.registerTool(
        "olimp_set_space_memory",
        {
            description:
                "Write an entry of a workspace's shared memory, or change the one under the same " +
                "key; a workspace keeps at most 40.",
            inputSchema: { space, key, text: z.string().min(1).max(GOAL_MEMORY_TEXT_MAX) },
        },
        ({ space, key, text }) => call("PUT", `/api/spaces/${space}/memory/${key}`, { text }),
    );
    server.registerTool(
        "olimp_delete_space_memory",
        {
            description: "Drop an entry of a workspace's shared memory.",
            inputSchema: { space, key },
        },
        ({ space, key }) => call("DELETE", `/api/spaces/${space}/memory/${key}`),
    );
    server.registerTool(
        "olimp_get_goal_memory",
        {
            description:
                "A goal's memory: short entries by key that its agent sees at the head of every " +
                "turn in the goal's chat, each with who wrote it (byAgent).",
            inputSchema: { goal },
        },
        ({ goal }) => call("GET", `/api/goals/${goal}/memory`),
    );
    server.registerTool(
        "olimp_set_goal_memory",
        {
            description:
                "Write an entry of a goal's memory, or change the one under the same key; a " +
                "goal keeps at most 40.",
            inputSchema: { goal, key, text: z.string().min(1).max(GOAL_MEMORY_TEXT_MAX) },
        },
        ({ goal, key, text }) => call("PUT", `/api/goals/${goal}/memory/${key}`, { text }),
    );
    server.registerTool(
        "olimp_delete_goal_memory",
        {
            description: "Drop an entry of a goal's memory.",
            inputSchema: { goal, key },
        },
        ({ goal, key }) => call("DELETE", `/api/goals/${goal}/memory/${key}`),
    );
    server.registerTool(
        "olimp_file_goal_task",
        {
            description:
                "File a task of one of the workspace's projects under an open goal (409 " +
                "goal.notOpen otherwise); the workspace's agent follows it from then on. A task " +
                "it followed already moves there from another goal or from none, and the agent " +
                "hears of the move in that goal's chat.",
            inputSchema: { goal, task },
        },
        ({ goal, task }) => call("PUT", `/api/goals/${goal}/tasks/${task}`),
    );
    server.registerTool(
        "olimp_unfile_goal_task",
        {
            description:
                "Take a task out of a goal; the workspace's agent still follows it, under no goal.",
            inputSchema: { goal, task },
        },
        ({ goal, task }) => call("DELETE", `/api/goals/${goal}/tasks/${task}`),
    );
    server.registerTool(
        "olimp_link_goal_automation",
        {
            description:
                "Let an automation of one of the workspace's projects serve a goal (moving it " +
                "from another goal of the workspace): pausing the goal turns it off.",
            inputSchema: { goal, automation },
        },
        ({ goal, automation }) => call("PUT", `/api/goals/${goal}/automations/${automation}`),
    );
    server.registerTool(
        "olimp_unlink_goal_automation",
        {
            description: "Stop an automation serving a goal; the automation stays as it is.",
            inputSchema: { goal, automation },
        },
        ({ goal, automation }) => call("DELETE", `/api/goals/${goal}/automations/${automation}`),
    );
}
