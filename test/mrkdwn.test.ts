import assert from "node:assert/strict";
import { test } from "node:test";

import { mrkdwnToMarkdown, slackMessageToMarkdown, toMrkdwnFallback, truncate } from "../src/format/mrkdwn.ts";
import { Outbox } from "../src/slack/outbox.ts";
import { FakeSlack } from "./helpers.ts";

test("the mrkdwn fallback keeps card controls", () => {
  const actions = { type: "actions" as const, elements: [{ type: "button" as const, action_id: "a", text: { type: "plain_text" as const, text: "Go" } }] };
  const fallback = toMrkdwnFallback({
    text: "t",
    blocks: [{ type: "rich_text", elements: [{ type: "rich_text_section", elements: [{ type: "text", text: "a < b", style: { bold: true } }] }] }, actions],
  });
  assert.deepEqual(fallback.blocks, [{ type: "section", text: { type: "mrkdwn", text: "*a &lt; b*" } }, actions]);
});

test("Slack links and entities become Markdown", () => {
  assert.equal(mrkdwnToMarkdown("see <https://x.dev|docs>, <https://y.dev> &amp; <@U1> <!here>"), "see [docs](https://x.dev), https://y.dev & <@U1> @here");
});

test("truncate never splits surrogate pairs, variation selectors, flags or ZWJ emoji", () => {
  const cases: Array<[string, number, string]> = [
    ["🧶abc", 2, "…"],
    ["🧶abc", 3, "🧶…"],
    ["a🧶bc", 3, "a…"],
    ["a🧶bc", 4, "a🧶…"],
    ["a🗄️bc", 4, "a…"],
    ["a🗄️bc", 5, "a🗄️…"],
    ["a⏸️bc", 3, "a…"],
    ["a⏸️bc", 4, "a⏸️…"],
    ["hi🇨🇦!!", 5, "hi…"],
    ["hi🇨🇦!!", 7, "hi🇨🇦…"],
    ["a👨‍👩‍👧‍👦bc", 8, "a…"],
    ["a👨‍👩‍👧‍👦bc", 13, "a👨‍👩‍👧‍👦…"],
    ["hello", 0, ""],
    ["hello", 1, "…"],
    ["🧶", 2, "🧶"],
  ];
  for (const [input, max, expected] of cases) {
    const out = truncate(input, max);
    assert.equal(out, expected, `truncate(${JSON.stringify(input)}, ${max})`);
    assert.ok(out.length <= max, `length ${out.length} <= ${max}`);
    assert.equal(Buffer.from(out, "utf8").toString("utf8"), out, "no lone surrogates");
  }
});

test("slackMessageToMarkdown keeps Unicode, skin tones, custom emoji and preformatted emoji", () => {
  const md = slackMessageToMarkdown("fallback", [
    {
      type: "rich_text",
      elements: [
        {
          type: "rich_text_section",
          elements: [
            { type: "emoji", name: "yarn", unicode: "1f9f6" },
            { type: "text", text: " " },
            { type: "emoji", name: "wave", unicode: "1f44b", skin_tone: 4 },
            { type: "text", text: " " },
            { type: "emoji", name: "wave", unicode: "1f44b-1f3fd", skin_tone: 4 },
            { type: "text", text: " " },
            { type: "emoji", name: "dd_parrot" },
            { type: "text", text: " " },
            { type: "emoji", name: "raised_hands", skin_tone: 3 },
          ],
        },
        {
          type: "rich_text_preformatted",
          elements: [{ type: "emoji", name: "white_check_mark", unicode: "2705" }, { type: "text", text: " ok" }],
        },
      ],
    },
  ]);
  assert.equal(md, "🧶 👋🏽 👋🏽 :dd_parrot: :raised_hands::skin-tone-3:\n```\n✅ ok\n```");
});

test("toMrkdwnFallback preserves emoji shortcodes and skin tones", () => {
  const fallback = toMrkdwnFallback({
    text: "t",
    blocks: [
      {
        type: "rich_text",
        elements: [
          {
            type: "rich_text_section",
            elements: [
              { type: "emoji", name: "white_check_mark" },
              { type: "text", text: " " },
              { type: "emoji", name: "wave", skin_tone: 3 },
            ],
          },
        ],
      },
    ],
  });
  assert.deepEqual(fallback.blocks, [{ type: "section", text: { type: "mrkdwn", text: ":white_check_mark: :wave::skin-tone-3:" } }]);
});

test("Outbox logs reaction failures once and ignores idempotent errors", async () => {
  const slack = new FakeSlack();
  const logs: string[] = [];
  const log = { info: (m: string) => logs.push(m), warn: (m: string) => logs.push(m), error: (m: string) => logs.push(m) };
  const outbox = new Outbox(slack, log);

  slack.reject = (method, body) => {
    if (method === "reactions.add" && body.name === "already") return "already_reacted";
    if (method === "reactions.remove" && body.name === "missing") return "no_reaction";
    if (method === "reactions.add" && body.name === "bogus") return "invalid_name";
    return undefined;
  };
  await outbox.react("D1", "1.0", "already");
  await outbox.unreact("D1", "1.0", "missing");
  await outbox.react("D1", "1.0", "bogus");
  await outbox.react("D1", "2.0", "bogus");
  assert.deepEqual(logs, ["could not add reaction :bogus: (invalid_name)"]);
});
