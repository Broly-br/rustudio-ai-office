export class LlmError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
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
    throw new LlmError(`Não foi possível acessar o provedor de IA: ${error.message}`);
  }

  if (!response.ok) {
    const details = (await response.text()).slice(0, 1000);
    throw new LlmError(`O provedor de IA respondeu HTTP ${response.status}: ${details}`, response.status);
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
