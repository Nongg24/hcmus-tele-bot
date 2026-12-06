import { logError } from "./logger";

const DEFAULT_MODELS = ["gemini-2.5-flash", "gemini-2.5-flash-lite"];
const MIN_CONTENT_LENGTH = 120;
const MAX_INPUT_CHARS = 6000;

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
}

function parseModels(rawModels?: string): string[] {
  const list = (rawModels ?? "")
    .split(",")
    .map((m) => m.trim())
    .filter((m) => m.length > 0);
  return list.length > 0 ? list : DEFAULT_MODELS;
}

export async function summarizeArticle(
  env: Pick<Env, "GEMINI_API_KEY" | "GEMINI_MODELS">,
  title: string,
  content: string,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  const apiKey = env.GEMINI_API_KEY?.trim() ?? "";
  const trimmedContent = content.trim();
  if (!apiKey || trimmedContent.length < MIN_CONTENT_LENGTH) {
    return "";
  }

  const prompt = [
    "Tóm tắt thông báo đại học sau bằng tiếng Việt trong 2 đến 4 gạch đầu dòng ngắn gọn.",
    'Mỗi dòng bắt đầu bằng "• " (plain text, không dùng markdown **, không tiêu đề, không lời mở đầu).',
    "Tập trung vào: đối tượng áp dụng, thời hạn/ngày giờ/địa điểm quan trọng, và hành động sinh viên cần làm.",
    "",
    `Tiêu đề: ${title}`,
    "",
    trimmedContent.slice(0, MAX_INPUT_CHARS),
  ].join("\n");

  const models = parseModels(env.GEMINI_MODELS);

  for (const model of models) {
    try {
      const response = await fetchFn(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
          }),
          signal: AbortSignal.timeout(8_000),
        },
      );

      if (!response.ok) {
        logError("gemini_http_error", `HTTP ${response.status}`, { model });
        continue;
      }

      const data = (await response.json()) as GeminiResponse;
      const text = data.candidates?.[0]?.content?.parts
        ?.map((p) => p.text ?? "")
        .join("")
        .trim();

      if (text) {
        return text;
      }
    } catch (error) {
      logError("gemini_request_failed", error, { model });
    }
  }

  return "";
}
