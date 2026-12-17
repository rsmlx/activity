import type { Metadata } from 'next';
import { Extractor } from '@/components/extract/extractor';

export const metadata: Metadata = {
  title: '社团活动信息摘录台',
  description:
    '导入活动策划书或活动预告表，自动摘出社团名称、活动名称、活动内容、活动时间、活动地点，一键复制。',
};

export default function Home() {
  return <Extractor />;
}
