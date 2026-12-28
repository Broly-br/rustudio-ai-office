export class LlmError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

function providerError(status) {
  if (status === 401 || status === 403) {
    return `O provedor de IA recusou a autenticação (HTTP ${status}). Confira LLM_API_KEY e as permissões da chave no Render.`;
  }
  if (status === 429) {
    return "O provedor de IA limitou a solicitação (HTTP 429). Confira a cota, o faturamento e os limites da sua conta.";
  }
  if (status === 400) {
    return "O provedor de IA rejeitou a solicitação (HTTP 400). Confira LLM_MODEL, Chat Completions e o suporte a saída JSON.";
  }
  if (status >= 500) {
    return `O provedor de IA está temporariamente indisponível (HTTP ${status}). Tente novamente mais tarde.`;
  }
  return `O provedor de IA respondeu com erro HTTP ${status}. Confira LLM_BASE_URL, LLM_MODEL e as configurações da conta.`;
}

function safeProviderValue(value, apiKey, messages) {
  if (typeof value !== "string" && typeof value !== "number") return null;

  const safe = String(value).replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!safe || safe.length > 120 || !/^[A-Za-z0-9_.\[\]-]+$/.test(safe)) return null;
  if (apiKey && safe.includes(apiKey)) return null;
  if (/Bearer|sk-[A-Za-z0-9_-]{10,}/i.test(safe)) return null;
  if (messages?.some((message) => typeof message?.content === "string"
      && message.content.includes(safe))) return null;
  return safe;
}

function providerErrorDetails(payload, apiKey, messages) {
  const error = payload?.error;
  if (!error || typeof error !== "object") return "";

  const code = safeProviderValue(error.code, apiKey, messages);
  const type = safeProviderValue(error.type, apiKey, messages);
  const param = safeProviderValue(error.param, apiKey, messages);
  const metadata = [
    code && `code=${code}`,
    type && `type=${type}`,
    param && `param=${param}`,
  ].filter(Boolean);
  return metadata.length ? ` Metadados seguros da API: [${metadata.join(", ")}]` : "";
}

export async function completeJson(config, messages) {
  if (!config.llmApiKey || !config.llmModel) {
    throw new LlmError("Configure LLM_API_KEY e LLM_MODEL no servidor antes de iniciar um projeto.", 503);
  }

  let response;
  try {
    response = await fetch(`${config.llmBaseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.llmApiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: config.llmModel,
        messages,
        response_format: { type: "json_object" },
        temperature: 0.2,
      }),
      signal: AbortSignal.timeout(120_000),
    });
  } catch (error) {
    throw new LlmError("Não foi possível acessar o provedor de IA. Confira LLM_BASE_URL e a conexão de rede do servidor.");
  }

  if (!response.ok) {
    let payload;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    throw new LlmError(
      `${providerError(response.status)}${providerErrorDetails(payload, config.llmApiKey, messages)}`,
      response.status,
    );
  }

  const payload = await response.json();
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content !== "string") {
    throw new LlmError("O provedor retornou uma resposta sem conteúdo JSON.");
  }

  try {
    return JSON.parse(content);
  } catch {
    throw new LlmError("O provedor não retornou JSON válido.");
  }
}
