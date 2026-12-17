export type ActivityFieldKey =
  | 'clubName'
  | 'activityName'
  | 'activityContent'
  | 'activityTime'
  | 'activityLocation';

export interface Activity {
  clubName: string;
  activityName: string;
  activityContent: string;
  activityTime: string;
  activityLocation: string;
}

export type PartialActivity = Partial<Record<ActivityFieldKey, string>>;

export const ACTIVITY_FIELDS: { key: ActivityFieldKey; label: string }[] = [
  { key: 'clubName', label: '社团名称' },
  { key: 'activityName', label: '活动名称' },
  { key: 'activityContent', label: '活动内容' },
  { key: 'activityTime', label: '活动时间' },
  { key: 'activityLocation', label: '活动地点' },
];

export function createEmptyActivity(): Activity {
  return {
    clubName: '',
    activityName: '',
    activityContent: '',
    activityTime: '',
    activityLocation: '',
  };
}

/** 把一个活动格式化成可粘贴的多行文本 */
export function formatActivityText(activity: PartialActivity): string {
  return ACTIVITY_FIELDS.map(({ key, label }) => `${label}：${activity[key] ?? ''}`).join('\n');
}

/** 把多个活动拼成一段完整文本（复制全部时使用） */
export function formatActivitiesText(activities: PartialActivity[]): string {
  return activities
    .map((activity, index) => `【活动 ${index + 1}】\n${formatActivityText(activity)}`)
    .join('\n\n');
}
