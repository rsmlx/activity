'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, Table2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  ACTIVITY_FIELDS,
  type ActivityFieldKey,
  type PartialActivity,
} from '@/lib/activity';
import { copyText } from '@/lib/clipboard';
import { buildActivityRowTsv } from '@/lib/sheet-export';
import { cn } from '@/lib/utils';

interface ActivityCardProps {
  index: number;
  activity: PartialActivity;
  streaming: boolean;
}

const COLLAPSE_THRESHOLD = 90;

export function ActivityCard({ index, activity, streaming }: ActivityCardProps) {
  const [copiedKey, setCopiedKey] = useState<ActivityFieldKey | null>(null);
  const [copiedRow, setCopiedRow] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const flashCopiedRow = () => {
    setCopiedRow(true);
    window.setTimeout(() => setCopiedRow(false), 1500);
  };

  const handleCopyRow = async () => {
    const rowText = buildActivityRowTsv(activity);
    if (!rowText.replace(/\t/g, '').trim()) return;
    const ok = await copyText(rowText);
    if (!ok) {
      toast.error('复制没成功，试试逐项复制');
      return;
    }
    flashCopiedRow();
    toast.success('已复制这一行，粘到表格里会自动分列');
  };

  const handleCopy = async (key: ActivityFieldKey, label: string) => {
    const value = activity[key] ?? '';
    if (!value.trim()) return;
    const ok = await copyText(value);
    if (!ok) {
      toast.error('复制没成功，长按文字手动复制试试');
      return;
    }
    setCopiedKey(key);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopiedKey(null), 1500);
    toast.success(`已复制${label}`);
  };

  const clubName = activity.clubName?.trim() ?? '';
  const content = activity.activityContent ?? '';
  const collapsible = content.length > COLLAPSE_THRESHOLD;
  const hasAnyValue = ACTIVITY_FIELDS.some(({ key }) => (activity[key] ?? '').trim().length > 0);

  return (
    <article
      className="animate-in fade-in slide-in-from-bottom-1 rounded-lg border border-border bg-card p-4 shadow-sm duration-300"
      style={{ contain: 'layout style' }}
    >
      <header className="flex items-center justify-between gap-2">
        <span className="font-serif text-[11px] tracking-[0.22em] text-primary">
          活动 {String(index + 1).padStart(2, '0')}
        </span>
        <div className="flex min-w-0 items-center gap-1">
          {clubName ? (
            <span className="max-w-[150px] truncate rounded-md border border-border bg-secondary px-2 py-0.5 text-[11px] tracking-wide text-secondary-foreground">
              {clubName}
            </span>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="复制为表格一行"
            disabled={!hasAnyValue}
            onClick={() => void handleCopyRow()}
            className="size-9 text-muted-foreground transition-transform active:scale-[0.94] disabled:opacity-30"
          >
            {copiedRow ? (
              <Check className="size-4 text-primary" />
            ) : (
              <Table2 className="size-4" />
            )}
          </Button>
        </div>
      </header>

      <div className="mt-3 divide-y divide-border border-t border-border">
        {ACTIVITY_FIELDS.map(({ key, label }) => {
          const value = activity[key] ?? '';
          const isEmpty = value.trim().length === 0;
          const isContent = key === 'activityContent';
          const showCollapse = isContent && collapsible && !expanded;

          return (
            <div key={key} className="flex items-start gap-3 py-3">
              <span className="w-[52px] shrink-0 pt-[3px] text-[11px] leading-5 tracking-[0.14em] text-muted-foreground">
                {label}
              </span>

              <div className="min-w-0 flex-1">
                {isEmpty ? (
                  streaming ? (
                    <span className="block h-4 w-2/3 animate-pulse rounded-sm bg-muted" />
                  ) : (
                    <span className="text-sm text-muted-foreground">—</span>
                  )
                ) : (
                  <p
                    className={cn(
                      'whitespace-pre-wrap break-words leading-relaxed',
                      key === 'activityName'
                        ? 'font-serif text-[17px] font-medium text-foreground'
                        : 'text-[15px] text-foreground/90',
                      showCollapse && 'line-clamp-4',
                    )}
                  >
                    {value}
                  </p>
                )}

                {collapsible && isContent && !isEmpty ? (
                  <button
                    type="button"
                    onClick={() => setExpanded((prev) => !prev)}
                    className="mt-1.5 inline-flex items-center gap-1 text-[12px] text-primary/90 transition-colors active:text-primary"
                  >
                    {expanded ? (
                      <>
                        收起 <ChevronUp className="size-3.5" />
                      </>
                    ) : (
                      <>
                        展开全文 <ChevronDown className="size-3.5" />
                      </>
                    )}
                  </button>
                ) : null}
              </div>

              <div className="relative shrink-0">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={isEmpty}
                  aria-label={`复制${label}`}
                  onClick={() => handleCopy(key, label)}
                  className="size-9 text-muted-foreground transition-transform active:scale-[0.94] disabled:opacity-30"
                >
                  {copiedKey === key ? (
                    <Check className="size-4 text-primary" />
                  ) : (
                    <Copy className="size-4" />
                  )}
                </Button>
                {copiedKey === key ? (
                  <span className="animate-in fade-in pointer-events-none absolute -top-1 right-8 -rotate-6 rounded-md border border-primary/60 px-1.5 py-0.5 text-[10px] tracking-[0.16em] text-primary/80 duration-200">
                    已复制
                  </span>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </article>
  );
}
