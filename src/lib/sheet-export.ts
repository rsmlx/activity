import type { PartialActivity } from '@/lib/activity';

/** 导出到表格时的表头（顺序与行数据一致） */
export const SHEET_HEADERS = [
  '序号',
  '来源文件',
  '社团名称',
  '活动名称',
  '活动内容',
  '活动时间',
  '活动地点',
];

export interface SheetActivity {
  source: string;
  activity: PartialActivity;
}

/** 单元格里不能有换行和制表符，否则粘贴/导出时会串行 */
function toCell(value: string): string {
  return value.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

/** 拼出二维表格数据（不含表头） */
export function buildSheetRows(items: SheetActivity[]): string[][] {
  return items.map((item, index) => [
    String(index + 1),
    toCell(item.source),
    toCell(item.activity.clubName ?? ''),
    toCell(item.activity.activityName ?? ''),
    toCell(item.activity.activityContent ?? ''),
    toCell(item.activity.activityTime ?? ''),
    toCell(item.activity.activityLocation ?? ''),
  ]);
}

/** 制表符分隔文本：粘贴到 Excel / WPS 表格会自动按列分开 */
export function buildTsv(items: SheetActivity[], withHeader = true): string {
  const rows = buildSheetRows(items);
  const all = withHeader ? [SHEET_HEADERS, ...rows] : rows;
  return all.map((row) => row.join('\t')).join('\n');
}

/** 单条活动 → 表格里的一行（不带序号与来源，方便追加到已有表格） */
export function buildActivityRowTsv(activity: PartialActivity): string {
  return [
    toCell(activity.clubName ?? ''),
    toCell(activity.activityName ?? ''),
    toCell(activity.activityContent ?? ''),
    toCell(activity.activityTime ?? ''),
    toCell(activity.activityLocation ?? ''),
  ].join('\t');
}

/** 复制到表格用：只要 5 个字段列，不带表头、不带序号与来源 */
export function buildCopyTsv(items: SheetActivity[]): string {
  return items.map((item) => buildActivityRowTsv(item.activity)).join('\n');
}

/** 生成一个带日期的文件名，例如 社团活动信息_2026-12-17.xlsx */
export function buildExportFileName(prefix: string): string {
  const now = new Date();
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-');
  return `${prefix}_${stamp}.xlsx`;
}

/** 下载 .xlsx（按需加载表格库，不拖慢首屏） */
export async function exportActivitiesXlsx(items: SheetActivity[], fileName: string): Promise<void> {
  const XLSX = await import('xlsx');
  const sheet = XLSX.utils.aoa_to_sheet([SHEET_HEADERS, ...buildSheetRows(items)]);
  sheet['!cols'] = [
    { wch: 6 },
    { wch: 22 },
    { wch: 18 },
    { wch: 24 },
    { wch: 60 },
    { wch: 20 },
    { wch: 18 },
  ];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, '活动信息');
  XLSX.writeFile(book, fileName);
}
