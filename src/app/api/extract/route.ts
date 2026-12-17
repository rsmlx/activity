import { NextRequest } from 'next/server';
import { createEmptyActivity, type Activity } from '@/lib/activity';
import { extractJsonPayload } from '@/lib/activity-stream';
import {
  ALLOWED_EXTENSIONS,
  MAX_FILE_BYTES,
  extractTextFromBuffer,
  extractTextFromUrl,
} from '@/lib/document-text';
import { tidyText } from '@/lib/docx-parser';
import { streamChatCompletion, type ChatMessage } from '@/lib/llm';

export const runtime = 'nodejs';
export const maxDuration = 300;

const MAX_INPUT_CHARS = 18000;
const MAX_ACTIVITIES = 20;

const SYSTEM_PROMPT = `你是社团活动信息摘录员。用户会给你一份活动策划书或活动预告表的正文，你要把里面的每一场活动，按字段原样摘录出来。

摘录规则：
1. 只做"摘录"，不改写、不概括、不补充、不编造。原文没有的字段就输出空字符串 ""。
2. 一份文件里可能有多场活动，全部输出，顺序与原文一致。同一场活动的信息如果分散在多处（例如表头和表格），合并到同一条。
3. 各字段取值：
   - clubName：社团名称。取活动的主办/承办社团全称，例如"活动主办单位：鸣月文讯团"→"鸣月文讯团"；"承办：学生社团联合会、采薇文学社"→"采薇文学社"。忽略"业务指导单位""指导单位"这类上级单位，也忽略"团委""学院"等非社团单位。
   - activityName：活动名称。去掉书名号、引号，保留原文用词。
   - activityContent：活动内容。原样摘录"活动内容"这一部分的全部正文，长句照抄，不要压缩成一句话，不要丢条目；如果有多条，用换行分隔。
   - activityTime：活动时间。照抄原文时间，例如"2026年12月10日——2027年3月16日"、"12月25日14：00-18：00"。
   - activityLocation：活动地点。照抄原文，例如"线上"、"第二教学楼三楼"。
4. 只输出一个 JSON 对象，不要 markdown 代码块，不要任何解释文字。格式：
{"activities":[{"clubName":"","activityName":"","activityContent":"","activityTime":"","activityLocation":""}]}`;

interface ExtractInput {
  fileBuffer?: Buffer;
  fileName?: string;
  fileType?: string;
  providedText?: string;
  rawUrl?: string;
}

function normalizeActivities(payload: unknown): Activity[] {
  if (!payload || typeof payload !== 'object') return [];
  const rawList = Array.isArray(payload)
    ? payload
    : Array.isArray((payload as { activities?: unknown }).activities)
      ? (payload as { activities: unknown[] }).activities
      : [payload];

  const result: Activity[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const activity = createEmptyActivity();
    let hasValue = false;
    for (const key of Object.keys(activity) as (keyof Activity)[]) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) {
        activity[key] = value.trim();
        hasValue = true;
      }
    }
    if (hasValue) result.push(activity);
    if (result.length >= MAX_ACTIVITIES) break;
  }
  return result;
}

function sseEvent(payload: Record<string, unknown>): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function jsonError(error: string, status = 400): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function getFileExtension(fileName: string): string {
  const dotIndex = fileName.lastIndexOf('.');
  return dotIndex >= 0 ? fileName.slice(dotIndex).toLowerCase() : '';
}

export async function POST(request: NextRequest) {
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
  let input: ExtractInput;

  if (contentType.includes('multipart/form-data')) {
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return jsonError('上传格式不正确，请重新选择文件');
    }

    const file = formData.get('file');
    if (!(file instanceof File)) {
      return jsonError('没有收到文件，请重新选择');
    }
    if (file.size === 0) {
      return jsonError('这个文件是空的');
    }
    if (file.size > MAX_FILE_BYTES) {
      return jsonError('文件不能超过 20MB');
    }

    const fileName = file.name || 'document.docx';
    const ext = getFileExtension(fileName);
    if (!ALLOWED_EXTENSIONS.includes(ext)) {
      return jsonError('暂时只支持 .docx / .doc / .pdf / .txt / .md 文件');
    }

    const fileBuffer = Buffer.from(await file.arrayBuffer());
    input = {
      fileBuffer,
      fileName,
      fileType: file.type,
    };
  } else {
    let body: { url?: unknown; text?: unknown; fileName?: unknown };
    try {
      const parsed: unknown = await request.json();
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return jsonError('请求格式不正确');
      }
      body = parsed as { url?: unknown; text?: unknown; fileName?: unknown };
    } catch {
      return jsonError('请求格式不正确');
    }

    const fileName = typeof body.fileName === 'string' ? body.fileName : undefined;
    const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';

    if (typeof body.text === 'string' && body.text.trim().length > 0) {
      const tidied = tidyText(body.text);
      if (!tidied) {
        return jsonError('没能从这个文件里读到文字，换一份文件试试？');
      }
      input = {
        providedText: tidied,
        fileName,
      };
    } else if (rawUrl) {
      if (!/^https?:\/\//i.test(rawUrl)) {
        return jsonError('链接格式不对，需要以 http:// 或 https:// 开头');
      }
      try {
        new URL(rawUrl);
      } catch {
        return jsonError('链接格式不对，需要以 http:// 或 https:// 开头');
      }
      input = {
        rawUrl,
        fileName,
      };
    } else if (typeof body.text === 'string') {
      return jsonError('没能从这个文件里读到文字，换一份文件试试？');
    } else {
      return jsonError('请提供文件或链接');
    }
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let clientGone = false;
      const abortController = new AbortController();

      const send = (payload: Record<string, unknown>) => {
        if (clientGone) return;
        try {
          controller.enqueue(encoder.encode(sseEvent(payload)));
        } catch {
          clientGone = true;
          abortController.abort();
        }
      };

      const onAbort = () => {
        clientGone = true;
        abortController.abort();
      };
      request.signal.addEventListener('abort', onAbort, { once: true });

      try {
        send({ type: 'status', message: '正在读取文档…' });

        let documentText: string;
        if (input.providedText !== undefined) {
          documentText = input.providedText;
        } else if (input.fileBuffer) {
          documentText = await extractTextFromBuffer(
            input.fileBuffer,
            input.fileName ?? 'document.docx',
            input.fileType,
          );
        } else if (input.rawUrl) {
          documentText = await extractTextFromUrl(input.rawUrl, input.fileName);
        } else {
          throw new Error('请提供文件或链接');
        }

        if (clientGone) return;

        const clipped =
          documentText.length > MAX_INPUT_CHARS
            ? `${documentText.slice(0, MAX_INPUT_CHARS)}\n（后文已截断）`
            : documentText;

        send({ type: 'status', message: '正在摘录字段…' });

        const messages: ChatMessage[] = [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: `文档正文：\n"""\n${clipped}\n"""` },
        ];

        let fullText = '';
        for await (const piece of streamChatCompletion(messages, abortController.signal)) {
          if (clientGone) break;
          if (!piece) continue;
          fullText += piece;
          send({ type: 'delta', content: piece });
        }

        if (clientGone) return;

        const parsed = extractJsonPayload(fullText);
        const activities = normalizeActivities(parsed);

        if (activities.length === 0) {
          send({ type: 'error', message: '没能从这份文档里认出活动信息，换一份文件试试？' });
        } else {
          send({ type: 'done', activities, textLength: documentText.length });
        }
      } catch (error) {
        if (!clientGone) {
          console.error('[api/extract] 摘录失败:', error);
          const message = error instanceof Error ? error.message : '摘录失败，请稍后再试';
          send({ type: 'error', message });
        }
      } finally {
        request.signal.removeEventListener('abort', onAbort);
        try {
          controller.close();
        } catch {
          // 流已经关闭
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
