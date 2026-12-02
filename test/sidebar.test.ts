import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_SIDEBAR_PREFS,
  organizeSidebar,
  resolveSectionOrder,
  sidebarPreferencesFromUi,
  type SidebarThread,
} from "../src/sidebar.ts";

function thread(overrides: Partial<SidebarThread> & { id: string }): SidebarThread {
  return {
    title: overrides.id,
    projectId: "proj_personal",
    projectName: "Personal",
    projectKind: "personal",
    sectionId: null,
    hostId: null,
    pinnedAt: null,
    pinSortKey: null,
    active: false,
    createdAt: 100,
    updatedAt: 100,
    latestAttentionAt: 100,
    ...overrides,
  };
}

test("organizeSidebar follows BB manualSectionOrder, puts Pinned first, places Threads in order and skips hidden groups", () => {
  const groups = organizeSidebar({
    sections: [
      { id: "sec_personal", name: "Personal" },
      { id: "sec_chat", name: "chat-store" },
      { id: "sec_dev", name: "dev-improvements" },
      { id: "sec_hidden", name: "Hidden" },
    ],
    projects: [{ id: "proj_personal", name: "Personal", kind: "personal" }],
    preferences: {
      ...DEFAULT_SIDEBAR_PREFS,
      manualSectionOrder: [
        "pinned",
        "section:sec_deleted",
        "section:sec_chat",
        "section:sec_dev",
        "threads",
        "section:sec_personal",
        "section:sec_hidden",
      ],
      hiddenGroups: ["section:sec_hidden"],
      collapsedThreadSections: ["chronological::sec_personal"],
    },
    threads: [
      thread({ id: "t_pin_2", pinnedAt: 50, pinSortKey: "b", sectionId: "sec_chat" }),
      thread({ id: "t_pin_1", pinnedAt: 10, pinSortKey: "a", sectionId: "sec_dev" }),
      thread({ id: "t_chat_idle_old", sectionId: "sec_chat", latestAttentionAt: 100 }),
      thread({ id: "t_chat_idle_new", sectionId: "sec_chat", latestAttentionAt: 200 }),
      thread({ id: "t_chat_active", sectionId: "sec_chat", active: true, latestAttentionAt: 50, createdAt: 90 }),
      thread({ id: "t_dev", sectionId: "sec_dev" }),
      thread({ id: "t_loose", sectionId: null }),
      thread({ id: "t_personal", sectionId: "sec_personal" }),
      thread({ id: "t_hidden", sectionId: "sec_hidden" }),
    ],
  });

  assert.deepEqual(
    groups.map((group) => ({ id: group.id, name: group.name, collapsed: group.collapsed, ids: group.threads.map((item) => item.id) })),
    [
      { id: "pinned", name: "Pinned", collapsed: false, ids: ["t_pin_1", "t_pin_2"] },
      { id: "section:sec_chat", name: "chat-store", collapsed: false, ids: ["t_chat_active", "t_chat_idle_new", "t_chat_idle_old"] },
      { id: "section:sec_dev", name: "dev-improvements", collapsed: false, ids: ["t_dev"] },
      { id: "threads", name: "Threads", collapsed: false, ids: ["t_loose"] },
      { id: "section:sec_personal", name: "Personal", collapsed: true, ids: ["t_personal"] },
    ],
  );
});

test("organizeSidebar supports project mode, alphabetical sort and reversed sort direction", () => {
  const groups = organizeSidebar({
    sections: [],
    projects: [
      { id: "proj_personal", name: "Personal", kind: "personal" },
      { id: "proj_a", name: "Alpha", kind: "standard" },
      { id: "proj_b", name: "Beta", kind: "standard" },
    ],
    preferences: {
      ...DEFAULT_SIDEBAR_PREFS,
      organizationMode: "project",
      chronologicalSort: "alpha",
      sortDirection: "descending",
      sectionOrder: ["pinned", "project:proj_b", "project:proj_a", "threads"],
      collapsedSections: ["threads"],
    },
    threads: [
      thread({ id: "t1", title: "Apple", projectId: "proj_b", projectName: "Beta", projectKind: "standard" }),
      thread({ id: "t2", title: "Zebra", projectId: "proj_b", projectName: "Beta", projectKind: "standard" }),
      thread({ id: "t3", title: "Loose", projectId: "proj_personal", projectName: "Personal", projectKind: "personal" }),
    ],
  });

  assert.deepEqual(
    groups.map((group) => ({ id: group.id, name: group.name, collapsed: group.collapsed, titles: group.threads.map((item) => item.title) })),
    [
      { id: "project:proj_b", name: "Beta", collapsed: false, titles: ["Zebra", "Apple"] },
      { id: "threads", name: "Threads", collapsed: true, titles: ["Loose"] },
    ],
  );
});

test("resolveSectionOrder expands legacy anchors and appends new sections before Threads", () => {
  assert.deepEqual(
    resolveSectionOrder({
      storedOrder: ["pinned", "sections", "threads"],
      entitySectionIds: ["section:a", "section:b"],
      legacyEntityAnchor: "sections",
      hasPinnedSection: true,
      hasThreadsSection: true,
    }),
    ["pinned", "section:a", "section:b", "threads"],
  );
  assert.deepEqual(
    resolveSectionOrder({
      storedOrder: ["pinned", "section:b", "threads"],
      entitySectionIds: ["section:a", "section:b"],
      legacyEntityAnchor: "sections",
      hasPinnedSection: true,
      hasThreadsSection: true,
    }),
    ["pinned", "section:b", "section:a", "threads"],
  );
});

test("sidebarPreferencesFromUi maps legacy sidebar.* keys and ignores invalid values", () => {
  const prefs = sidebarPreferencesFromUi({
    "sidebar.organizationMode": { value: "project" },
    "sidebar.chronologicalSort": { value: "created" },
    "sidebar.sortDirection": { value: "ascending" },
    "sidebar.manualSectionOrder": { value: ["pinned", "section:sec_1", "threads"] },
    "sidebar.hiddenGroups": { value: ["threads"] },
    "sidebar.collapsedThreadSections": { value: ["sec_1"] },
  });
  assert.equal(prefs.organizationMode, "project");
  assert.equal(prefs.chronologicalSort, "created");
  assert.equal(prefs.sortDirection, "ascending");
  assert.deepEqual(prefs.manualSectionOrder, ["pinned", "section:sec_1", "threads"]);
  assert.deepEqual(prefs.hiddenGroups, ["threads"]);
  assert.deepEqual(prefs.collapsedThreadSections, ["sec_1"]);
});
