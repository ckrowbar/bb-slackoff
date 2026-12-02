import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { ACTION } from "../src/blocks/common.ts";
import { HOME_MAX_BLOCKS, buildHomeView, buildNewThreadModal, linkedTitle, type HomeSection } from "../src/blocks/home.ts";
import { buildQuestionCard } from "../src/blocks/interaction-cards.ts";
import { buildThreadCard, type ThreadCardState } from "../src/blocks/thread-card.ts";
import { createAppUrl, SLACK_MANIFEST } from "../src/manifest.ts";

const base: ThreadCardState = {
  threadId: "thr_1",
  title: "x".repeat(400),
  projectName: "parser",
  status: "working",
  activity: "Running command · `npm test`",
  model: { id: "a", name: "Opus" },
  effort: "high",
  models: Array.from({ length: 150 }, (_, index) => ({ id: `m${index % 120}`, name: `Model ${index}` })),
  efforts: ["low", "high"],
  sections: Array.from({ length: 120 }, (_, index) => ({ id: `sec_${index}`, name: `Section ${index}` })),
  sectionId: "sec_3",
  progress: {
    startedAt: 0,
    now: 75_000,
    steps: Array.from({ length: 30 }, (_, index) => ({ id: `s${index}`, label: "y".repeat(300), state: "done" as const })),
    plan: Array.from({ length: 20 }, (_, index) => ({ step: `Step ${index}`, status: "pending" as const })),
    update: "z".repeat(5_000),
    showSteps: true,
  },
  mirrored: true,
};

/** Every limit Slack enforces on the elements we use. */
function assertWithinLimits(blocks: unknown[], maxBlocks = 50): void {
  assert.ok(blocks.length <= maxBlocks, `at most ${maxBlocks} blocks (got ${blocks.length})`);
  const viewActionIds = new Set<string>();
  const checkActionId = (id: string) => {
    assert.ok(id.length > 0 && id.length <= 255, "valid action_id length");
    assert.equal(viewActionIds.has(id), false, `unique action_id: ${id}`);
    viewActionIds.add(id);
  };
  for (const block of blocks as Record<string, any>[]) {
    if (block.type === "header") {
      assert.ok(block.text.text.length <= 150, "header ≤150");
      assert.equal(block.text.emoji, true, "header enables emoji");
    }
    if (block.type === "section") {
      if (block.text) assert.ok(block.text.text.length <= 3_000, "section ≤3000");
      if (block.accessory?.type === "button") {
        checkActionId(block.accessory.action_id);
        assert.ok(block.accessory.text.text.length <= 75, "accessory button ≤75");
        assert.ok((block.accessory.value ?? "").length <= 2_000, "accessory button value ≤2000");
      }
    }
    if (block.type === "context") {
      assert.ok(block.elements.length <= 10);
      for (const element of block.elements) assert.ok(element.text.length <= 3_000);
    }
    if (block.type === "actions") {
      assert.ok(block.elements.length <= 25, "≤25 elements per actions block");
      const ids = block.elements.map((element: { action_id: string }) => element.action_id);
      assert.equal(new Set(ids).size, ids.length, "unique action ids");
      for (const element of block.elements) {
        checkActionId(element.action_id);
        if (element.type === "button") assert.ok(element.text.text.length <= 75 && (element.value ?? "").length <= 2_000);
        if (element.type === "static_select") {
          assert.ok(element.options.length <= 100);
          assert.equal(new Set(element.options.map((option: { value: string }) => option.value)).size, element.options.length, "unique option values");
          for (const option of element.options) assert.ok(option.text.text.length <= 75);
        }
        if (element.type === "overflow") assert.ok(element.options.length >= 1 && element.options.length <= 5);
      }
    }
  }
}

test("the status card stays within Slack's limits under extreme input", () => {
  const card = buildThreadCard(base);
  assertWithinLimits(card.blocks);
  assert.match(JSON.stringify(card.blocks), /1m 15s · 30 steps/);
  assert.ok(card.text.length < 200);
});

test("the status card hides live controls once archived and collapses when not mirrored", () => {
  const archived = buildThreadCard({ ...base, status: "archived" });
  assert.doesNotMatch(JSON.stringify(archived.blocks), /slackoff_model|slackoff_stop/);
  const closed = buildThreadCard({ ...base, mirrored: false });
  assert.match(JSON.stringify(closed.blocks), /Resume mirroring/);
  assertWithinLimits(closed.blocks);
});

test("question and home views stay within limits", () => {
  const options = Array.from({ length: 5 }, (_, index) => ({ label: "o".repeat(200), value: `v${index}` }));
  const card = buildQuestionCard({
    threadId: "thr_1",
    threadTitle: "t",
    interactionId: "i",
    questions: [{ id: "q", prompt: "p".repeat(10_000), multiSelect: false, allowFreeText: true, options }],
  });
  assertWithinLimits(card.blocks);

  const manySections: HomeSection[] = Array.from({ length: 20 }, (_, sectionIndex) => ({
    id: `section:sec_${sectionIndex}`,
    name: `Section ${sectionIndex}`,
    threads: Array.from({ length: 15 }, (_, threadIndex) => ({
      threadId: `thr_${sectionIndex}_${threadIndex}`,
      title: `🧶 ${"t".repeat(300)}`,
      projectName: "Personal",
      status: threadIndex === 0 ? ("working" as const) : ("idle" as const),
      mirrored: threadIndex % 2 === 0,
      permalink: threadIndex % 2 === 0 ? `https://slack.test/p/${sectionIndex}/${threadIndex}` : undefined,
    })),
  }));
  const home = buildHomeView({ sections: manySections, notice: "Started" });
  assertWithinLimits(home.blocks, HOME_MAX_BLOCKS);
  assert.match(JSON.stringify(home.blocks), /\+\d+ more/);

  // Even 120 sections stay inside Slack's 100-block Home limit.
  const hugeSections: HomeSection[] = Array.from({ length: 120 }, (_, index) => ({
    id: `section:sec_${index}`,
    name: `Section ${index}`,
    threads: [{ threadId: `thr_${index}`, title: `Thread ${index}`, projectName: "p", status: "idle" as const, mirrored: false }],
  }));
  const hugeHome = buildHomeView({ sections: hugeSections });
  assertWithinLimits(hugeHome.blocks, HOME_MAX_BLOCKS);
  assert.match(JSON.stringify(hugeHome.blocks), /more sections in BB/);

  const modal = buildNewThreadModal({ projects: [{ id: "p", name: "n".repeat(200) }], projectId: "p", prompt: "x".repeat(9_000) });
  assert.ok(modal.title.text.length <= 24);
});

test("App Home shows sections, caps rows with +N more, respects collapsed groups, links mirrored titles and offers Mirror", () => {
  const home = buildHomeView({
    maxRowsPerSection: 2,
    sections: [
      {
        id: "pinned",
        name: "Pinned",
        threads: [
          { threadId: "thr_pin", title: "🧶 slack-storage-cross-dc", projectName: "Personal", status: "working", activity: "Running tests", mirrored: true, permalink: "https://slack.test/pin" },
        ],
      },
      {
        id: "section:sec_work",
        name: "chat-store",
        threads: [
          { threadId: "thr_a", title: "Alpha | beta", projectName: "dd-source", status: "working", mirrored: false },
          { threadId: "thr_b", title: "Beta", projectName: "dd-source", status: "done", mirrored: true, permalink: "https://slack.test/b" },
          { threadId: "thr_c", title: "Gamma", projectName: "dd-source", status: "idle", mirrored: false },
        ],
      },
      {
        id: "section:sec_collapsed",
        name: "Personal",
        collapsed: true,
        threads: [{ threadId: "thr_col", title: "Hidden row", projectName: "Personal", status: "working", mirrored: false }],
      },
    ],
  });
  assertWithinLimits(home.blocks, HOME_MAX_BLOCKS);

  const text = JSON.stringify(home.blocks);
  assert.match(text, /New thread/);
  assert.match(text, /Mirror a thread/);
  assert.match(text, /🔵 3 running/);
  const blocks = home.blocks as Record<string, any>[];
  const headerIndex = (name: string) => blocks.findIndex((block) => block.type === "header" && block.text.text === name);
  assert.equal(blocks[headerIndex("Pinned") + 1]?.elements[0].text, "1 thread · 🔵 1 running");
  assert.equal(blocks[headerIndex("chat-store") + 1]?.elements[0].text, "3 threads · 🔵 1 running");
  assert.match(text, /_\+1 more_/);
  assert.match(text, /▸ \*Personal\* · 1 thread · 🔵 1 running · collapsed in BB/);
  assert.doesNotMatch(text, /Hidden row/);
  assert.doesNotMatch(text, /Gamma/);

  const rows = blocks.filter((block) => block.type === "section" && block.text.text.includes("\n"));
  assert.equal(rows.length, 3);
  // Slack's phone app draws no emoji inside link text, so the emoji sits outside the link.
  assert.match(rows[0]?.text.text, /^🧶 \*<https:\/\/slack\.test\/pin\|slack-storage-cross-dc>\*\n/);
  assert.equal(rows[0]?.accessory, undefined);
  assert.match(rows[0]?.text.text, /\*🔵 Working · Running tests\*/);
  assert.equal(rows[1]?.accessory.text.text, "Mirror");
  assert.equal(rows[1]?.accessory.value, "thr_a");
  assert.ok(rows[1]?.accessory.action_id.startsWith(`${ACTION.mirror}:`));
  assert.match(rows[1]?.text.text, /\*🔵 Working\*/);
  assert.match(rows[2]?.text.text, /^\*<https:\/\/slack\.test\/b\|Beta>\*/);
  assert.equal(rows[2]?.accessory, undefined);
});

test("linkedTitle keeps emoji outside Slack links", () => {
  const cases: [string, string][] = [
    ["aletheia", "*<U|aletheia>*"],
    ["🧶 aletheia", "🧶 *<U|aletheia>*"],
    ["Fix 🐛 in parser", "*<U|Fix>* 🐛 *<U|in parser>*"],
    ["🇨🇦 trip ✅", "🇨🇦 *<U|trip>* ✅"],
    ["a | b 1️⃣", "*<U|a ¦ b>* 1️⃣"],
    ["👩‍💻", "*<U|👩‍💻>*"],
  ];
  for (const [title, expected] of cases) assert.equal(linkedTitle(title, "U"), expected, title);
});

test("status card preserves emoji titles and grapheme-safe truncation", () => {
  const card = buildThreadCard({ ...base, title: `🧶 ${"a".repeat(145)}🧶 tail` });
  assertWithinLimits(card.blocks);
  const header = card.blocks[0] as { type: string; text: { text: string; emoji?: boolean } };
  assert.equal(header.type, "header");
  assert.equal(header.text.emoji, true);
  assert.ok(header.text.text.startsWith("🧶 "));
  assert.equal(Buffer.from(header.text.text, "utf8").toString("utf8"), header.text.text);
});

test("slack-manifest.json matches the manifest the setup link uses", () => {
  const file = JSON.parse(readFileSync(new URL("../slack-manifest.json", import.meta.url), "utf8"));
  assert.deepEqual(file, SLACK_MANIFEST);
  const url = new URL(createAppUrl());
  assert.equal(url.searchParams.get("new_app"), "1");
  assert.deepEqual(JSON.parse(url.searchParams.get("manifest_json") ?? "{}"), SLACK_MANIFEST);
});
