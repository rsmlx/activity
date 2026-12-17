import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: {
    default: '社团活动信息摘录台',
    template: '%s | 社团活动信息摘录台',
  },
  description:
    '导入活动策划书或活动预告表，自动摘出社团名称、活动名称、活动内容、活动时间、活动地点，一键复制。',
  keywords: ['社团活动', '活动策划书', '活动预告表', '信息摘录', '活动信息提取'],
  openGraph: {
    title: '社团活动信息摘录台',
    description:
      '导入活动策划书或活动预告表，自动摘出社团名称、活动名称、活动内容、活动时间、活动地点。',
    locale: 'zh_CN',
    type: 'website',
  },
  robots: {
    index: true,
    follow: true,
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body className="antialiased">{children}</body>
    </html>
  );
}
