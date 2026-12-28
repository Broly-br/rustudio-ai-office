import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

export const agentRoles = [
  { id: "manager", name: "Gerente", specialty: "Planejamento e coordenação" },
  { id: "luau", name: "Programador Luau", specialty: "Scripts e sistemas" },
  { id: "builder", name: "Construtor", specialty: "Mapa e ambientes" },
  { id: "ui", name: "Designer de interface", specialty: "HUD, menus e UX" },
  { id: "gameplay", name: "Especialista em gameplay", specialty: "Mecânicas e progressão" },
  { id: "tester", name: "Testador", specialty: "Revisão e casos de teste" },
  { id: "researcher", name: "Pesquisador", specialty: "Referências e soluções" },
];

export function createInitialState() {
  return {
    objective: null,
    status: "idle",
    currentAgent: null,
    tasks: [],
    attachments: [],
    workspaceFiles: [],
    workspaceHistory: [],
    approvals: [],
    events: [],
    mcpOAuth: null,
    mcpOAuthClientId: null,
    mcpOAuthRedirectUri: null,
    updatedAt: new Date().toISOString(),
  };
}

export function normalizeState(state) {
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    throw new Error("Project state must be a JSON object.");
  }
  state.attachments ??= [];
  state.workspaceFiles ??= [];
  state.workspaceHistory ??= [];
  return state;
}

export class StateStore {
  #file;
  #state;
  #writeQueue = Promise.resolve();

  constructor(file) {
    this.#file = file;
    this.#state = createInitialState();
  }

  async load() {
    try {
      this.#state = normalizeState(JSON.parse(await readFile(this.#file, "utf8")));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await this.#persist(this.#state);
    }
    return this.snapshot();
  }

  snapshot() {
    return structuredClone(this.#state);
  }

  async update(mutator) {
    return this.#enqueue(async () => {
      const draft = structuredClone(this.#state);
      const result = mutator(draft);
      draft.updatedAt = new Date().toISOString();
      await this.#persist(draft);
      this.#state = draft;
      return structuredClone(result);
    });
  }

  async reset() {
    await this.update((state) => {
      const reset = createInitialState();
      reset.mcpOAuth = state.mcpOAuth;
      reset.mcpOAuthClientId = state.mcpOAuthClientId;
      reset.mcpOAuthRedirectUri = state.mcpOAuthRedirectUri;
      for (const key of Object.keys(state)) delete state[key];
      Object.assign(state, reset);
    });
    return this.snapshot();
  }

  async addEvent(event) {
    return this.update((state) => {
      const saved = { id: randomUUID(), at: new Date().toISOString(), ...event };
      state.events.push(saved);
      state.currentAgent = saved.agent;
      if (state.events.length > 500) state.events.splice(0, state.events.length - 500);
      return saved;
    });
  }

  #enqueue(operation) {
    const write = this.#writeQueue.then(operation);
    this.#writeQueue = write.catch(() => {});
    return write;
  }

  async #persist(state) {
    await mkdir(dirname(this.#file), { recursive: true });
    const temporary = `${this.#file}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
    await rename(temporary, this.#file);
  }
}
