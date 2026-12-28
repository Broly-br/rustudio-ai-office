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

function initialState() {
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

export class StateStore {
  #file;
  #state;
  #writeQueue = Promise.resolve();

  constructor(file) {
    this.#file = file;
    this.#state = initialState();
  }

  async load() {
    try {
      this.#state = JSON.parse(await readFile(this.#file, "utf8"));
      this.#state.attachments ??= [];
      this.#state.workspaceFiles ??= [];
      this.#state.workspaceHistory ??= [];
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await this.#persist();
    }
    return this.snapshot();
  }

  snapshot() {
    return structuredClone(this.#state);
  }

  async update(mutator) {
    const result = mutator(this.#state);
    this.#state.updatedAt = new Date().toISOString();
    await this.#persist();
    return structuredClone(result);
  }

  async reset() {
    const mcpOAuth = this.#state.mcpOAuth;
    const mcpOAuthClientId = this.#state.mcpOAuthClientId;
    const mcpOAuthRedirectUri = this.#state.mcpOAuthRedirectUri;
    this.#state = initialState();
    this.#state.mcpOAuth = mcpOAuth;
    this.#state.mcpOAuthClientId = mcpOAuthClientId;
    this.#state.mcpOAuthRedirectUri = mcpOAuthRedirectUri;
    await this.#persist();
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

  async #persist() {
    const write = this.#writeQueue.catch(() => {}).then(async () => {
      await mkdir(dirname(this.#file), { recursive: true });
      const temporary = `${this.#file}.tmp`;
      await writeFile(temporary, JSON.stringify(this.#state, null, 2), { mode: 0o600 });
      await rename(temporary, this.#file);
    });
    this.#writeQueue = write;
    await write;
  }
}
