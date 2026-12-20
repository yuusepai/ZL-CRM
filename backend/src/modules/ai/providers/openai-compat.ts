/**
 * Shared handler for OpenAI-compatible chat/completions API.
 * Works with: OpenAI, Qwen (dashscope compat mode), Kimi (Moonshot).
 */
export async function generateWithOpenaiCompat(
  url: string,
  apiKey: string,
  model: string,
  system: string,
  prompt: string,
  maxTokens = 600,
  /**
   * Header riêng của từng cổng. OpenRouter dùng hai header này để xếp hạng
   * ứng dụng gọi nó; thiếu cũng chạy, nhưng gửi đúng thì được ưu tiên hơn khi
   * model free quá tải.
   */
  extraHeaders: Record<string, string> = {},
  /** Trường body riêng của cổng, vd `reasoning` của OpenRouter. */
  extraBody: Record<string, unknown> = {},
  temperature?: number,
) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60_000);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
        ...extraHeaders,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: prompt },
        ],
        max_tokens: maxTokens,
        ...(temperature === undefined ? {} : { temperature }),
        ...extraBody,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const status = response.status;
      const body = await response.text().catch(() => '');
      throw new Error(`OpenAI-compat request failed with status ${status}${body ? `: ${body.slice(0, 300)}` : ''}`);
    }

    const data = (await response.json()) as {
      model?: string;
      choices?: Array<{
        finish_reason?: string;
        message?: { content?: string | null; reasoning?: string | null };
      }>;
      usage?: { completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } };
    };
    const choice = data.choices?.[0];
    const text = choice?.message?.content?.trim();
    if (!text) {
      /* Model free hay tiêu hết ngân sách token vào phần suy nghĩ rồi trả content rỗng.
       * Báo kèm số liệu để biết tăng max_tokens hay đổi model, thay vì đoán. */
      const reasoningTokens = data.usage?.completion_tokens_details?.reasoning_tokens ?? 0;
      const detail = [
        data.model ? `model=${data.model}` : '',
        choice?.finish_reason ? `finish=${choice.finish_reason}` : '',
        `max_tokens=${maxTokens}`,
        data.usage?.completion_tokens !== undefined ? `completion=${data.usage.completion_tokens}` : '',
        reasoningTokens ? `reasoning=${reasoningTokens}` : '',
        choice?.message?.reasoning ? 'có reasoning nhưng bị ẩn' : '',
      ]
        .filter(Boolean)
        .join(' · ');
      throw new Error(`OpenAI-compat returned empty content (${detail})`);
    }
    return text;
  } finally {
    clearTimeout(timeout);
  }
}
