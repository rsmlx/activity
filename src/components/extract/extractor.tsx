'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import {
  Download,
  FileText,
  Link2,
  Loader2,
  RotateCcw,
  Table2,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Toaster } from '@/components/ui/sonner';
import { ActivityCard } from '@/components/extract/activity-card';
import { formatActivitiesText, type Activity, type PartialActivity } from '@/lib/activity';
import { parseActivitiesIncremental } from '@/lib/activity-stream';
import { copyText } from '@/lib/clipboard';
import { parseDocxArrayBuffer, tidyText } from '@/lib/docx-parser';
import {
  buildCopyTsv,
  buildExportFileName,
  exportActivitiesXlsx,
  type SheetActivity,
} from '@/lib/sheet-export';
import { cn } from '@/lib/utils';

type TaskStatus = 'queued' | 'extracting' | 'done' | 'error';

interface ExtractTask {
  id: string;
  source: string;
  status: TaskStatus;
  statusText: string;
  activities: PartialActivity[];
  error: string;
}

interface QueueItem {
  taskId: string;
  file?: File;
  url?: string;
}

type ExtractEvent =
  | { type: 'status'; message: string }
  | { type: 'delta'; content: string }
  | { type: 'done'; activities: Activity[]; textLength: number }
  | { type: 'error'; message: string };

const ACCEPT = '.docx,.doc,.pdf,.txt,.md';
const MAX_SIZE = 20 * 1024 * 1024;
const CLIENT_PARSE_THRESHOLD = 4 * 1024 * 1024;
const CLIENT_PARSE_EXTENSIONS = new Set(['docx', 'txt', 'md']);

function isRunning(status: TaskStatus): boolean {
  return status === 'queued' || status === 'extracting';
}

function getFileExtension(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : '';
}

async function extractTextInBrowser(file: File, ext: string): Promise<string> {
  const buf = await file.arrayBuffer();
  if (ext === 'docx') {
    const text = await parseDocxArrayBuffer(buf);
    if (!text.trim()) {
      throw new Error('没能从这个文件里读到文字，换一份试试？');
    }
    return text;
  }

  let text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  if (text.includes('\uFFFD')) {
    try {
      text = new TextDecoder('gb18030', { fatal: false }).decode(buf);
    } catch {
      // 浏览器不支持 gb18030 时保留 UTF-8 解码结果
    }
  }
  const tidied = tidyText(text);
  if (!tidied) {
    throw new Error('没能从这个文件里读到文字，换一份试试？');
  }
  return tidied;
}

/** 从链接里取一个像文件名的显示名 */
function sourceNameFromUrl(url: string): string {
  try {
    const pathname = new URL(url).pathname;
    const last = pathname.split('/').filter(Boolean).pop() ?? '';
    const decoded = decodeURIComponent(last).trim();
    if (!decoded) return '文档链接';
    return decoded.length > 28 ? `${decoded.slice(0, 28)}…` : decoded;
  } catch {
    return '文档链接';
  }
}

export function Extractor() {
  const [tasks, setTasks] = useState<ExtractTask[]>([]);
  const [urlInput, setUrlInput] = useState('');
  const [dragging, setDragging] = useState(false);
  const [copyingAll, setCopyingAll] = useState(false);
  const [copyingTable, setCopyingTable] = useState(false);
  const [exporting, setExporting] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const idRef = useRef(0);
  const queueRef = useRef<QueueItem[]>([]);
  const processingRef = useRef(false);
  const controllersRef = useRef<Set<AbortController>>(new Set());
  const rawMapRef = useRef<Record<string, string>>({});
  const flushIdsRef = useRef<Set<string>>(new Set());
  const frameRef = useRef<number | null>(null);

  const updateTask = useCallback((id: string, patch: Partial<ExtractTask>) => {
    setTasks((prev) => prev.map((task) => (task.id === id ? { ...task, ...patch } : task)));
  }, []);

  const flushNow = useCallback(() => {
    if (frameRef.current !== null) {
      window.cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
    const ids = Array.from(flushIdsRef.current);
    flushIdsRef.current.clear();
    if (ids.length === 0) return;
    setTasks((prev) =>
      prev.map((task) => {
        if (!ids.includes(task.id) || !isRunning(task.status)) return task;
        return {
          ...task,
          activities: parseActivitiesIncremental(rawMapRef.current[task.id] ?? ''),
        };
      }),
    );
  }, []);

  const scheduleFlush = useCallback(
    (id: string) => {
      flushIdsRef.current.add(id);
      if (frameRef.current !== null) return;
      frameRef.current = window.requestAnimationFrame(() => {
        frameRef.current = null;
        flushNow();
      });
    },
    [flushNow],
  );

  const handleEvent = useCallback(
    (taskId: string, event: ExtractEvent) => {
      if (event.type === 'status') {
        updateTask(taskId, { status: 'extracting', statusText: event.message });
        return;
      }
      if (event.type === 'delta') {
        rawMapRef.current[taskId] = (rawMapRef.current[taskId] ?? '') + event.content;
        scheduleFlush(taskId);
        return;
      }
      if (event.type === 'done') {
        flushIdsRef.current.delete(taskId);
        updateTask(taskId, {
          status: 'done',
          activities: event.activities,
          statusText: '',
        });
        return;
      }
      if (event.type === 'error') {
        updateTask(taskId, { status: 'error', error: event.message, statusText: '' });
      }
    },
    [scheduleFlush, updateTask],
  );

  const processItem = useCallback(
    async (item: QueueItem) => {
      const { taskId } = item;
      const controller = new AbortController();
      controllersRef.current.add(controller);

      try {
        rawMapRef.current[taskId] = '';
        updateTask(taskId, { status: 'extracting', statusText: '正在读取文档…' });

        let response: Response;

        if (item.file) {
          const file = item.file;
          const ext = getFileExtension(file.name);
          const supportsClientExtract = CLIENT_PARSE_EXTENSIONS.has(ext);

          if (supportsClientExtract && file.size > CLIENT_PARSE_THRESHOLD) {
            const text = await extractTextInBrowser(file, ext);
            if (controller.signal.aborted) return;

            response = await fetch('/api/extract', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ text, fileName: file.name }),
              signal: controller.signal,
            });
          } else {
            const formData = new FormData();
            formData.append('file', file);

            response = await fetch('/api/extract', {
              method: 'POST',
              body: formData,
              signal: controller.signal,
            });

            if (response.status === 413) {
              await response.body?.cancel().catch(() => undefined);
              if (supportsClientExtract) {
                const text = await extractTextInBrowser(file, ext);
                if (controller.signal.aborted) return;

                response = await fetch('/api/extract', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ text, fileName: file.name }),
                  signal: controller.signal,
                });
              } else {
                throw new Error(
                  '文件超过服务端单次上传限制（约 4MB），.pdf / .doc 暂不支持直接上传大文件，请先转为 .docx 或改用文档链接重试',
                );
              }
            }
          }
        } else {
          response = await fetch('/api/extract', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: item.url }),
            signal: controller.signal,
          });
        }

        if (controller.signal.aborted) return;

        if (!response.ok || !response.body) {
          let message =
            response.status === 413
              ? '文档内容过大，超出服务端单次接收限制（约 4MB），请拆分后重试'
              : '摘录失败，请稍后再试';
          try {
            const data = (await response.json()) as { error?: string };
            if (data.error) message = data.error;
          } catch {
            // 忽略解析错误
          }
          throw new Error(message);
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          let boundary = buffer.indexOf('\n\n');
          while (boundary >= 0) {
            const chunk = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            for (const line of chunk.split('\n')) {
              if (!line.startsWith('data:')) continue;
              const payloadText = line.slice(5).trim();
              if (!payloadText) continue;
              try {
                handleEvent(taskId, JSON.parse(payloadText) as ExtractEvent);
              } catch {
                // 忽略无法解析的事件
              }
            }
            boundary = buffer.indexOf('\n\n');
          }
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        const message = error instanceof Error ? error.message : '摘录失败，请稍后再试';
        updateTask(taskId, { status: 'error', error: message, statusText: '' });
      } finally {
        controllersRef.current.delete(controller);
      }
    },
    [handleEvent, updateTask],
  );

  const pump = useCallback(async () => {
    if (processingRef.current) return;
    processingRef.current = true;
    try {
      for (;;) {
        const item = queueRef.current.shift();
        if (!item) break;
        await processItem(item);
      }
    } finally {
      processingRef.current = false;
    }
  }, [processItem]);

  const enqueue = useCallback(
    (items: QueueItem[]) => {
      if (items.length === 0) return;
      queueRef.current.push(...items);
      void pump();
    },
    [pump],
  );

  const nextId = useCallback(() => {
    idRef.current += 1;
    return `task-${idRef.current}`;
  }, []);

  const handleFiles = useCallback(
    (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;

      const accepted: File[] = [];
      for (const file of files) {
        if (file.size > MAX_SIZE) {
          toast.error(`${file.name} 超过 20MB，已跳过`);
          continue;
        }
        accepted.push(file);
      }
      if (accepted.length === 0) return;

      const items: QueueItem[] = accepted.map((file) => ({ taskId: nextId(), file }));
      const newTasks: ExtractTask[] = items.map((item, i) => ({
        id: item.taskId,
        source: accepted[i].name,
        status: 'queued',
        statusText: '排队中…',
        activities: [],
        error: '',
      }));

      setTasks((prev) => [...prev, ...newTasks]);
      enqueue(items);
      if (accepted.length > 1) toast.success(`已加入 ${accepted.length} 份文档，逐个摘录中`);
    },
    [enqueue, nextId],
  );

  const handleUrlSubmit = useCallback(() => {
    const value = urlInput.trim();
    if (!value) {
      toast.error('先粘贴一条文档链接');
      return;
    }
    if (!/^https?:\/\//i.test(value)) {
      toast.error('链接需要以 http:// 或 https:// 开头');
      return;
    }
    const taskId = nextId();
    setTasks((prev) => [
      ...prev,
      {
        id: taskId,
        source: sourceNameFromUrl(value),
        status: 'queued',
        statusText: '排队中…',
        activities: [],
        error: '',
      },
    ]);
    enqueue([{ taskId, url: value }]);
    setUrlInput('');
  }, [enqueue, nextId, urlInput]);

  const resetAll = useCallback(() => {
    queueRef.current = [];
    controllersRef.current.forEach((controller) => controller.abort());
    controllersRef.current.clear();
    if (frameRef.current !== null) {
      window.cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
    flushIdsRef.current.clear();
    rawMapRef.current = {};
    setTasks([]);
  }, []);

  const sheetItems = useMemo<SheetActivity[]>(() => {
    const items: SheetActivity[] = [];
    for (const task of tasks) {
      for (const activity of task.activities) {
        items.push({ source: task.source, activity });
      }
    }
    return items;
  }, [tasks]);

  const groups = useMemo(() => {
    let cursor = 0;
    return tasks.map((task) => {
      const items = task.activities.map((activity) => ({ index: cursor++, activity }));
      return { task, items };
    });
  }, [tasks]);

  const runningTasks = tasks.filter((task) => isRunning(task.status));
  const activeTask = runningTasks[0];
  const finishedCount = tasks.filter((task) => task.status === 'done' || task.status === 'error').length;
  const totalCount = sheetItems.length;
  const busy = runningTasks.length > 0;

  const handleCopyAll = useCallback(async () => {
    if (sheetItems.length === 0) return;
    setCopyingAll(true);
    const ok = await copyText(formatActivitiesText(sheetItems.map((item) => item.activity)));
    window.setTimeout(() => setCopyingAll(false), 600);
    if (ok) toast.success(`已复制 ${sheetItems.length} 条活动信息`);
    else toast.error('复制没成功，长按文字手动复制试试');
  }, [sheetItems]);

  const handleCopyTable = useCallback(async () => {
    if (sheetItems.length === 0) return;
    setCopyingTable(true);
    const ok = await copyText(buildCopyTsv(sheetItems));
    window.setTimeout(() => setCopyingTable(false), 600);
    if (ok) toast.success(`已复制 ${sheetItems.length} 行，粘到表格里会自动分列`);
    else toast.error('复制没成功，试试导出表格');
  }, [sheetItems]);

  const handleExport = useCallback(async () => {
    if (sheetItems.length === 0) return;
    setExporting(true);
    try {
      await exportActivitiesXlsx(sheetItems, buildExportFileName('社团活动信息'));
      toast.success(`已导出 ${sheetItems.length} 行表格`);
    } catch {
      toast.error('导出没成功，先用「复制表格」粘贴吧');
    } finally {
      setExporting(false);
    }
  }, [sheetItems]);

  return (
    <div className="min-h-dvh bg-background">
      <main className="mx-auto w-full max-w-[560px] px-4 pt-8 pb-36">
        <header className="mb-6">
          <div className="mb-3 flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-md border border-primary/40 text-primary">
              <FileText className="size-4" />
            </span>
            <span className="text-[11px] tracking-[0.28em] text-muted-foreground">
              社团活动信息摘录台
            </span>
          </div>
          <h1 className="font-serif text-[26px] leading-[1.3] font-medium text-foreground">
            把策划书里的活动信息，
            <br />
            一条条摘出来
          </h1>
          <p className="mt-3 text-[14px] leading-relaxed text-muted-foreground">
            导入活动策划书或活动预告表，自动摘出社团名称、活动名称、活动内容、活动时间、活动地点。可以一次导入多份，摘完直接复制成表格。
          </p>
        </header>

        <section
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            const files = event.dataTransfer.files;
            if (files && files.length > 0) handleFiles(files);
          }}
          className={cn(
            'rounded-lg border border-dashed bg-card/70 p-5 transition-colors',
            dragging ? 'border-primary bg-primary/5' : 'border-input',
          )}
        >
          <input
            ref={inputRef}
            type="file"
            accept={ACCEPT}
            multiple
            className="hidden"
            onChange={(event) => {
              const files = event.target.files;
              if (files && files.length > 0) handleFiles(files);
              event.target.value = '';
            }}
          />

          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className="flex w-full flex-col items-center gap-2 rounded-md py-2 transition-transform active:scale-[0.99]"
          >
            <span className="flex size-11 items-center justify-center rounded-full border border-border bg-background text-primary">
              <Upload className="size-5" />
            </span>
            <span className="font-serif text-[16px] text-foreground">选择文件（可多选）</span>
            <span className="text-[12px] text-muted-foreground">
              支持 .docx / .doc / .pdf / .txt，单个 20MB 以内
            </span>
          </button>

          <div className="my-4 flex items-center gap-3">
            <span className="h-px flex-1 bg-border" />
            <span className="text-[11px] tracking-[0.2em] text-muted-foreground">或粘贴链接</span>
            <span className="h-px flex-1 bg-border" />
          </div>

          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Link2 className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={urlInput}
                inputMode="url"
                placeholder="https://…/活动预告表.docx"
                onChange={(event) => setUrlInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') handleUrlSubmit();
                }}
                className="h-11 bg-background pl-9 text-[14px]"
              />
            </div>
            <Button
              type="button"
              onClick={handleUrlSubmit}
              className="h-11 shrink-0 px-4 transition-transform active:scale-[0.98]"
            >
              摘录
            </Button>
          </div>
        </section>

        {activeTask ? (
          <div className="mt-5 flex items-center gap-3 rounded-lg border border-border bg-secondary/60 px-4 py-3">
            <Loader2 className="size-4 shrink-0 animate-spin text-primary" />
            <span className="min-w-0 flex-1 truncate text-[13px] text-secondary-foreground">
              {activeTask.statusText || '正在处理…'}
            </span>
            <span className="max-w-[45%] shrink-0 truncate text-[11px] text-muted-foreground">
              {tasks.length > 1
                ? `${Math.min(finishedCount + 1, tasks.length)}/${tasks.length} 份 · ${activeTask.source}`
                : activeTask.source}
            </span>
          </div>
        ) : null}

        {tasks.length > 0 ? (
          <section className="mt-6">
            <div className="mb-3 flex items-end justify-between gap-3">
              <h2 className="font-serif text-[15px] text-foreground">
                摘录结果
                <span className="ml-2 text-[12px] tracking-wide text-muted-foreground">
                  共 {totalCount} 条 · {tasks.length} 份文档
                </span>
              </h2>
              {totalCount > 0 ? (
                <button
                  type="button"
                  onClick={() => void handleCopyAll()}
                  className="shrink-0 text-[12px] text-primary transition-colors active:text-primary/70"
                >
                  {copyingAll ? '已复制' : '复制全文'}
                </button>
              ) : null}
            </div>

            <div className="space-y-6">
              {groups.map(({ task, items }) => (
                <div key={task.id}>
                  <div className="mb-2 flex items-center justify-between gap-2 border-b border-border pb-1.5">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate text-[12px] text-foreground/90">{task.source}</span>
                    </div>
                    {task.status === 'done' ? (
                      <span className="shrink-0 text-[11px] tracking-wide text-muted-foreground">
                        {items.length} 条
                      </span>
                    ) : null}
                    {isRunning(task.status) ? (
                      <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />
                    ) : null}
                  </div>

                  {task.status === 'error' ? (
                    <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3">
                      <p className="text-[13px] leading-relaxed text-foreground">{task.error}</p>
                    </div>
                  ) : null}

                  {task.status === 'done' && items.length === 0 ? (
                    <div className="rounded-lg border border-border bg-card px-4 py-4 text-center">
                      <p className="text-[13px] text-muted-foreground">
                        这份文档里没找到活动信息
                      </p>
                    </div>
                  ) : null}

                  {items.length > 0 ? (
                    <div className="space-y-3">
                      {items.map(({ index, activity }) => (
                        <ActivityCard
                          key={index}
                          index={index}
                          activity={activity}
                          streaming={isRunning(task.status)}
                        />
                      ))}
                    </div>
                  ) : null}

                  {isRunning(task.status) && items.length === 0 && task.status !== 'error' ? (
                    <div className="flex items-center gap-3 rounded-lg border border-dashed border-border bg-card/60 px-4 py-4">
                      <Loader2 className="size-4 shrink-0 animate-spin text-primary" />
                      <span className="text-[13px] text-muted-foreground">
                        {task.statusText || '正在处理…'}
                      </span>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </section>
        ) : null}
      </main>

      {totalCount > 0 ? (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-border bg-background/95 pb-[env(safe-area-inset-bottom)]">
          <div className="mx-auto flex w-full max-w-[560px] items-center gap-2 px-4 py-3">
            <Button
              type="button"
              variant="outline"
              aria-label="清空结果"
              onClick={resetAll}
              className="h-11 w-11 shrink-0 px-0 transition-transform active:scale-[0.98]"
            >
              <RotateCcw className="size-4" />
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy || copyingTable}
              onClick={() => void handleCopyTable()}
              className="h-11 flex-1 transition-transform active:scale-[0.98]"
            >
              <Table2 className="size-4" />
              {copyingTable ? '已复制' : '复制表格'}
            </Button>
            <Button
              type="button"
              disabled={busy || exporting}
              onClick={() => void handleExport()}
              className="h-11 flex-1 transition-transform active:scale-[0.98]"
            >
              <Download className="size-4" />
              {exporting ? '导出中…' : '导出表格'}
            </Button>
          </div>
        </div>
      ) : null}

      <Toaster position="top-center" />
    </div>
  );
}
