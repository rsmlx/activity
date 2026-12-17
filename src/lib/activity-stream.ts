import type { ActivityFieldKey, PartialActivity } from './activity';

const FIELD_KEYS: ActivityFieldKey[] = [
  'clubName',
  'activityName',
  'activityContent',
  'activityTime',
  'activityLocation',
];

/** 从（可能尚未闭合的）JSON 对象片段里取出某个字符串字段的值 */
function readPartialField(source: string, key: ActivityFieldKey): string | undefined {
  const head = new RegExp(`"${key}"\\s*:\\s*"`).exec(source);
  if (!head) return undefined;

  let cursor = head.index + head[0].length;
  let value = '';

  while (cursor < source.length) {
    const char = source[cursor];

    if (char === '\\') {
      const next = source[cursor + 1];
      if (next === undefined) break; // 转义序列还没到齐
      if (next === 'n') {
        value += '\n';
        cursor += 2;
        continue;
      }
      if (next === 't') {
        value += '\t';
        cursor += 2;
        continue;
      }
      if (next === 'r') {
        cursor += 2;
        continue;
      }
      if (next === 'u') {
        const hex = source.slice(cursor + 2, cursor + 6);
        if (hex.length < 4) return value; // unicode 转义未完整
        const code = Number.parseInt(hex, 16);
        if (!Number.isNaN(code)) value += String.fromCharCode(code);
        cursor += 6;
        continue;
      }
      value += next;
      cursor += 2;
      continue;
    }

    if (char === '"') break;
    value += char;
    cursor += 1;
  }

  return value;
}

function parseObject(objectSource: string): PartialActivity | null {
  const activity: PartialActivity = {};
  let hasValue = false;
  for (const key of FIELD_KEYS) {
    const value = readPartialField(objectSource, key);
    if (value !== undefined) {
      activity[key] = value;
      if (value.trim().length > 0) hasValue = true;
    }
  }
  return hasValue ? activity : null;
}

/**
 * 增量解析流式返回的 JSON 文本，尽量早地把已经到达的字段展示出来。
 * 支持三种形态：{"activities":[...]}、裸数组 [...]、单个对象 {...}
 */
export function parseActivitiesIncremental(raw: string): PartialActivity[] {
  if (!raw.trim()) return [];

  const markerIndex = raw.indexOf('"activities"');
  let body: string | null = null;

  if (markerIndex >= 0) {
    const bracket = raw.indexOf('[', markerIndex);
    if (bracket < 0) return [];
    body = raw.slice(bracket + 1);
  }

  if (body === null) {
    const firstBracket = raw.indexOf('[');
    const firstBrace = raw.indexOf('{');
    if (firstBracket >= 0 && (firstBrace < 0 || firstBracket < firstBrace)) {
      body = raw.slice(firstBracket + 1);
    } else if (firstBrace >= 0) {
      // 单个对象形态：整体当作一个活动
      const single = parseObject(raw.slice(firstBrace));
      return single ? [single] : [];
    } else {
      return [];
    }
  }

  const objects: string[] = [];
  let depth = 0;
  let objectStart = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < body.length; i += 1) {
    const char = body[i];

    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }

    if (char === '"') {
      inString = true;
      continue;
    }

    if (char === '{') {
      if (depth === 0) objectStart = i;
      depth += 1;
      continue;
    }

    if (char === '}') {
      depth -= 1;
      if (depth <= 0 && objectStart >= 0) {
        objects.push(body.slice(objectStart, i + 1));
        objectStart = -1;
        depth = 0;
      }
    }
  }

  if (objectStart >= 0 && depth > 0) {
    objects.push(body.slice(objectStart));
  }

  return objects
    .map((objectSource) => parseObject(objectSource))
    .filter((item): item is PartialActivity => item !== null);
}

/** 从模型输出里兜底抽出 JSON 对象 */
export function extractJsonPayload(raw: string): unknown {
  const cleaned = raw
    .replace(/^\s*```(?:json)?/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
}
