const roleIcons = {
  manager: "✦",
  luau: "{ }",
  builder: "▦",
  ui: "◈",
  gameplay: "⟡",
  tester: "✓",
  researcher: "⌕",
};

const roleNames = {
  manager: "Gerente",
  luau: "Programador Luau",
  builder: "Construtor",
  ui: "Designer de interface",
  gameplay: "Especialista em gameplay",
  tester: "Testador",
  researcher: "Pesquisador",
};

const statusNames = {
  idle: "Aguardando objetivo",
  planning: "Planejando",
  running: "Equipe trabalhando",
  reviewing: "Revisão final",
  completed: "Projeto concluído",
  artifacts_ready: "Artefatos prontos",
  awaiting_approval: "Aguardando aprovação",
  needs_review: "Precisa da sua revisão",
  blocked: "Bloqueado",
  failed: "Falha",
  pending: "Na fila",
  done: "Concluída",
};

const elements = {
  accessDialog: document.querySelector("#access-dialog"),
  accessForm: document.querySelector("#access-form"),
  accessToken: document.querySelector("#access-token"),
  objectiveForm: document.querySelector("#objective-form"),
  objective: document.querySelector("#objective"),
  attachments: document.querySelector("#attachments"),
  chooseAttachments: document.querySelector("#choose-attachments"),
  attachmentList: document.querySelector("#attachment-list"),
  projectAttachments: document.querySelector("#project-attachments"),
  submit: document.querySelector("#submit-objective"),
  notice: document.querySelector("#notice"),
  connection: document.querySelector("#connection"),
  status: document.querySelector("#project-status"),
  agents: document.querySelector("#agents"),
  tasks: document.querySelector("#tasks"),
  finalReview: document.querySelector("#final-review"),
  workspaceCount: document.querySelector("#workspace-count"),
  workspaceFiles: document.querySelector("#workspace-files"),
  approvals: document.querySelector("#approvals"),
  approvalsSection: document.querySelector("#approvals-section"),
  activity: document.querySelector("#activity"),
  mcpStatus: document.querySelector("#mcp-status"),
  mcpPill: document.querySelector("#mcp-pill"),
  mcpEndpoint: document.querySelector("#mcp-endpoint"),
  connectMcp: document.querySelector("#connect-mcp"),
  disconnectMcp: document.querySelector("#disconnect-mcp"),
  mcpNotice: document.querySelector("#mcp-notice"),
  clearProject: document.querySelector("#clear-project"),
};

let accessToken = localStorage.getItem("office.accessToken") ?? "";
let eventStream;
let refreshTimer;
let workspaceSignature;
let selectedAttachments = [];

const allowedAttachmentExtensions = new Set([
  "lua", "luau", "txt", "md", "json", "xml", "rbxlx", "rbxmx", "csv", "yaml", "yml", "toml",
]);
const maxAttachmentCount = 5;
const maxAttachmentBytes = 32 * 1024;
const maxTotalAttachmentBytes = 96 * 1024;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function showNotice(message) {
  elements.notice.textContent = message;
  elements.notice.hidden = false;
}

function clearNotice() {
  elements.notice.textContent = "";
  elements.notice.hidden = true;
}

function renderAttachmentList(attachments, container, removable) {
  container.replaceChildren();
  for (const [index, attachment] of attachments.entries()) {
    const chip = document.createElement("span");
    chip.className = "attachment-chip";
    chip.append(document.createTextNode(attachment.name));
    if (removable) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.dataset.removeAttachment = String(index);
      remove.setAttribute("aria-label", `Remover ${attachment.name}`);
      remove.textContent = "×";
      chip.append(remove);
    }
    container.append(chip);
  }
  container.hidden = attachments.length === 0;
}

async function api(path, options = {}) {
  let response;
  try {
    response = await fetch(path, {
      ...options,
      headers: {
        ...(options.body ? { "content-type": "application/json" } : {}),
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
        ...options.headers,
      },
    });
  } catch {
    throw new Error("Não foi possível alcançar o servidor. Verifique a internet e o endereço do AI Office e tente novamente.");
  }
  const result = await response.json().catch(() => ({}));
  if (response.status === 401) {
    accessToken = "";
    localStorage.removeItem("office.accessToken");
    promptAccess();
    throw new Error("APP_ACCESS_TOKEN inválido ou expirado. Informe novamente o token configurado no Render.");
  }
  if (!response.ok) throw new Error(result.error ?? `Erro HTTP ${response.status}`);
  return result;
}

function promptAccess() {
  if (!elements.accessDialog.open) elements.accessDialog.showModal();
  elements.accessToken.focus();
}

function setConnected(connected) {
  elements.connection.classList.toggle("connected", connected);
  elements.connection.querySelector("span").textContent = connected ? "Conectado" : "Sem conexão";
}

function displayStatus(status) {
  elements.status.className = `status-pill ${escapeHtml(status)}`;
  elements.status.textContent = statusNames[status] ?? status;
}

function renderAgents(agents) {
  elements.agents.innerHTML = agents.map((agent) => `
    <article class="agent-card">
      <div class="agent-top">
        <div class="agent-icon">${roleIcons[agent.id] ?? "✦"}</div>
        <div><div class="agent-name">${escapeHtml(agent.name)}</div><div class="agent-specialty">${escapeHtml(agent.specialty)}</div></div>
      </div>
      <div class="agent-state ${agent.status === "working" ? "working" : ""}"><i></i>${agent.status === "working" ? "Trabalhando agora" : "Disponível"}</div>
    </article>
  `).join("");
}

function renderTasks(tasks) {
  if (!tasks.length) {
    elements.tasks.className = "task-list empty-state";
    elements.tasks.textContent = "Nenhum projeto iniciado ainda.";
    return;
  }
  elements.tasks.className = "task-list";
  elements.tasks.innerHTML = tasks.map((task) => {
    const artifacts = task.result?.artifacts ?? [];
    return `
      <article class="task-card">
        <div>
          <div class="task-title">${escapeHtml(task.title)}</div>
          <div class="task-description">${escapeHtml(task.description)}</div>
          <div class="task-meta">
            <span class="tag">${escapeHtml(roleNames[task.role] ?? task.role)}</span>
            <span class="tag status-${escapeHtml(task.status)}">${escapeHtml(statusNames[task.status] ?? task.status)}</span>
            <span class="tag">Tentativa ${Number(task.attempts) || 0}</span>
          </div>
        </div>
        <span aria-hidden="true">${task.status === "done" ? "✓" : task.status === "running" ? "◌" : "·"}</span>
        ${task.result?.summary ? `<div class="task-result">${escapeHtml(task.result.summary)}</div>` : ""}
        ${artifacts.length ? `<div class="artifact-list">${artifacts.map((artifact, index) => `
          <div class="artifact-row"><span>${escapeHtml(artifact.name)}</span><button type="button" data-download-task="${escapeHtml(task.id)}" data-download-index="${index}">Baixar</button></div>
        `).join("")}</div>` : ""}
        ${task.review && !task.review.passed ? `<div class="task-result">Revisão: ${escapeHtml(task.review.summary ?? "")}\n${escapeHtml((task.review.findings ?? []).join("\n"))}</div>` : ""}
      </article>
    `;
  }).join("");
}

function renderWorkspace(files) {
  const signature = JSON.stringify(files);
  if (signature === workspaceSignature) return;
  workspaceSignature = signature;
  elements.workspaceCount.textContent = `${files.length} arquivo${files.length === 1 ? "" : "s"}`;
  if (!files.length) {
    elements.workspaceFiles.className = "workspace-files empty-state";
    elements.workspaceFiles.textContent = "Os arquivos aprovados pelo revisor aparecerão aqui.";
    return;
  }
  elements.workspaceFiles.className = "workspace-files";
  elements.workspaceFiles.innerHTML = files.map((file) => {
    return `<article class="workspace-card">
      <div class="workspace-card-head"><div><div class="workspace-path">${escapeHtml(file.path)}</div><div class="workspace-meta">v${Number(file.version) || 1} · ${escapeHtml(roleNames[file.role] ?? file.role)} · ${escapeHtml(file.taskTitle)}</div></div></div>
      <details data-workspace-kind="file" data-workspace-path="${escapeHtml(file.path)}"><summary>Visualizar arquivo</summary><pre class="workspace-preview">Toque para carregar o conteúdo.</pre></details>
      ${file.historyCount ? `<details data-workspace-kind="history" data-workspace-path="${escapeHtml(file.path)}"><summary>Histórico (${file.historyCount} ${file.historyCount === 1 ? "versão anterior" : "versões anteriores"})</summary><div class="workspace-history-content"></div></details>` : ""}
      <button type="button" data-download-workspace="${escapeHtml(file.path)}">Baixar arquivo</button>
    </article>`;
  }).join("");
}

function renderFinalReview(review) {
  elements.finalReview.hidden = !review;
  if (!review) return;
  const findings = Array.isArray(review.findings)
    ? review.findings.map((item) => typeof item === "string" ? item : item?.finding ?? JSON.stringify(item))
    : [];
  elements.finalReview.className = `final-review ${review.passed === true ? "" : "failed"}`;
  elements.finalReview.innerHTML = `<strong>${review.passed === true ? "Revisão dos artefatos aprovada" : "A revisão encontrou pendências"}</strong><div>${escapeHtml(review.summary ?? "")}</div>${findings.length ? `<ul>${findings.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : ""}<small>Esta revisão avalia o material gerado; não substitui executar/testar o jogo no RusStudio.</small>`;
}

function renderApprovals(approvals) {
  const pending = approvals.filter((action) => action.status === "pending");
  elements.approvalsSection.hidden = pending.length === 0;
  elements.approvals.innerHTML = pending.map((action) => `
    <article class="approval-card" data-id="${escapeHtml(action.id)}">
      <div class="task-title">${escapeHtml(action.tool)}</div>
      <div class="approval-reason">${escapeHtml(action.reason || "O agente solicitou esta ação no RusStudio.")}</div>
      <details><summary class="tag">Ver parâmetros</summary><pre class="task-result">${escapeHtml(JSON.stringify(action.arguments, null, 2))}</pre></details>
      <div class="approval-buttons">
        <button class="approve" type="button" data-approve="true">Aprovar execução</button>
        <button type="button" data-approve="false">Recusar</button>
      </div>
    </article>
  `).join("");
}

function renderActivity(events) {
  if (!events.length) {
    elements.activity.className = "activity-list empty-state";
    elements.activity.textContent = "A equipe ainda não começou.";
    return;
  }
  elements.activity.className = "activity-list";
  elements.activity.innerHTML = [...events].reverse().slice(0, 40).map((event) => {
    const date = new Date(event.at);
    const time = Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    return `<article class="activity-item"><span>${escapeHtml(time)}</span><span><b class="activity-agent">${escapeHtml(roleNames[event.agent] ?? event.agent)}</b> · ${escapeHtml(event.message)}</span></article>`;
  }).join("");
}

async function refresh() {
  const [state, agents, mcp, workspace] = await Promise.all([
    api("/api/state"),
    api("/api/agents"),
    api("/api/mcp/status").catch((error) => {
      elements.mcpNotice.textContent = error.message;
      elements.mcpNotice.hidden = false;
      return { connected: false, mode: "disconnected", endpoint: null };
    }),
    api("/api/workspace"),
  ]);
  setConnected(true);
  displayStatus(state.status);
  renderAgents(agents);
  renderTasks(state.tasks ?? []);
  renderFinalReview(state.finalReview);
  renderWorkspace(workspace.files ?? []);
  renderApprovals(state.approvals ?? []);
  renderActivity(state.events ?? []);
  elements.mcpStatus.textContent = mcp.connected
    ? `RusStudio MCP: conectado (${mcp.mode})`
    : "RusStudio MCP: não conectado";
  elements.mcpPill.textContent = mcp.connected ? "Conectado" : "Desconectado";
  elements.mcpPill.classList.toggle("connected", mcp.connected);
  elements.disconnectMcp.hidden = mcp.mode !== "oauth";
  if (mcp.endpoint && mcp.mode === "oauth") elements.mcpEndpoint.value = mcp.endpoint;
  if (mcp.connected) elements.mcpNotice.hidden = true;
  if (state.objective) elements.objective.value = state.objective;
  const projectAttachments = (state.attachments ?? []).map(({ name }) => ({ name }));
  renderAttachmentList(projectAttachments, elements.projectAttachments, false);
}

async function connectEvents() {
  if (eventStream) eventStream.close();
  const { ticket } = await api("/api/event-ticket", { method: "POST" });
  eventStream = new EventSource(`/api/events?ticket=${encodeURIComponent(ticket)}`);
  eventStream.onmessage = () => refresh().catch(showNotice);
  eventStream.onerror = () => {
    eventStream.close();
    window.setTimeout(() => connectEvents().catch(() => {}), 2500);
  };
}

elements.accessForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  accessToken = elements.accessToken.value.trim();
  if (!accessToken) return;
  localStorage.setItem("office.accessToken", accessToken);
  elements.accessDialog.close();
  try {
    await refresh();
    await connectEvents();
    clearNotice();
  } catch (error) {
    setConnected(false);
    showNotice(error.message);
    promptAccess();
  }
});

elements.objectiveForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const objective = elements.objective.value.trim();
  if (objective.length < 8) return showNotice("Descreva melhor o objetivo do jogo.");
  elements.submit.disabled = true;
  elements.submit.textContent = "Planejando...";
  clearNotice();
  try {
    const state = await api("/api/objectives", {
      method: "POST",
      body: JSON.stringify({
        objective,
        attachments: selectedAttachments.map(({ name, content }) => ({ name, content })),
      }),
    });
    displayStatus(state.status);
    renderTasks(state.tasks ?? []);
    selectedAttachments = [];
    renderAttachmentList(selectedAttachments, elements.attachmentList, true);
    elements.attachments.value = "";
    await refresh();
  } catch (error) {
    showNotice(error.message);
  } finally {
    elements.submit.disabled = false;
    elements.submit.innerHTML = 'Iniciar planejamento <b>↗</b>';
  }
});

elements.chooseAttachments.addEventListener("click", () => elements.attachments.click());

elements.attachments.addEventListener("change", async () => {
  const files = Array.from(elements.attachments.files ?? []);
  elements.attachments.value = "";
  const next = [...selectedAttachments];
  let totalBytes = next.reduce((total, file) => total + file.size, 0);

  try {
    for (const file of files) {
      const extension = file.name.split(".").pop()?.toLowerCase();
      if (!allowedAttachmentExtensions.has(extension)) {
        throw new Error(`O tipo de ${file.name} não é permitido. Escolha um arquivo de texto ou código compatível.`);
      }
      if (file.size > maxAttachmentBytes) {
        throw new Error(`${file.name} excede o limite de 32 KB por arquivo.`);
      }
      if (next.length >= maxAttachmentCount) {
        throw new Error(`Você pode anexar no máximo ${maxAttachmentCount} arquivos.`);
      }
      totalBytes += file.size;
      if (totalBytes > maxTotalAttachmentBytes) {
        throw new Error("O tamanho combinado dos arquivos não pode exceder 96 KB.");
      }
      const content = await file.text();
      if (content.includes("\u0000")) throw new Error(`${file.name} não parece ser um arquivo de texto.`);
      next.push({ name: file.name, size: file.size, content });
    }
    selectedAttachments = next;
    renderAttachmentList(selectedAttachments, elements.attachmentList, true);
    clearNotice();
  } catch (error) {
    showNotice(error.message);
  }
});

elements.attachmentList.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-remove-attachment]");
  if (!button) return;
  selectedAttachments.splice(Number(button.dataset.removeAttachment), 1);
  renderAttachmentList(selectedAttachments, elements.attachmentList, true);
});

elements.approvals.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-approve]");
  if (!button) return;
  const card = button.closest("[data-id]");
  const buttons = card.querySelectorAll("button");
  buttons.forEach((item) => { item.disabled = true; });
  try {
    await api(`/api/approvals/${encodeURIComponent(card.dataset.id)}`, {
      method: "POST",
      body: JSON.stringify({ approved: button.dataset.approve === "true" }),
    });
    await refresh();
  } catch (error) {
    showNotice(error.message);
    buttons.forEach((item) => { item.disabled = false; });
  }
});

elements.tasks.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-download-task]");
  if (!button) return;
  button.disabled = true;
  try {
    const result = await api(`/api/artifacts/${encodeURIComponent(button.dataset.downloadTask)}/${button.dataset.downloadIndex}/download-ticket`, {
      method: "POST",
      body: "{}",
    });
    const anchor = document.createElement("a");
    anchor.href = `/api/artifacts/download?ticket=${encodeURIComponent(result.ticket)}`;
    anchor.click();
  } catch (error) {
    showNotice(error.message);
  } finally {
    button.disabled = false;
  }
});

elements.workspaceFiles.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-download-workspace]");
  if (!button) return;
  button.disabled = true;
  try {
    const result = await api("/api/workspace/download-ticket", {
      method: "POST",
      body: JSON.stringify({ path: button.dataset.downloadWorkspace }),
    });
    const anchor = document.createElement("a");
    anchor.href = `/api/artifacts/download?ticket=${encodeURIComponent(result.ticket)}`;
    anchor.click();
  } catch (error) {
    showNotice(error.message);
  } finally {
    button.disabled = false;
  }
});

elements.workspaceFiles.addEventListener("toggle", (event) => {
  const details = event.target;
  if (details.tagName === "DETAILS" && details.dataset.workspaceKind) {
    loadWorkspaceDetails(details);
  }
}, true);

async function loadWorkspaceDetails(details) {
  if (!details.open || details.dataset.loaded === "true" || details.dataset.loading === "true") return;
  details.dataset.loading = "true";
  const path = details.dataset.workspacePath;
  try {
    if (details.dataset.workspaceKind === "file") {
      const { file } = await api(`/api/workspace/file?path=${encodeURIComponent(path)}`);
      details.querySelector("pre").textContent = file.content;
    } else {
      const { history } = await api(`/api/workspace/history?path=${encodeURIComponent(path)}`);
      const content = details.querySelector(".workspace-history-content");
      content.replaceChildren();
      for (const revision of [...history].reverse()) {
        const section = document.createElement("section");
        const label = document.createElement("div");
        label.className = "workspace-meta";
        label.textContent = `v${Number(revision.version) || 1} · ${revision.taskTitle}`;
        const preview = document.createElement("pre");
        preview.className = "workspace-preview";
        preview.textContent = revision.content;
        section.append(label, preview);
        content.append(section);
      }
    }
    details.dataset.loaded = "true";
  } catch (error) {
    showNotice(error.message);
  } finally {
    delete details.dataset.loading;
  }
}

elements.clearProject.addEventListener("click", async () => {
  if (!window.confirm("Limpar as tarefas e o histórico deste projeto?")) return;
  try {
    await api("/api/reset", { method: "POST", body: "{}" });
    elements.objective.value = "";
    await refresh();
  } catch (error) {
    showNotice(error.message);
  }
});

elements.connectMcp.addEventListener("click", async () => {
  const endpointUrl = elements.mcpEndpoint.value.trim();
  elements.connectMcp.disabled = true;
  elements.connectMcp.textContent = "Preparando autorização...";
  elements.mcpNotice.hidden = true;
  try {
    const result = await api("/api/mcp/oauth/start", {
      method: "POST",
      body: JSON.stringify({ endpointUrl }),
    });
    window.location.href = result.authorizationUrl;
  } catch (error) {
    elements.mcpNotice.textContent = error.message;
    elements.mcpNotice.hidden = false;
  } finally {
    elements.connectMcp.disabled = false;
    elements.connectMcp.textContent = "Conectar por OAuth";
  }
});

elements.disconnectMcp.addEventListener("click", async () => {
  try {
    await api("/api/mcp/disconnect", { method: "POST", body: "{}" });
    await refresh();
  } catch (error) {
    elements.mcpNotice.textContent = error.message;
    elements.mcpNotice.hidden = false;
  }
});

if (accessToken) {
  refresh().then(connectEvents).catch((error) => {
    setConnected(false);
    showNotice(error.message);
    promptAccess();
  });
} else {
  promptAccess();
}

refreshTimer = window.setInterval(() => {
  if (accessToken) refresh().catch(() => setConnected(false));
}, 10_000);
window.addEventListener("pagehide", () => {
  if (eventStream) eventStream.close();
  window.clearInterval(refreshTimer);
});
