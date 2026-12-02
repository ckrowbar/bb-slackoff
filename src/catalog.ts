// Cached BB lookups the cards need on every refresh: project names and each
// provider's model list.
import { errorText, threadTitle, type ModelCatalogEntry, type Sdk, type SidebarThreadDto, type ThreadResponse } from "./bb.ts";
import {
  DEFAULT_SIDEBAR_PREFS,
  ThreadListPreferencesResponseSchema,
  sidebarPreferencesFromUi,
  type SidebarPreferences,
} from "./sidebar.ts";
import type { Log } from "./slack/outbox.ts";

const MODEL_CACHE_MS = 10 * 60_000;
const PROJECT_CACHE_MS = 10 * 60_000;
const SECTION_CACHE_MS = 60_000;

export interface ProjectInfo {
  name: string;
  kind: string;
}

export interface SidebarSnapshot {
  threads: SidebarThreadDto[];
  sections: { id: string; name: string }[];
  projects: { id: string; name: string; kind: string }[];
  hosts: { id: string; name: string }[];
  preferences: SidebarPreferences;
}

export class Catalog {
  readonly #sdk: Sdk;
  readonly #log: Log;
  readonly #now: () => number;
  readonly #projects = new Map<string, { at: number; value: ProjectInfo }>();
  readonly #models = new Map<string, { at: number; models: ModelCatalogEntry[] }>();
  #sections: { at: number; value: { id: string; name: string }[] } | undefined;

  constructor(sdk: Sdk, log: Log, now: () => number) {
    this.#sdk = sdk;
    this.#log = log;
    this.#now = now;
  }

  async project(projectId: string): Promise<ProjectInfo> {
    const cached = this.#projects.get(projectId);
    if (cached && this.#now() - cached.at < PROJECT_CACHE_MS) return cached.value;
    const project = await this.#sdk.projects.get({ projectId }).catch(() => undefined);
    const value = project ? { name: project.kind === "personal" ? "Personal" : project.name, kind: project.kind } : (cached?.value ?? { name: projectId, kind: "standard" });
    this.#projects.set(projectId, { at: this.#now(), value });
    return value;
  }

  async projects(): Promise<{ id: string; name: string }[]> {
    const projects = await this.#sdk.projects.list({ includePersonal: true });
    return projects.map((project) => ({ id: project.id, name: project.kind === "personal" ? "Personal" : project.name }));
  }

  async models(thread: ThreadResponse): Promise<ModelCatalogEntry[]> {
    const key = `${thread.providerId}:${thread.environmentId ?? ""}`;
    const cached = this.#models.get(key);
    if (cached && this.#now() - cached.at < MODEL_CACHE_MS) return cached.models;
    try {
      const result = await this.#sdk.providers.models(
        thread.environmentId ? { providerId: thread.providerId, environmentId: thread.environmentId } : { providerId: thread.providerId },
      );
      const models = result.models as ModelCatalogEntry[];
      this.#models.set(key, { at: this.#now(), models });
      return models;
    } catch (error) {
      this.#log.warn(`could not load models for ${thread.providerId}: ${errorText(error)}`);
      return cached?.models ?? [];
    }
  }

  /** BB sidebar sections, cached briefly. */
  async sections(): Promise<{ id: string; name: string }[]> {
    if (this.#sections && this.#now() - this.#sections.at < SECTION_CACHE_MS) return this.#sections.value;
    try {
      const sections = await this.#sdk.threadSections.list();
      const value = sections.map((section) => ({ id: section.id, name: section.name }));
      this.#sections = { at: this.#now(), value };
      return value;
    } catch (error) {
      this.#log.warn(`could not load sidebar sections: ${errorText(error)}`);
      return this.#sections?.value ?? [];
    }
  }

  /** Projects ordered by recent thread activity, then the rest. */
  async recentProjects(): Promise<{ id: string; name: string }[]> {
    const [projects, threads] = await Promise.all([this.projects(), this.#sdk.threads.list({ archived: false, limit: 100 }).catch(() => [])]);
    const order = new Map<string, number>();
    for (const thread of [...threads].sort((a, b) => b.updatedAt - a.updatedAt)) if (!order.has(thread.projectId)) order.set(thread.projectId, order.size);
    return [...projects].sort((a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER));
  }

  /** Recent visible top-level threads, newest first, for the mirror picker. */
  async recentThreads(exclude: ReadonlySet<string>): Promise<{ id: string; title: string; projectName: string }[]> {
    const threads = await this.#sdk.threads.list({ archived: false, hasParent: false, limit: 100 });
    const candidates = threads.filter((thread) => !exclude.has(thread.id) && thread.visibility === "visible").sort((a, b) => b.updatedAt - a.updatedAt);
    return Promise.all(
      candidates.slice(0, 100).map(async (thread) => ({ id: thread.id, title: threadTitle(thread), projectName: (await this.project(thread.projectId)).name })),
    );
  }

  /**
   * Read the BB sidebar's current layout preferences: first from the `thread-list`
   * plugin that owns them, falling back to core `uiPreferences`, then defaults.
   */
  async sidebarPreferences(): Promise<SidebarPreferences> {
    try {
      const response = await this.#sdk.plugins.callRpc({
        pluginId: "thread-list",
        method: "listPreferences",
        input: null,
        outputSchema: ThreadListPreferencesResponseSchema,
      });
      if (response?.preferences) return response.preferences;
    } catch {
      // Fall back to core uiPreferences when thread-list is absent or disabled.
    }
    try {
      const ui = await this.#sdk.system.uiPreferences.list();
      if (ui?.preferences) return sidebarPreferencesFromUi(ui.preferences as Record<string, { value: unknown } | undefined>);
    } catch {
      // Fall back to defaults when neither preference source is available.
    }
    return DEFAULT_SIDEBAR_PREFS;
  }

  /** Snapshot of the visible, unarchived, top-level BB sidebar state for App Home. */
  async sidebar(): Promise<SidebarSnapshot> {
    const preferences = await this.sidebarPreferences();
    let threads: SidebarThreadDto[] | undefined;
    let sections: { id: string; name: string }[] | undefined;
    let projects: { id: string; name: string; kind: string }[] | undefined;

    try {
      const bootstrap = await this.#sdk.projects.sidebarBootstrap();
      if (bootstrap && bootstrap.personalProject && Array.isArray(bootstrap.projects) && Array.isArray(bootstrap.sections)) {
        const allProjects = [bootstrap.personalProject, ...bootstrap.projects];
        const byId = new Map<string, SidebarThreadDto>();
        const now = this.#now();
        projects = [];
        for (const project of allProjects) {
          const name = project.kind === "personal" ? "Personal" : project.name;
          projects.push({ id: project.id, name, kind: project.kind });
          this.#projects.set(project.id, { at: now, value: { name, kind: project.kind } });
          for (const thread of project.threads ?? []) {
            if (!byId.has(thread.id)) byId.set(thread.id, thread);
          }
        }
        threads = [...byId.values()];
        sections = bootstrap.sections.map((section) => ({ id: section.id, name: section.name }));
        this.#sections = { at: now, value: sections };
      }
    } catch {
      // Fall back to separate list calls below.
    }

    if (!threads || !sections || !projects) {
      const [listedThreads, listedSections, listedProjects] = await Promise.all([
        this.#sdk.threads.list({ archived: false, hasParent: false, limit: 200 }).catch(() => [] as SidebarThreadDto[]),
        this.sections(),
        this.#sdk.projects.list({ includePersonal: true }).catch(() => []),
      ]);
      threads = listedThreads;
      sections = listedSections;
      projects = listedProjects.map((project) => ({
        id: project.id,
        name: project.kind === "personal" ? "Personal" : project.name,
        kind: project.kind,
      }));
    }

    const visible = threads.filter((thread) => isVisibleTopLevel(thread));
    const hosts =
      preferences.organizationMode === "machine"
        ? (await this.#sdk.hosts.list().catch(() => [])).map((host) => ({ id: host.id, name: host.name }))
        : [];
    return { threads: visible, sections, projects, hosts, preferences };
  }
}

function isVisibleTopLevel(thread: Partial<SidebarThreadDto>): boolean {
  if (thread.visibility !== undefined && thread.visibility !== "visible") return false;
  if (thread.archivedAt) return false;
  if (thread.deletedAt) return false;
  if (thread.parentThreadId) return false;
  return true;
}
