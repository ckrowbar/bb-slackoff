// App Home and the start/mirror modals.
import { escapeMrkdwn, truncate } from "../format/mrkdwn.ts";
import type { HomeView, KnownBlock, ModalView } from "../slack/types.ts";
import { ACTION, NO_SECTION, VIEW, button, context, isLive, option, plain, section, select, statusText, type CardStatus } from "./common.ts";

export const NEW_THREAD_FIELDS = {
  projectBlock: "project",
  projectInput: "project_input",
  sectionBlock: "section",
  sectionInput: "section_input",
  promptBlock: "prompt",
  promptInput: "prompt_input",
} as const;

export const MIRROR_FIELDS = { block: "thread", input: "thread_input" } as const;

export const HOME_MAX_BLOCKS = 100;
export const HOME_MAX_ROWS_PER_SECTION = 10;
/** Blocks each expanded section spends before its rows: a header and a count line. */
const SECTION_HEADING_BLOCKS = 2;
const GRAPHEMES = new Intl.Segmenter("en", { granularity: "grapheme" });
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u;

export interface HomeThread {
  threadId: string;
  title: string;
  projectName: string;
  status: CardStatus;
  activity?: string | undefined;
  mirrored: boolean;
  permalink?: string | undefined;
}

export interface HomeSection {
  id: string;
  name: string;
  collapsed?: boolean | undefined;
  threads: readonly HomeThread[];
}

export function buildHomeView(input: { sections: readonly HomeSection[]; notice?: string | undefined; maxRowsPerSection?: number }): HomeView {
  const sections = input.sections.filter((group) => group.threads.length > 0);
  const allThreads = sections.flatMap((group) => group.threads);
  const liveCount = allThreads.filter((thread) => isLive(thread.status)).length;
  const mirroredCount = allThreads.filter((thread) => thread.mirrored).length;

  const blocks: KnownBlock[] = [
    { type: "header", text: plain("Slackoff", 150) },
    section("Send me a message to start a BB thread. Reply in a thread to talk to its agent."),
    {
      type: "actions",
      elements: [button(ACTION.newThread, "New thread", "home", "primary"), button(ACTION.mirrorThread, "Mirror a thread", "home")],
    },
  ];
  if (input.notice) blocks.push(context(escapeMrkdwn(input.notice)));
  if (allThreads.length > 0) {
    const parts = [`${allThreads.length} thread${allThreads.length === 1 ? "" : "s"}`];
    if (liveCount > 0) parts.push(`🔵 ${liveCount} running`);
    if (mirroredCount > 0) parts.push(`${mirroredCount} mirrored`);
    blocks.push(context(parts.join(" · ")));
  }
  blocks.push({ type: "divider" });

  if (sections.length === 0) {
    blocks.push(context("No active threads in BB yet."));
    return { type: "home", blocks };
  }

  // Fit every section fairly within Slack's 100-block limit by shrinking the per-section cap if needed.
  const budget = HOME_MAX_BLOCKS - blocks.length;
  let rowCap = Math.max(1, input.maxRowsPerSection ?? HOME_MAX_ROWS_PER_SECTION);
  while (rowCap > 1 && totalSectionBlocks(sections, rowCap) > budget) rowCap -= 1;

  let rowIndex = 0;
  for (let index = 0; index < sections.length; index += 1) {
    const group = sections[index]!;
    const remainingSections = sections.length - index;
    const reserve = remainingSections > 1 ? 1 : 0;
    const space = HOME_MAX_BLOCKS - blocks.length - reserve;
    const groupLive = group.threads.filter((thread) => isLive(thread.status)).length;

    if (group.collapsed) {
      const headingName = escapeMrkdwn(truncate(group.name, 120));
      if (space < 1) {
        blocks.push(context(`_+${remainingSections} more section${remainingSections === 1 ? "" : "s"} in BB_`));
        break;
      }
      blocks.push(context(`▸ *${headingName}* · ${countLine(group.threads.length, groupLive)} · collapsed in BB`));
      continue;
    }

    if (space < 3) {
      blocks.push(context(`_+${remainingSections} more section${remainingSections === 1 ? "" : "s"} in BB_`));
      break;
    }

    // A header and a count line per section, so names stand apart from rows and counts read as words.
    blocks.push({ type: "header", text: plain(group.name, 150) }, context(countLine(group.threads.length, groupLive)));

    const allFit = group.threads.length <= rowCap && SECTION_HEADING_BLOCKS + group.threads.length <= space;
    const shown = allFit ? group.threads.length : Math.max(0, Math.min(rowCap, space - SECTION_HEADING_BLOCKS - 1, group.threads.length - 1));
    for (let offset = 0; offset < shown; offset += 1) {
      blocks.push(homeThreadRow(group.threads[offset]!, rowIndex));
      rowIndex += 1;
    }
    const hidden = group.threads.length - shown;
    if (hidden > 0) blocks.push(context(`_+${hidden} more_`));
  }

  return { type: "home", blocks };
}

function totalSectionBlocks(sections: readonly HomeSection[], rowCap: number): number {
  let total = 0;
  for (const group of sections) {
    if (group.collapsed) {
      total += 1;
    } else {
      const shown = Math.min(group.threads.length, rowCap);
      total += SECTION_HEADING_BLOCKS + shown + (group.threads.length > shown ? 1 : 0);
    }
  }
  return total;
}

function countLine(total: number, live: number): string {
  const parts = [`${total} thread${total === 1 ? "" : "s"}`];
  if (live > 0) parts.push(`🔵 ${live} running`);
  return parts.join(" · ");
}

function homeThreadRow(thread: HomeThread, index: number): KnownBlock {
  const safeTitle = escapeMrkdwn(truncate(thread.title, 150));
  const title = thread.mirrored && thread.permalink ? linkedTitle(safeTitle, thread.permalink) : `*${safeTitle}*`;
  const status = escapeMrkdwn(truncate(statusText(thread.status, thread.activity), 200));
  const statusLine = isLive(thread.status) ? `*${status}*` : status;
  const detail = thread.projectName ? `${statusLine} · ${escapeMrkdwn(thread.projectName)}` : statusLine;
  // Mirrored rows open from the title link; the others offer to mirror.
  return {
    type: "section",
    text: { type: "mrkdwn", text: truncate(`${title}\n${detail}`, 3_000) },
    ...(thread.mirrored ? {} : { accessory: button(`${ACTION.mirror}:${index}`, "Mirror", thread.threadId) }),
  };
}

/**
 * A bold link to the thread. Slack's phone app draws no emoji inside link
 * text, so emoji stay outside the link and the words around them are linked.
 */
export function linkedTitle(title: string, url: string): string {
  const link = (text: string) => `*<${url}|${text.replaceAll("|", "¦")}>*`;
  let out = "";
  let words = "";
  let linked = false;
  const flush = () => {
    const [, lead = "", core = "", trail = ""] = /^(\s*)(.*?)(\s*)$/su.exec(words) ?? [];
    out += lead + (core ? link(core) : "") + trail;
    if (core) linked = true;
    words = "";
  };
  for (const { segment } of GRAPHEMES.segment(title)) {
    if (EMOJI.test(segment)) {
      flush();
      out += segment;
    } else {
      words += segment;
    }
  }
  flush();
  return linked ? out : link(title);
}

/** Shown at once while the real form loads, so Slack's 3-second window to open a form is never missed. */
export function buildLoadingModal(title: string): ModalView {
  return { type: "modal", callback_id: "slackoff_loading", title: plain(title, 24), close: plain("Cancel", 24), blocks: [context("Loading…")] };
}

/**
 * Asks which project a DM-started thread should run in. Buttons need no
 * form, so one tap works on a phone; "Other…" opens the full picker.
 */
export function buildProjectChooser(input: {
  projects: readonly { id: string; name: string }[];
  origin: string;
  more: boolean;
  sections: readonly { id: string; name: string }[];
  sectionId: string | null;
}): { text: string; blocks: KnownBlock[] } {
  const buttons = input.projects.map((project, index) => button(`${ACTION.pickProject}:${index}`, project.name, `${input.origin}|${project.id}`, index === 0 ? "primary" : undefined));
  if (input.more) buttons.push(button(ACTION.newThread, "Other…", input.origin));
  const blocks: KnownBlock[] = [section("Which project should this run in?")];
  const sections = sectionSelect(ACTION.pickSection, input.sections, input.sectionId);
  // Pick the sidebar section first; tapping a project starts the thread.
  if (sections) blocks.push({ type: "actions", block_id: `origin:${input.origin}`, elements: [sections] });
  blocks.push({ type: "actions", elements: buttons.slice(0, 25) });
  blocks.push(context("Set a default project in Slackoff's settings to skip this."));
  return { text: "Which project should this thread run in?", blocks };
}

/** "Section" picker over BB's sidebar sections, with a "No section" choice. */
export function sectionSelect(actionId: string, sections: readonly { id: string; name: string }[], current: string | null) {
  if (sections.length === 0) return undefined;
  return select(actionId, "Section", [option("No section", NO_SECTION), ...sections.map((candidate) => option(candidate.name, candidate.id))], current ?? NO_SECTION);
}

export function buildNewThreadModal(input: {
  projects: readonly { id: string; name: string }[];
  projectId: string | undefined;
  sections?: readonly { id: string; name: string }[];
  sectionId?: string | null;
  prompt?: string;
  /** "channel|ts" of the DM to thread under, when started from a message. */
  origin?: string;
}): ModalView {
  const options = input.projects.slice(0, 100).map((project) => option(project.name, project.id));
  const initial = options.find((candidate) => candidate.value === input.projectId);
  return {
    type: "modal",
    callback_id: VIEW.newThread,
    ...(input.origin ? { private_metadata: input.origin } : {}),
    title: plain("New BB thread", 24),
    submit: plain("Start", 24),
    close: plain("Cancel", 24),
    blocks: [
      {
        type: "input",
        block_id: NEW_THREAD_FIELDS.projectBlock,
        label: plain("Project"),
        element: {
          type: "static_select",
          action_id: NEW_THREAD_FIELDS.projectInput,
          placeholder: plain("Choose a project"),
          options,
          ...(initial ? { initial_option: initial } : {}),
        },
      },
      ...sectionInput(input.sections ?? [], input.sectionId ?? null),
      {
        type: "input",
        block_id: NEW_THREAD_FIELDS.promptBlock,
        label: plain("What should the agent do?"),
        element: {
          type: "plain_text_input",
          action_id: NEW_THREAD_FIELDS.promptInput,
          multiline: true,
          ...(input.prompt ? { initial_value: truncate(input.prompt, 3_000) } : {}),
        },
      },
    ],
  };
}

function sectionInput(sections: readonly { id: string; name: string }[], current: string | null): KnownBlock[] {
  const element = sectionSelect(NEW_THREAD_FIELDS.sectionInput, sections, current);
  if (!element) return [];
  return [{ type: "input", block_id: NEW_THREAD_FIELDS.sectionBlock, label: plain("Sidebar section"), optional: true, element }];
}

export function buildMirrorModal(threads: readonly { id: string; title: string; projectName: string }[]): ModalView {
  if (threads.length === 0) {
    return {
      type: "modal",
      callback_id: VIEW.mirror,
      title: plain("Mirror a thread", 24),
      close: plain("Close", 24),
      blocks: [section("Every recent BB thread is already mirrored.")],
    };
  }
  return {
    type: "modal",
    callback_id: VIEW.mirror,
    title: plain("Mirror a thread", 24),
    submit: plain("Mirror", 24),
    close: plain("Cancel", 24),
    blocks: [
      {
        type: "input",
        block_id: MIRROR_FIELDS.block,
        label: plain("BB thread"),
        element: {
          type: "static_select",
          action_id: MIRROR_FIELDS.input,
          placeholder: plain("Choose a thread"),
          options: threads.slice(0, 100).map((thread) => option(`${thread.title} · ${thread.projectName}`, thread.id)),
        },
      },
    ],
  };
}
