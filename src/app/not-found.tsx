export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-[560px] flex-col justify-center px-4 py-12">
      <div className="rounded-lg border border-border bg-card p-6 shadow-sm">
        <p className="font-serif text-[11px] tracking-[0.22em] text-primary">404</p>
        <h1 className="mt-2 font-serif text-[22px] font-medium tracking-tight text-foreground">
          页面未找到
        </h1>
        <p className="mt-2 text-[14px] leading-relaxed text-muted-foreground">
          你要访问的页面不存在，或链接地址已失效。可以返回首页继续摘录活动文档。
        </p>
        <div className="mt-6">
          <a
            href="/"
            className="inline-flex h-10 items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-transform hover:bg-primary/90 active:scale-[0.98]"
          >
            返回首页
          </a>
        </div>
      </div>
    </main>
  );
}
