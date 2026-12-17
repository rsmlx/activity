export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ResolvedLlmConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

interface OpenAIChatChunk {
  error?: {
    message?: string;
  };
  choices?: Array<{
    delta?: {
      content?: string | null;
    };
    message?: {
      content?: string | null;
    };
  }>;
}

function readEnv(name: string): string {
  return process.env[name]?.trim() ?? '';
}

export function resolveLlmConfig(): ResolvedLlmConfig {
  const gatewayApiKey = readEnv('AI_GATEWAY_API_KEY');
  const gatewayBaseUrl = readEnv('AI_GATEWAY_BASE_URL');

  if (gatewayApiKey && gatewayBaseUrl) {
    return {
      apiKey: gatewayApiKey,
      baseUrl: gatewayBaseUrl,
      model:
        readEnv('AI_GATEWAY_MODEL') ||
        readEnv('LLM_MODEL') ||
        '@makers/deepseek-v4-flash',
    };
  }

  const fallbackApiKey = readEnv('LLM_API_KEY') || readEnv('OPENAI_API_KEY');
  if (fallbackApiKey) {
    const fallbackBaseUrl =
      readEnv('LLM_BASE_URL') ||
      readEnv('OPENAI_BASE_URL') ||
      'https://api.openai.com/v1';

    return {
      apiKey: fallbackApiKey,
      baseUrl: fallbackBaseUrl,
      model: readEnv('LLM_MODEL') || readEnv('OPENAI_MODEL') || 'gpt-4o-mini',
    };
  }

  throw new Error(
    '未配置模型接口凭证：请设置 AI_GATEWAY_API_KEY 与 AI_GATEWAY_BASE_URL（或配置 OPENAI_API_KEY / OPENAI_BASE_URL）',
  );
}

function buildCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  return trimmed.endsWith('/chat/completions') ? trimmed : `${trimmed}/chat/completions`;
}

async function readErrorDetail(response: Response): Promise<string> {
  try {
    const raw = await response.text();
    if (!raw.trim()) return `HTTP ${response.status}`;
    try {
      const parsed = JSON.parse(raw) as {
        error?: { message?: string } | string;
        message?: string;
      };
      if (typeof parsed.error === 'string' && parsed.error.trim()) {
        return parsed.error.trim();
      }
      if (parsed.error && typeof parsed.error === 'object' && parsed.error.message?.trim()) {
        return parsed.error.message.trim();
      }
      if (parsed.message?.trim()) {
        return parsed.message.trim();
      }
    } catch {
      // ignore non-JSON error body
    }
    return raw.trim().slice(0, 200);
  } catch {
    return `HTTP ${response.status}`;
  }
}

export async function* streamChatCompletion(
  messages: ChatMessage[],
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const config = resolveLlmConfig();
  const endpoint = buildCompletionsUrl(config.baseUrl);

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: config.model,
      messages,
      stream: true,
      temperature: 0.1,
    }),
    signal,
  });

  if (!response.ok) {
    const detail = await readErrorDetail(response);
    throw new Error(`模型接口请求失败（HTTP ${response.status}）：${detail}`);
  }

  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  if (contentType.includes('application/json')) {
    const payload = (await response.json()) as OpenAIChatChunk;
    if (payload.error?.message) {
      throw new Error(`模型接口返回错误：${payload.error.message}`);
    }
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content === 'string' && content.length > 0) {
      yield content;
    }
    return;
  }

  if (!response.body) {
    throw new Error('模型接口未返回可读的数据流');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const processLine = (line: string): { done?: boolean; content?: string } => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(':')) return {};
    if (!trimmed.startsWith('data:')) return {};

    const data = trimmed.slice(5).trim();
    if (!data) return {};
    if (data === '[DONE]') return { done: true };

    let parsed: OpenAIChatChunk;
    try {
      parsed = JSON.parse(data) as OpenAIChatChunk;
    } catch {
      return {};
    }

    if (parsed.error?.message) {
      throw new Error(`模型接口返回错误：${parsed.error.message}`);
    }

    const piece = parsed.choices?.[0]?.delta?.content;
    if (typeof piece === 'string' && piece.length > 0) {
      return { content: piece };
    }
    return {};
  };

  try {
    for (;;) {
      if (signal?.aborted) break;
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const result = processLine(line);
        if (result.done) return;
        if (result.content) yield result.content;
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const line of buffer.split(/\r?\n/)) {
        const result = processLine(line);
        if (result.done) return;
        if (result.content) yield result.content;
      }
    }
  } finally {
    reader.releaseLock();
  }
}
