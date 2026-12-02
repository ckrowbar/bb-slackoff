// BB sidebar layout: preference parsing, section ordering, pinning and sorting.
//
// Matches the built-in `thread-list` plugin so Slack App Home shows the same
// groups and order the user sees in BB's sidebar.
import { z } from "zod";

export const ORGANIZATION_MODES = ["chronological", "project", "machine"] as const;
export type OrganizationMode = (typeof ORGANIZATION_MODES)[number];

export const CHRONOLOGICAL_SORTS = ["updated", "created", "alpha", "none"] as const;
export type ChronologicalSort = (typeof CHRONOLOGICAL_SORTS)[number];

export const SORT_DIRECTIONS = ["default", "ascending", "descending"] as const;
export type SortDirection = (typeof SORT_DIRECTIONS)[number];

export interface SidebarPreferences {
  organizationMode: OrganizationMode;
  chronologicalSort: ChronologicalSort;
  sortDirection: SortDirection;
  sectionOrder: string[];
  manualSectionOrder: string[];
  machineSectionOrder: string[];
  hiddenGroups: string[];
  collapsedSections: string[];
  collapsedProjects: string[];
  collapsedThreadSections: string[];
  collapsedMachines: string[];
}

export const DEFAULT_SIDEBAR_PREFS: SidebarPreferences = {
  organizationMode: "chronological",
  chronologicalSort: "updated",
  sortDirection: "default",
  sectionOrder: ["pinned", "projects", "threads"],
  manualSectionOrder: ["pinned", "sections", "threads"],
  machineSectionOrder: ["pinned", "machines", "threads"],
  hiddenGroups: [],
  collapsedSections: [],
  collapsedProjects: [],
  collapsedThreadSections: [],
  collapsedMachines: [],
};

const stringList = (fallback: readonly string[]) => z.array(z.string()).catch([...fallback]);

export const SidebarPreferencesSchema = z.object({
  organizationMode: z.enum(ORGANIZATION_MODES).catch(DEFAULT_SIDEBAR_PREFS.organizationMode),
  chronologicalSort: z.enum(CHRONOLOGICAL_SORTS).catch(DEFAULT_SIDEBAR_PREFS.chronologicalSort),
  sortDirection: z.enum(SORT_DIRECTIONS).catch(DEFAULT_SIDEBAR_PREFS.sortDirection),
  sectionOrder: stringList(DEFAULT_SIDEBAR_PREFS.sectionOrder),
  manualSectionOrder: stringList(DEFAULT_SIDEBAR_PREFS.manualSectionOrder),
  machineSectionOrder: stringList(DEFAULT_SIDEBAR_PREFS.machineSectionOrder),
  hiddenGroups: stringList(DEFAULT_SIDEBAR_PREFS.hiddenGroups),
  collapsedSections: stringList(DEFAULT_SIDEBAR_PREFS.collapsedSections),
  collapsedProjects: stringList(DEFAULT_SIDEBAR_PREFS.collapsedProjects),
  collapsedThreadSections: stringList(DEFAULT_SIDEBAR_PREFS.collapsedThreadSections),
  collapsedMachines: stringList(DEFAULT_SIDEBAR_PREFS.collapsedMachines),
});

export const ThreadListPreferencesResponseSchema = z.object({
  preferences: SidebarPreferencesSchema,
});

/** Map legacy `bb.sdk.system.uiPreferences.list()` entries onto SidebarPreferences. */
export function sidebarPreferencesFromUi(preferences: Record<string, { value: unknown } | undefined>): SidebarPreferences {
  return SidebarPreferencesSchema.parse({
    organizationMode: preferences["sidebar.organizationMode"]?.value,
    chronologicalSort: preferences["sidebar.chronologicalSort"]?.value,
    sortDirection: preferences["sidebar.sortDirection"]?.value,
    sectionOrder: preferences["sidebar.sectionOrder"]?.value,
    manualSectionOrder: preferences["sidebar.manualSectionOrder"]?.value,
    machineSectionOrder: preferences["sidebar.machineSectionOrder"]?.value,
    hiddenGroups: preferences["sidebar.hiddenGroups"]?.value,
    collapsedSections: preferences["sidebar.collapsedSections"]?.value,
    collapsedProjects: preferences["sidebar.collapsedProjects"]?.value,
    collapsedThreadSections: preferences["sidebar.collapsedThreadSections"]?.value,
    collapsedMachines: preferences["sidebar.collapsedMachines"]?.value,
  });
}

export interface SidebarThread {
  id: string;
  title: string;
  projectId: string;
  projectName: string;
  projectKind: string;
  sectionId: string | null;
  hostId: string | null;
  pinnedAt: number | null;
  pinSortKey: string | null;
  /** Actively running threads sort ahead of idle ones in "updated" sort. */
  active: boolean;
  createdAt: number;
  updatedAt: number;
  latestAttentionAt: number;
}

export interface SidebarGroup<T extends SidebarThread> {
  id: string;
  name: string;
  collapsed: boolean;
  threads: T[];
}

export interface OrganizeSidebarInput<T extends SidebarThread> {
  threads: readonly T[];
  sections: readonly { id: string; name: string }[];
  projects: readonly { id: string; name: string; kind: string }[];
  hosts?: readonly { id: string; name: string }[];
  preferences: SidebarPreferences;
}

/** Group and order threads the same way BB's sidebar thread list does. */
export function organizeSidebar<T extends SidebarThread>(input: OrganizeSidebarInput<T>): SidebarGroup<T>[] {
  const { preferences: prefs } = input;
  const hidden = new Set(prefs.hiddenGroups);
  const pinned: T[] = [];
  const rest: T[] = [];
  for (const thread of input.threads) {
    if (thread.pinnedAt !== null) pinned.push(thread);
    else rest.push(thread);
  }
  pinned.sort(comparePinned);

  const buckets = new Map<string, { name: string; collapsed: boolean; threads: T[] }>();
  const entityIds: string[] = [];
  const addEntity = (key: string, name: string, collapsed: boolean) => {
    if (buckets.has(key)) return;
    entityIds.push(key);
    buckets.set(key, { name, collapsed, threads: [] });
  };
  const loose: T[] = [];

  let storedOrder: readonly string[];
  let legacyEntityAnchor: string;

  if (prefs.organizationMode === "project") {
    storedOrder = prefs.sectionOrder;
    legacyEntityAnchor = "projects";
    const collapsed = new Set(prefs.collapsedProjects);
    for (const project of input.projects) {
      if (project.kind !== "personal") addEntity(`project:${project.id}`, project.name, collapsed.has(project.id));
    }
    for (const thread of rest) {
      if (thread.projectKind === "personal") {
        loose.push(thread);
        continue;
      }
      const key = `project:${thread.projectId}`;
      if (!buckets.has(key)) addEntity(key, thread.projectName || thread.projectId, collapsed.has(thread.projectId));
      buckets.get(key)!.threads.push(thread);
    }
  } else if (prefs.organizationMode === "machine") {
    storedOrder = prefs.machineSectionOrder;
    legacyEntityAnchor = "machines";
    const collapsed = new Set(prefs.collapsedMachines);
    for (const host of input.hosts ?? []) addEntity(`machine:${host.id}`, host.name, collapsed.has(host.id));
    for (const thread of rest) {
      if (!thread.hostId) {
        loose.push(thread);
        continue;
      }
      const key = `machine:${thread.hostId}`;
      if (!buckets.has(key)) addEntity(key, thread.hostId, collapsed.has(thread.hostId));
      buckets.get(key)!.threads.push(thread);
    }
  } else {
    storedOrder = prefs.manualSectionOrder;
    legacyEntityAnchor = "sections";
    const collapsed = new Set(prefs.collapsedThreadSections);
    const isCollapsed = (sectionId: string) => collapsed.has(sectionId) || collapsed.has(`chronological::${sectionId}`);
    for (const section of input.sections) addEntity(`section:${section.id}`, section.name, isCollapsed(section.id));
    for (const thread of rest) {
      if (!thread.sectionId) {
        loose.push(thread);
        continue;
      }
      const key = `section:${thread.sectionId}`;
      if (!buckets.has(key)) addEntity(key, "Section", isCollapsed(thread.sectionId));
      buckets.get(key)!.threads.push(thread);
    }
  }

  const compare = (a: T, b: T) => compareThreads(a, b, prefs);
  loose.sort(compare);
  for (const bucket of buckets.values()) bucket.threads.sort(compare);

  const collapsedBuiltin = new Set(prefs.collapsedSections);
  const order = resolveSectionOrder({
    storedOrder,
    entitySectionIds: entityIds,
    legacyEntityAnchor,
    hasPinnedSection: true,
    hasThreadsSection: true,
  });

  const groups: SidebarGroup<T>[] = [];
  for (const key of order) {
    if (hidden.has(key)) continue;
    if (key === "pinned") {
      if (pinned.length > 0) groups.push({ id: "pinned", name: "Pinned", collapsed: collapsedBuiltin.has("pinned"), threads: pinned });
      continue;
    }
    if (key === "threads") {
      if (loose.length > 0) groups.push({ id: "threads", name: "Threads", collapsed: collapsedBuiltin.has("threads"), threads: loose });
      continue;
    }
    const bucket = buckets.get(key);
    if (bucket && bucket.threads.length > 0) groups.push({ id: key, name: bucket.name, collapsed: bucket.collapsed, threads: bucket.threads });
  }
  return groups;
}

/** Resolve top-level group order from a persisted order list, matching thread-list's layout rules. */
export function resolveSectionOrder(input: {
  storedOrder: readonly string[];
  entitySectionIds: readonly string[];
  legacyEntityAnchor: string;
  hasPinnedSection: boolean;
  hasThreadsSection: boolean;
}): string[] {
  const valid = new Set<string>([
    ...(input.hasPinnedSection ? ["pinned"] : []),
    ...input.entitySectionIds,
    ...(input.hasThreadsSection ? ["threads"] : []),
  ]);
  const entities = new Set(input.entitySectionIds);
  const seen = new Set<string>();
  const order: string[] = [];
  let sawAnchor = false;
  const push = (id: string) => {
    if (!valid.has(id) || seen.has(id)) return;
    seen.add(id);
    order.push(id);
  };
  for (const entry of input.storedOrder) {
    if (entry === input.legacyEntityAnchor) {
      sawAnchor = true;
      for (const id of input.entitySectionIds) push(id);
      continue;
    }
    push(entry);
  }
  if (input.hasPinnedSection && !seen.has("pinned")) {
    order.unshift("pinned");
    seen.add("pinned");
  }
  const remaining = input.entitySectionIds.filter((id) => !seen.has(id));
  if (remaining.length > 0) {
    let lastEntity = -1;
    for (let index = 0; index < order.length; index += 1) {
      if (entities.has(order[index]!)) lastEntity = index;
    }
    const threadsIndex = order.indexOf("threads");
    const insertAt = lastEntity >= 0 ? lastEntity + 1 : threadsIndex >= 0 || sawAnchor ? Math.max(threadsIndex, 0) : order.length;
    order.splice(insertAt, 0, ...remaining);
    for (const id of remaining) seen.add(id);
  }
  if (input.hasThreadsSection && !seen.has("threads")) order.push("threads");
  return order;
}

export function comparePinned(a: Pick<SidebarThread, "id" | "pinSortKey" | "pinnedAt" | "createdAt">, b: Pick<SidebarThread, "id" | "pinSortKey" | "pinnedAt" | "createdAt">): number {
  if (a.pinSortKey !== null && b.pinSortKey !== null) {
    const keyDiff = compareString(a.pinSortKey, b.pinSortKey);
    if (keyDiff !== 0) return keyDiff;
  }
  const pinDiff = (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0);
  if (pinDiff !== 0) return pinDiff;
  const createdDiff = b.createdAt - a.createdAt;
  return createdDiff !== 0 ? createdDiff : compareString(a.id, b.id);
}

export function compareThreads(
  a: Pick<SidebarThread, "id" | "title" | "active" | "createdAt" | "updatedAt" | "latestAttentionAt">,
  b: Pick<SidebarThread, "id" | "title" | "active" | "createdAt" | "updatedAt" | "latestAttentionAt">,
  prefs: Pick<SidebarPreferences, "chronologicalSort" | "sortDirection">,
): number {
  const sort = prefs.chronologicalSort === "none" ? "updated" : prefs.chronologicalSort;
  const natural = sort === "alpha" ? "ascending" : "descending";
  const sign = prefs.sortDirection === "default" || prefs.sortDirection === natural ? 1 : -1;
  if (sort === "alpha") {
    const titleDiff = a.title.localeCompare(b.title);
    return sign * (titleDiff !== 0 ? titleDiff : a.id.localeCompare(b.id));
  }
  if (sort === "created") {
    const createdDiff = b.createdAt - a.createdAt;
    return sign * (createdDiff !== 0 ? createdDiff : compareString(a.id, b.id));
  }
  if (a.active !== b.active) return a.active ? -1 : 1;
  if (a.active) {
    const createdDiff = b.createdAt - a.createdAt;
    return sign * (createdDiff !== 0 ? createdDiff : compareString(a.id, b.id));
  }
  const aAttention = a.latestAttentionAt || a.updatedAt;
  const bAttention = b.latestAttentionAt || b.updatedAt;
  const attentionDiff = bAttention - aAttention;
  if (attentionDiff !== 0) return sign * attentionDiff;
  const createdDiff = b.createdAt - a.createdAt;
  return sign * (createdDiff !== 0 ? createdDiff : compareString(a.id, b.id));
}

function compareString(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
