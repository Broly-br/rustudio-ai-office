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
    return "O provedor de IA rejeitou a solicitação (HTTP 400). Confira se LLM_MODEL existe e aceita Chat Completions com saída JSON.";
  }
  if (status >= 500) {
    return `O provedor de IA está temporariamente indisponível (HTTP ${status}). Tente novamente mais tarde.`;
  }
  return `O provedor de IA respondeu com erro HTTP ${status}. Confira LLM_BASE_URL, LLM_MODEL e as configurações da conta.`;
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
    throw new LlmError(providerError(response.status), response.status);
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
